// All database access lives here. Only type imports from expo-sqlite, so the
// logic can be exercised in Node with any object exposing the same methods.
import type { SQLiteDatabase } from 'expo-sqlite';
import { cleanName, hasArabicLetters, productKey, productConflict, similarity, parseCsv, parseNumber, toCsv, verdict, todayIso, type Verdict } from './format';

import { priceAgeLabel, REFERENCE_DAYS, storePriceObservations, type StorePrice } from './pricing';
export type { StorePrice } from './pricing';

export type Db = SQLiteDatabase;

/** total includes the stamp duty; n counts products only. */
export type TripRow = { id: number; date: string; store: string; total: number; n: number; stamp: number; discount: number };
export type ItemRow = { id: number; product_id: number; name: string; unit: string; qty: number; unit_price: number; promo: number };
export type ProductRow = { id: number; name: string; unit: string; n: number; last_price: number | null; prev_price: number | null; avg_price: number | null };
export type HistoryRow = { date: string; store: string; unit_price: number; qty: number; promo: number };
export type MonthSummary = { trips: number; total: number; items: number };
export type NewItem = { name: string; unit: string; qty: number; unitPrice: number; /** bought on promotion: kept out of the usual price */ promo?: boolean;
  /** Reviewed French spelling of a known Arabic product; never merge it automatically. */
  normalizeFrom?: { id: number; name: string; confirmed?: boolean };
  /** A receipt spelling explicitly confirmed by the user for this product. */
  confirmedReceiptAlias?: string;
};
/** stamp: droit de timbre paid in cash — a tax on the trip, never a product. */
export type NewTrip = { id?: number; store: string; date: string; items: NewItem[]; stamp?: number; discount?: number };

/** Products named like this were the stamp duty saved as a line before v6. */
const STAMP_NAME = /t[il1]mbre/i;
const STAMP_LABEL = 'Droit de timbre';

const DATABASE_VERSION = 7;

export async function migrate(db: Db): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let version = row?.user_version ?? 0;
  if (version >= DATABASE_VERSION) return;
  if (version === 0) {
    await db.execAsync(`
      PRAGMA journal_mode = 'wal';
      CREATE TABLE IF NOT EXISTS stores (
        id INTEGER PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        key TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        key TEXT NOT NULL UNIQUE,
        unit TEXT NOT NULL DEFAULT 'pièce'
      );
      CREATE TABLE IF NOT EXISTS trips (
        id INTEGER PRIMARY KEY NOT NULL,
        store_id INTEGER NOT NULL REFERENCES stores(id),
        date TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY NOT NULL,
        trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
        product_id INTEGER NOT NULL REFERENCES products(id),
        qty REAL NOT NULL,
        unit_price REAL NOT NULL
      );
      CREATE INDEX IF NOT EXISTS items_trip ON items(trip_id);
      CREATE INDEX IF NOT EXISTS items_product ON items(product_id);
      CREATE INDEX IF NOT EXISTS trips_date ON trips(date);
    `);
    version = 1;
    await db.execAsync(`PRAGMA user_version = 1`); // each step is saved, so a closed app resumes cleanly
  }
  if (version === 1) {
    await db.execAsync('CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);');
    version = 2;
    await db.execAsync(`PRAGMA user_version = 2`); // each step is saved, so a closed app resumes cleanly
  }
  if (version === 2) {
    await db.execAsync(`CREATE TABLE IF NOT EXISTS list_items (
      id INTEGER PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      key TEXT NOT NULL UNIQUE,
      done INTEGER NOT NULL DEFAULT 0
    );`);
    version = 3;
    await db.execAsync(`PRAGMA user_version = 3`); // each step is saved, so a closed app resumes cleanly
  }
  if (version === 3) {
    await rekeyArabic(db);
    version = 4;
    await db.execAsync(`PRAGMA user_version = 4`); // each step is saved, so a closed app resumes cleanly
  }
  if (version === 4) {
    // v4 app: promo flag on each price, and aliases so a receipt spelling
    // ("LAIT CENTRALE 1L DEMI") keeps pointing at the product it was linked to.
    // Safe to resume: the column is only added if a previous run did not get that far.
    const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(items)', []);
    if (!cols.some((c) => c.name === 'promo')) await db.execAsync('ALTER TABLE items ADD COLUMN promo INTEGER NOT NULL DEFAULT 0;');
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS aliases (
        key TEXT PRIMARY KEY NOT NULL,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS aliases_product ON aliases(product_id);
    `);
    version = 5;
    await db.execAsync(`PRAGMA user_version = 5`);
  }
  if (version === 5) {
    await ensureSchema(db); // a phone ahead of its schema may lack the aliases table used below
    await db.withTransactionAsync(async () => {
      await moveStampItems(db);
    });
    version = 6;
    await db.execAsync(`PRAGMA user_version = 6`);
  }
  if (version === 6) await discountColumn(db);
  await db.execAsync(`PRAGMA user_version = ${DATABASE_VERSION}`);
}

async function discountColumn(db: Db): Promise<void> {
  const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(trips)');
  if (cols.length > 0 && !cols.some(c => c.name === 'discount')) await db.execAsync('ALTER TABLE trips ADD COLUMN discount REAL NOT NULL DEFAULT 0;');
}

async function stampColumn(db: Db): Promise<void> {
  const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(trips)', []);
  if (cols.length > 0 && !cols.some((c) => c.name === 'stamp')) await db.execAsync('ALTER TABLE trips ADD COLUMN stamp REAL NOT NULL DEFAULT 0;');
}

/** Old trips kept the stamp duty as a product line: move it onto the trip. */
async function moveStampItems(db: Db): Promise<void> {
  const products = await db.getAllAsync<{ id: number; name: string }>('SELECT id, name FROM products', []);
  const ids = products.filter((p) => STAMP_NAME.test(p.name)).map((p) => p.id);
  for (const pid of ids) {
    await db.runAsync(
      `UPDATE trips SET stamp = stamp + COALESCE((SELECT SUM(qty * unit_price) FROM items WHERE trip_id = trips.id AND product_id = ?), 0)
       WHERE id IN (SELECT trip_id FROM items WHERE product_id = ?)`,
      [pid, pid],
    );
    await db.runAsync('DELETE FROM aliases WHERE product_id = ?', [pid]);
    await db.runAsync('DELETE FROM items WHERE product_id = ?', [pid]);
    await db.runAsync('DELETE FROM products WHERE id = ?', [pid]);
  }
}

/**
 * Arabic names used to lose their letters in the key (only digits were left), so they
 * could not be saved or were mixed up. Keys are recomputed; same-name rows are merged.
 */
async function rekeyArabic(db: Db): Promise<void> {
  const ar = (t: string) => /[\u0600-\u06FF]/.test(t);
  const products = await db.getAllAsync<{ id: number; name: string; key: string }>('SELECT id, name, key FROM products', []);
  for (const p of products.filter((x) => ar(x.name))) {
    const key = productKey(p.name);
    if (!key || key === p.key) continue;
    const other = await db.getFirstAsync<{ id: number }>('SELECT id FROM products WHERE key = ? AND id <> ?', [key, p.id]);
    if (other) {
      await db.runAsync('UPDATE items SET product_id = ? WHERE product_id = ?', [other.id, p.id]);
      await db.runAsync('DELETE FROM products WHERE id = ?', [p.id]);
    } else {
      await db.runAsync('UPDATE products SET key = ? WHERE id = ?', [key, p.id]);
    }
  }
  const stores = await db.getAllAsync<{ id: number; name: string; key: string }>('SELECT id, name, key FROM stores', []);
  for (const st of stores.filter((x) => ar(x.name))) {
    const key = productKey(st.name);
    if (!key || key === st.key) continue;
    const other = await db.getFirstAsync<{ id: number }>('SELECT id FROM stores WHERE key = ? AND id <> ?', [key, st.id]);
    if (other) {
      await db.runAsync('UPDATE trips SET store_id = ? WHERE store_id = ?', [other.id, st.id]);
      await db.runAsync('DELETE FROM stores WHERE id = ?', [st.id]);
    } else {
      await db.runAsync('UPDATE stores SET key = ? WHERE id = ?', [key, st.id]);
    }
  }
  const list = await db.getAllAsync<{ id: number; name: string; key: string }>('SELECT id, name, key FROM list_items', []);
  for (const l of list.filter((x) => ar(x.name))) {
    const key = productKey(l.name);
    if (!key || key === l.key) continue;
    const other = await db.getFirstAsync<{ id: number }>('SELECT id FROM list_items WHERE key = ? AND id <> ?', [key, l.id]);
    if (other) await db.runAsync('DELETE FROM list_items WHERE id = ?', [l.id]);
    else await db.runAsync('UPDATE list_items SET key = ? WHERE id = ?', [key, l.id]);
  }
}

/**
 * Runs on every open, whatever user_version says: makes sure every v4 table and column
 * exists. A phone whose version number got ahead of its real schema (seen on the first v4
 * install: "no such table: aliases") is repaired instead of failing on every screen.
 */
export async function ensureSchema(db: Db): Promise<void> {
  const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(items)', []);
  if (cols.length > 0 && !cols.some((c) => c.name === 'promo')) {
    await db.execAsync('ALTER TABLE items ADD COLUMN promo INTEGER NOT NULL DEFAULT 0;');
  }
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS list_items (id INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, done INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS aliases (key TEXT PRIMARY KEY NOT NULL, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS aliases_product ON aliases(product_id);
  `);
  await stampColumn(db);
  await discountColumn(db);
}

/** Runs on every open: SQLite only enforces foreign keys when asked to. */
export async function onOpen(db: Db): Promise<void> {
  await db.execAsync('PRAGMA foreign_keys = ON');
  await migrate(db);
  await ensureSchema(db);
}

/** For Réglages: the schema version and whether the v4 parts are really there. */
export async function schemaInfo(db: Db): Promise<{ version: number; ok: boolean }> {
  const v = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const t = await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'aliases'");
  const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(items)', []);
  const tripCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(trips)', []);
  return { version: v?.user_version ?? 0, ok: !!t?.n && cols.some((c) => c.name === 'promo') && tripCols.some((c) => c.name === 'discount') };
}

// ---------- stores & products ----------

async function storeId(db: Db, name: string): Promise<number> {
  const clean = cleanName(name);
  const key = productKey(clean);
  const found = await db.getFirstAsync<{ id: number }>('SELECT id FROM stores WHERE key = ?', [key]);
  if (found) return found.id;
  const res = await db.runAsync('INSERT INTO stores (name, key) VALUES (?, ?)', [clean, key]);
  return res.lastInsertRowId;
}

/** Same product typed with other capitals, accents or spacing maps to the existing row. */
async function productId(db: Db, name: string, unit: string): Promise<number> {
  const clean = cleanName(name);
  const key = productKey(clean);
  const found =
    (await db.getFirstAsync<{ id: number; unit: string }>('SELECT id, unit FROM products WHERE key = ?', [key])) ??
    (await db.getFirstAsync<{ id: number; unit: string }>('SELECT p.id, p.unit FROM aliases a JOIN products p ON p.id = a.product_id WHERE a.key = ?', [key]));
  if (found && found.unit === unit) return found.id;
  if (found) {
    // Do not reinterpret historical units, including during trip editing.
    return productId(db, `${clean} (${unit})`, unit);
  }
  const res = await db.runAsync('INSERT INTO products (name, key, unit) VALUES (?, ?, ?)', [clean, key, unit]);
  return res.lastInsertRowId;
}

export async function listStores(db: Db): Promise<string[]> {
  const rows = await db.getAllAsync<{ name: string }>(
    `SELECT s.name FROM stores s LEFT JOIN trips t ON t.store_id = s.id
     GROUP BY s.id ORDER BY COUNT(t.id) DESC, s.name`,
    [],
  );
  return rows.map((r) => r.name);
}

const PRODUCT_SELECT = `
  SELECT p.id, p.name, p.unit,
    (SELECT COUNT(*) FROM items i WHERE i.product_id = p.id) AS n,
    -- historical regular-price average; live verdict references use pricing.ts
    (SELECT AVG(x.unit_price) FROM (SELECT i.unit_price FROM items i JOIN trips t ON t.id = i.trip_id
      WHERE i.product_id = p.id AND i.promo = 0 ORDER BY t.date DESC, i.id DESC LIMIT 3) x) AS avg_price,
    (SELECT i.unit_price FROM items i JOIN trips t ON t.id = i.trip_id
      WHERE i.product_id = p.id ORDER BY t.date DESC, i.id DESC LIMIT 1) AS last_price,
    (SELECT i.unit_price FROM items i JOIN trips t ON t.id = i.trip_id
      WHERE i.product_id = p.id ORDER BY t.date DESC, i.id DESC LIMIT 1 OFFSET 1) AS prev_price
  FROM products p`;

type ProductOrder = 'name' | 'frequent' | 'recent' | 'moves';
type CatalogScope = { store?: string; promotions?: boolean };
function catalogFilter(search: string, scope: CatalogScope = {}) {
  const key = productKey(search);
  const pattern = '%' + key.replace(/[%_]/g, '') + '%';
  const conditions: string[] = [];
  const args: string[] = [];
  if (key) {
    conditions.push('(p.key LIKE ? OR EXISTS (SELECT 1 FROM aliases a WHERE a.product_id = p.id AND a.key LIKE ? AND NOT EXISTS (SELECT 1 FROM products c WHERE c.key = a.key AND c.id <> p.id)))');
    args.push(pattern, pattern);
  }
  if (scope.store) conditions.push('EXISTS (SELECT 1 FROM items i WHERE i.product_id = p.id)');
  if (scope.promotions) conditions.push(`(SELECT i.promo FROM items i JOIN trips t ON t.id = i.trip_id
    WHERE i.product_id = p.id ORDER BY t.date DESC, i.id DESC LIMIT 1) = 1`);
  return {
    sql: conditions.length ? 'WHERE ' + conditions.join(' AND ') : '',
    args,
    cte: scope.store ? `WITH items AS (
      SELECT i.* FROM main.items i JOIN trips t ON t.id = i.trip_id JOIN stores s ON s.id = t.store_id WHERE s.name = ?
    )` : '',
    scopeArgs: scope.store ? [scope.store] : [],
  };
}
const RISING_PRICE = 'prev_price > 0 AND (last_price-prev_price)*100.0/prev_price > 0.05';

export async function listProducts(db: Db, search = '', order: ProductOrder = 'name', limit = 500, offset = 0, scope?: CatalogScope): Promise<ProductRow[]> {
  const filter = catalogFilter(search, scope);
  const args = [...filter.scopeArgs, ...filter.args, limit, offset];
  if (order === 'moves') {
    return db.getAllAsync<ProductRow>(
      `${filter.cte} SELECT * FROM (${PRODUCT_SELECT} ${filter.sql}) WHERE ${RISING_PRICE} ORDER BY (last_price-prev_price)*100.0/prev_price DESC, id LIMIT ? OFFSET ?`,
      args);
  }
  const orderBy = order === 'frequent' ? 'n DESC, p.name, p.id'
    : order === 'recent' ? '(SELECT MAX(t.date) FROM items i JOIN trips t ON t.id = i.trip_id WHERE i.product_id = p.id) DESC, p.name, p.id'
    : 'p.name COLLATE NOCASE, p.id';
  return db.getAllAsync<ProductRow>(`${filter.cte} ${PRODUCT_SELECT} ${filter.sql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`, args);
}
export async function countCatalog(db: Db, search = '', order: ProductOrder = 'name', scope?: CatalogScope): Promise<number> {
  const filter = catalogFilter(search, scope);
  const sql = order === 'moves'
    ? `SELECT COUNT(*) AS n FROM (${PRODUCT_SELECT} ${filter.sql}) WHERE ${RISING_PRICE}`
    : `SELECT COUNT(*) AS n FROM products p ${filter.sql}`;
  return (await db.getFirstAsync<{n:number}>(`${filter.cte} ${sql}`, [...filter.scopeArgs, ...filter.args]))?.n ?? 0;
}

/** Suggestions are ranked over lightweight identity rows, never over the capped catalogue.
 * A typed alias/name match is eligible even when similarity is low. Known conflicts are excluded.
 */
export async function mergeCandidates(db: Db, source: Pick<ProductRow,'id'|'name'|'unit'>, query = ''): Promise<ProductRow[]> {
  const q = productKey(query);
  const filter = catalogFilter(query);
  const identities = await db.getAllAsync<{id:number;name:string;unit:string}>(
    `SELECT p.id,p.name,p.unit FROM products p ${filter.sql} ${filter.sql ? 'AND' : 'WHERE'} p.id <> ? AND p.unit = ?`, [...filter.args, source.id, source.unit]);
  const exact = q ? await findProduct(db, query) : null;
  const ranked = identities.filter(p => !productConflict(source,p) && !STAMP_NAME.test(p.name))
    .map(p => ({p, score: similarity(source.name,p.name), exact: exact?.id === p.id ? 1 : 0}))
    .filter(x => q || x.score >= 0.45)
    .sort((a,b) => b.exact-a.exact || b.score-a.score || a.p.name.localeCompare(b.p.name) || a.p.id-b.p.id).slice(0,8);
  return (await Promise.all(ranked.map(x => getProduct(db,x.p.id)))).filter((p): p is ProductRow => p !== null);
}

export async function getProduct(db: Db, id: number): Promise<ProductRow | null> {
  return db.getFirstAsync<ProductRow>(`${PRODUCT_SELECT} WHERE p.id = ?`, [id]);
}

export async function productHistory(db: Db, id: number): Promise<HistoryRow[]> {
  return db.getAllAsync<HistoryRow>(
    `SELECT t.date, s.name AS store, i.unit_price, i.qty, i.promo
     FROM items i JOIN trips t ON t.id = i.trip_id JOIN stores s ON s.id = t.store_id
     WHERE i.product_id = ? ORDER BY t.date ASC, i.id ASC`,
    [id],
  );
}

/** Move shopping-list references when a confirmed identity changes. If both
 * spellings were listed, keep one unchecked entry when either was unchecked. */
async function syncProductList(db: Db, id: number, name: string, key: string) {
  const rows = await db.getAllAsync<{ id: number; done: number }>(
    'SELECT id, done FROM list_items WHERE key = ? OR key IN (SELECT a.key FROM aliases a WHERE a.product_id = ? AND NOT EXISTS (SELECT 1 FROM products p WHERE p.key = a.key AND p.id <> a.product_id)) ORDER BY id', [key, id]);
  if (!rows.length) return;
  const keep = rows[0].id;
  for (const r of rows.slice(1)) await db.runAsync('DELETE FROM list_items WHERE id = ?', [r.id]);
  await db.runAsync('UPDATE list_items SET name = ?, key = ?, done = ? WHERE id = ?', [name, key, rows.every(r => !!r.done) ? 1 : 0, keep]);
}

type ProductIdentity = { id: number; name: string; key: string; unit: string };
const identity = (db: Db, id: number) => db.getFirstAsync<ProductIdentity>('SELECT id, name, key, unit FROM products WHERE id = ?', [id]);

/** Rename only. Never merge or reinterpret existing purchases implicitly. */
export async function updateProduct(db: Db, id: number, name: string, unit: string): Promise<number> {
  const clean = cleanName(name), key = productKey(clean);
  if (!key || STAMP_NAME.test(clean)) throw new Error('Nom de produit invalide.');
  await db.withTransactionAsync(async () => {
    const old = await identity(db, id);
    if (!old) throw new Error('Produit introuvable.');
    if (old.unit !== unit) {
      const used = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM items WHERE product_id = ?', [id]);
      if (used?.n) throw new Error('Unité protégée : corrige les achats concernés dans les courses.');
    }
    const conflict = productConflict(old, { name: clean, unit: old.unit });
    if (conflict) throw new Error(conflict + ' Corrige les achats concernés plutôt que leur historique.');
    const other = await findProduct(db, clean);
    if (other && other.id !== id) throw new Error('Nom déjà utilisé. Utilise la fusion explicite si les produits sont identiques.');
    // An alias collision must not be overwritten, even in an older database.
    const alias = await db.getFirstAsync<{ product_id: number }>('SELECT product_id FROM aliases WHERE key = ?', [key]);
    if (alias && alias.product_id !== id) throw new Error('Ce libellé appartient déjà à un autre produit.');
    if (old.key !== key) {
      const oldAlias = await db.getFirstAsync<{ product_id: number }>('SELECT product_id FROM aliases WHERE key = ?', [old.key]);
      if (oldAlias && oldAlias.product_id !== id) throw new Error('Ancien libellé en conflit. Corrige l’alias avant de renommer.');
    }
    await db.runAsync('DELETE FROM aliases WHERE key = ? AND product_id = ?', [key, id]);
    await db.runAsync('UPDATE products SET name = ?, key = ?, unit = ? WHERE id = ?', [clean, key, unit, id]);
    if (old.key !== key) await db.runAsync('INSERT OR IGNORE INTO aliases (key, product_id) VALUES (?, ?)', [old.key, id]);
    await syncProductList(db, id, clean, key);
  });
  return id;
}

/** Explicit, transactional merge of user-confirmed identical products.
 * The caller must create a recovery backup first. No prices or quantities are changed.
 * Expected names/units protect the reviewed preview against concurrent changes.
 */
export async function mergeProducts(db: Db, source: Pick<ProductRow, 'id' | 'name' | 'unit'>, target: Pick<ProductRow, 'id' | 'name' | 'unit'>): Promise<number> {
  if (source.id === target.id) throw new Error('Choisis deux produits différents.');
  await db.withTransactionAsync(async () => {
    const a = await identity(db, source.id), b = await identity(db, target.id);
    if (!a || !b || a.name !== source.name || b.name !== target.name || a.unit !== source.unit || b.unit !== target.unit) throw new Error('Produit modifié. Recommence la vérification.');
    const conflict = productConflict(a, b);
    if (conflict) throw new Error(conflict);
    if (STAMP_NAME.test(a.name) || STAMP_NAME.test(b.name)) throw new Error('Produit invalide.');
    const aliases = await db.getAllAsync<{ key: string }>('SELECT key FROM aliases WHERE product_id = ?', [a.id]);
    const oldKeyOwner = await db.getFirstAsync<{ product_id: number }>('SELECT product_id FROM aliases WHERE key = ?', [a.key]);
    if (oldKeyOwner && oldKeyOwner.product_id !== a.id && oldKeyOwner.product_id !== b.id) throw new Error('Alias en conflit. Aucune fusion.');
    for (const alias of aliases) {
      const owner = await db.getFirstAsync<{ id: number }>('SELECT id FROM products WHERE key = ?', [alias.key]);
      if (owner && owner.id !== a.id && owner.id !== b.id) throw new Error('Alias en conflit. Aucune fusion.');
    }
    await db.runAsync('UPDATE items SET product_id = ? WHERE product_id = ?', [b.id, a.id]);
    await db.runAsync('UPDATE aliases SET product_id = ? WHERE product_id = ?', [b.id, a.id]);
    await db.runAsync('DELETE FROM products WHERE id = ?', [a.id]);
    await db.runAsync('DELETE FROM aliases WHERE key = ? AND product_id = ?', [b.key, b.id]);
    await db.runAsync('INSERT OR IGNORE INTO aliases (key, product_id) VALUES (?, ?)', [a.key, b.id]);
    await syncProductList(db, b.id, b.name, b.key);
  });
  return target.id;
}

// ---------- aliases: other spellings of a product ----------

/** Remembers that `name` (e.g. a receipt line) is this product. Ignored if it is already its name. */
export async function addAlias(db: Db, name: string, productIdValue: number): Promise<void> {
  const key = productKey(cleanName(name));
  if (!key) return;
  const own = await db.getFirstAsync<{ id: number }>('SELECT id FROM products WHERE key = ?', [key]);
  if (own && own.id !== productIdValue) throw new Error('Ce libellé appartient déjà à un autre produit.');
  if (own) return;
  const target = await identity(db, productIdValue);
  if (!target) throw new Error('Produit introuvable.');
  const conflict = productConflict(target, { name });
  if (conflict) throw new Error(conflict);
  const existing = await db.getFirstAsync<{ product_id: number }>('SELECT product_id FROM aliases WHERE key = ?', [key]);
  if (existing && existing.product_id !== productIdValue) throw new Error('Ce libellé appartient déjà à un autre produit.');
  await db.runAsync('INSERT OR IGNORE INTO aliases (key, product_id) VALUES (?, ?)', [key, productIdValue]);
}

export async function listAliases(db: Db, productIdValue: number): Promise<string[]> {
  const rows = await db.getAllAsync<{ key: string }>('SELECT key FROM aliases WHERE product_id = ? ORDER BY key', [productIdValue]);
  return rows.map((r) => r.key);
}

/** All saved spellings for a receipt's local recognition pass. */
export async function listReceiptAliases(db: Db): Promise<{ key: string; product_id: number }[]> {
  return db.getAllAsync<{ key: string; product_id: number }>('SELECT key, product_id FROM aliases');
}

export async function removeAlias(db: Db, key: string): Promise<void> {
  await db.runAsync('DELETE FROM aliases WHERE key = ?', [key]);
}

/** The product a typed or scanned name already points to (own name or alias), if any. */
export async function findProduct(db: Db, name: string): Promise<ProductRow | null> {
  const key = productKey(cleanName(name));
  if (!key) return null;
  return db.getFirstAsync<ProductRow>(
    `${PRODUCT_SELECT} WHERE p.id = COALESCE((SELECT id FROM products WHERE key = ?), (SELECT product_id FROM aliases WHERE key = ?))`,
    [key, key],
  );
}

/** The last few prices of every product, oldest first, for the list sparklines. */
export async function recentPrices(db: Db, per = 8, ids?: number[]): Promise<Record<number, number[]>> {
  if (ids && !ids.length) return {};
  const rows = await db.getAllAsync<{ product_id: number; unit_price: number }>(
    `SELECT product_id, unit_price FROM (
       SELECT i.product_id, i.unit_price, t.date, i.id,
         ROW_NUMBER() OVER (PARTITION BY i.product_id ORDER BY t.date DESC, i.id DESC) AS rn
       FROM items i JOIN trips t ON t.id = i.trip_id ${ids ? 'WHERE i.product_id IN (' + ids.map(() => '?').join(',') + ')' : ''}
     ) WHERE rn <= ? ORDER BY date DESC, id DESC`,
    [...(ids ?? []), Math.max(0, Math.floor(per))],
  );
  const out: Record<number, number[]> = {};
  for (const r of rows) {
    const list = (out[r.product_id] ??= []);
    if (list.length < per) list.unshift(r.unit_price);
  }
  return out;
}

// ---------- trips ----------

const TRIP_SELECT = `
  SELECT t.id, t.date, s.name AS store, t.stamp, t.discount,
    COALESCE(SUM(i.qty * i.unit_price), 0) + t.stamp - t.discount AS total, COUNT(i.id) AS n
  FROM trips t JOIN stores s ON s.id = t.store_id LEFT JOIN items i ON i.trip_id = t.id`;

export async function listTrips(db: Db, month?: string, limit = 1000): Promise<TripRow[]> {
  if (month) {
    return db.getAllAsync<TripRow>(
      `${TRIP_SELECT} WHERE substr(t.date, 1, 7) = ? GROUP BY t.id ORDER BY t.date DESC, t.id DESC LIMIT ?`,
      [month, limit],
    );
  }
  return db.getAllAsync<TripRow>(`${TRIP_SELECT} GROUP BY t.id ORDER BY t.date DESC, t.id DESC LIMIT ?`, [limit]);
}

export async function listMonths(db: Db): Promise<string[]> {
  const rows = await db.getAllAsync<{ m: string }>('SELECT DISTINCT substr(date, 1, 7) AS m FROM trips ORDER BY m DESC', []);
  return rows.map((r) => r.m);
}

export async function monthSummary(db: Db, month: string): Promise<MonthSummary> {
  const row = await db.getFirstAsync<MonthSummary>(
    `SELECT COUNT(DISTINCT t.id) AS trips,
       COALESCE(SUM(i.qty * i.unit_price), 0) + (SELECT COALESCE(SUM(stamp - discount), 0) FROM trips WHERE substr(date, 1, 7) = ?1) AS total,
       COUNT(i.id) AS items
     FROM trips t LEFT JOIN items i ON i.trip_id = t.id WHERE substr(t.date, 1, 7) = ?1`,
    [month],
  );
  return row ?? { trips: 0, total: 0, items: 0 };
}

export async function getTrip(db: Db, id: number): Promise<{ trip: TripRow; items: ItemRow[] } | null> {
  const trip = await db.getFirstAsync<TripRow>(`${TRIP_SELECT} WHERE t.id = ? GROUP BY t.id`, [id]);
  if (!trip) return null;
  const items = await db.getAllAsync<ItemRow>(
    `SELECT i.id, i.product_id, p.name, p.unit, i.qty, i.unit_price, i.promo
     FROM items i JOIN products p ON p.id = i.product_id WHERE i.trip_id = ? ORDER BY i.id`,
    [id],
  );
  return { trip, items };
}

/** A product that is no longer in any trip has no price history left, so it is removed. */
async function dropUnusedProducts(db: Db): Promise<void> {
  await db.runAsync('DELETE FROM products WHERE id NOT IN (SELECT DISTINCT product_id FROM items)', []);
}

/** The trip's stamp duty, plus any line still named "Droit de timbre" (old backups, typed by hand). */
function stampOf(trip: NewTrip): number {
  const lines = trip.items.filter((it) => STAMP_NAME.test(it.name)).reduce((a, it) => a + it.qty * it.unitPrice, 0);
  return Math.round(((trip.stamp ?? 0) + lines) * 100) / 100;
}

/** Called inside saveTrip's transaction. Preserve the product ID, units and all prices.
 * On a naming collision keep the old product; never merge histories based on AI output.
 */
async function scannedProductId(db: Db, it: NewItem): Promise<number> {
  const from = it.normalizeFrom;
  if (!from) return productId(db, it.name, it.unit);
  const original = await db.getFirstAsync<{ id: number; name: string; key: string; unit: string }>('SELECT id, name, key, unit FROM products WHERE id = ?', [from.id]);
  const oldKey = productKey(from.name);
  const newKey = productKey(it.name);
  if (!original || original.unit !== it.unit) throw new Error('Produit modifié : vérifie le ticket.');
  const oldAlias = await db.getFirstAsync<{ product_id: number }>('SELECT product_id FROM aliases WHERE key = ?', [oldKey]);
  if (original.key !== oldKey && oldAlias?.product_id !== original.id) throw new Error('Produit modifié : vérifie le ticket.');
  // A repeated line may already have renamed this product earlier in the same save.
  if ((!from.confirmed && (!hasArabicLetters(original.name) || hasArabicLetters(it.name))) || !newKey || original.key === newKey) return original.id;
  const conflict = productConflict(original, { name: it.name, unit: it.unit });
  if (conflict) {
    if (from.confirmed) throw new Error(conflict);
    return original.id;
  }
  const other = await findProduct(db, it.name);
  if (other && other.id !== original.id) {
    if (from.confirmed) throw new Error('Ce nom appartient déjà à un autre produit. Aucun historique fusionné.');
    return original.id;
  }
  // The new key may already be this product's alias; promote it to the canonical key.
  const alias = await db.getFirstAsync<{ product_id: number }>('SELECT product_id FROM aliases WHERE key = ?', [newKey]);
  const oldKeyAlias = await db.getFirstAsync<{ product_id: number }>('SELECT product_id FROM aliases WHERE key = ?', [original.key]);
  if ((alias && alias.product_id !== original.id) || (oldKeyAlias && oldKeyAlias.product_id !== original.id)) {
    if (from.confirmed) throw new Error('Alias en conflit.');
    return original.id;
  }
  await db.runAsync('DELETE FROM aliases WHERE key = ? AND product_id = ?', [newKey, original.id]);
  await db.runAsync('UPDATE products SET name = ?, key = ? WHERE id = ?', [cleanName(it.name), newKey, original.id]);
  await db.runAsync('INSERT OR IGNORE INTO aliases (key, product_id) VALUES (?, ?)', [original.key, original.id]);
  await syncProductList(db, original.id, cleanName(it.name), newKey);
  return original.id;
}

async function writeTrip(db: Db, trip: NewTrip): Promise<number> {
  const sid = await storeId(db, trip.store);
  let id = trip.id;
  if (id) {
    await db.runAsync('UPDATE trips SET store_id = ?, date = ?, stamp = ?, discount = ? WHERE id = ?', [sid, trip.date, stampOf(trip), trip.discount ?? 0, id]);
    await db.runAsync('DELETE FROM items WHERE trip_id = ?', [id]);
  } else {
    const res = await db.runAsync('INSERT INTO trips (store_id, date, stamp, discount) VALUES (?, ?, ?, ?)', [sid, trip.date, stampOf(trip), trip.discount ?? 0]);
    id = res.lastInsertRowId;
  }
  for (const it of trip.items) {
    if (STAMP_NAME.test(it.name)) continue;
    const pid = await scannedProductId(db, it);
    await db.runAsync('INSERT INTO items (trip_id, product_id, qty, unit_price, promo) VALUES (?, ?, ?, ?, ?)', [id, pid, it.qty, it.unitPrice, it.promo ? 1 : 0]);
    if (it.confirmedReceiptAlias) {
      const aliasKey = productKey(it.confirmedReceiptAlias);
      const owner = await findProduct(db, it.confirmedReceiptAlias);
      // Never replace another product's alias/canonical name, even if another line
      // in this same trip has just claimed it. Roll the entire save back on conflict.
      if (owner && owner.id !== pid) throw new Error('Ce libellé du ticket appartient déjà à un autre produit.');
      if (aliasKey && !owner) await db.runAsync('INSERT OR IGNORE INTO aliases (key, product_id) VALUES (?, ?)', [aliasKey, pid]);
    }
  }
  await dropUnusedProducts(db);
  return id;
}

/** Creates a trip, or replaces the content of an existing one when `id` is given. */
export async function saveTrip(db: Db, trip: NewTrip): Promise<number> {
  if (!cleanName(trip.store)) throw new Error('Magasin manquant');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trip.date)) throw new Error('Date invalide');
  if (trip.items.length === 0) throw new Error('Aucun article');
  if (!((trip.stamp ?? 0) >= 0)) throw new Error('Droit de timbre invalide');
  if (!Number.isFinite(trip.discount ?? 0) || (trip.discount ?? 0) < 0 || (trip.discount ?? 0) > trip.items.reduce((sum, i) => sum + i.qty * i.unitPrice, 0) + (trip.stamp ?? 0)) throw new Error('Remise invalide');
  for (const it of trip.items) {
    if (!productKey(it.name) || !(it.qty > 0) || !(it.unitPrice >= 0)) throw new Error('Article invalide : ' + it.name);
  }
  let id = 0;
  await db.withTransactionAsync(async () => {
    id = await writeTrip(db, trip);
  });
  return id;
}

export async function deleteTrip(db: Db, id: number): Promise<void> {
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM items WHERE trip_id = ?', [id]);
    await db.runAsync('DELETE FROM trips WHERE id = ?', [id]);
    await dropUnusedProducts(db);
  });
}

// ---------- backup ----------

const LIST_MARK = '#liste';
const BUDGET_MARK = '#budget';
const DISCOUNT_MARK = '#remise';
const ALIAS_MARK = '#alias';

export const CSV_HEADER = ['date', 'magasin', 'produit', 'unite', 'quantite', 'prix_unitaire', 'total'];

export async function exportCsv(db: Db): Promise<{ csv: string; rows: number }> {
  const rows = await db.getAllAsync<{ trip_id: number; date: string; store: string; name: string; unit: string; qty: number; unit_price: number; promo: number }>(
    `SELECT t.id AS trip_id, t.date, s.name AS store, p.name, p.unit, i.qty, i.unit_price, i.promo
     FROM items i JOIN trips t ON t.id = i.trip_id JOIN stores s ON s.id = t.store_id JOIN products p ON p.id = i.product_id
     ORDER BY t.date, t.id, i.id`,
    [],
  );
  const out: (string | number)[][] = [[...CSV_HEADER, 'promo', 'course']];
  for (const r of rows) {
    out.push([r.date, r.store, r.name, r.unit, r.qty, r.unit_price, Math.round(r.qty * r.unit_price * 100) / 100, r.promo ? 1 : 0, r.trip_id]);
  }
  // The stamp duty rides along as a line of its trip; the import folds it back onto the trip.
  const stamps = await db.getAllAsync<{ id: number; date: string; store: string; stamp: number }>(
    'SELECT t.id, t.date, s.name AS store, t.stamp FROM trips t JOIN stores s ON s.id = t.store_id WHERE t.stamp > 0 ORDER BY t.date, t.id',
    [],
  );
  for (const t of stamps) out.push([t.date, t.store, STAMP_LABEL, 'pièce', 1, t.stamp, t.stamp, 0, t.id]);
  const discounts = await db.getAllAsync<{ id: number; discount: number }>('SELECT id, discount FROM trips WHERE discount > 0', []);
  for (const d of discounts) out.push([DISCOUNT_MARK, '', '', '', '', d.discount, '', '', d.id]);
  // Other spellings ride along too, so a restore keeps the receipt links.
  const aliases = await db.getAllAsync<{ key: string; name: string }>('SELECT a.key, p.name FROM aliases a JOIN products p ON p.id = a.product_id ORDER BY a.key', []);
  for (const a of aliases) out.push([ALIAS_MARK, '', a.name, a.key, '', '', '', '', '']);
  // The shopping list and the budget ride along on marked lines at the end.
  const list = await db.getAllAsync<{ name: string; done: number }>('SELECT name, done FROM list_items ORDER BY id', []);
  if (!list.length) out.push([LIST_MARK, '', '', '', '', '', '', '', '']);
  for (const l of list) out.push([LIST_MARK, '', l.name, '', l.done ? 1 : 0, '', '', '', '']);
  const budget = await getPref(db, 'budget');
  out.push([BUDGET_MARK, '', '', '', '', budget ?? '', '', '', '']);
  return { csv: toCsv(out), rows: rows.length };
}

/**
 * Restores a backup made by exportCsv. Replaces everything currently stored.
 * Nothing is changed if the file cannot be read in full.
 */
export async function importCsv(db: Db, text: string, onProgress?: (done: number, total: number) => void): Promise<{ trips: number; items: number }> {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('Fichier vide');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error('Colonne manquante : ' + name);
    return i;
  };
  const cDate = col('date'), cStore = col('magasin'), cName = col('produit'), cUnit = col('unite'), cQty = col('quantite'), cPrice = col('prix_unitaire');
  const cTrip = head.indexOf('course');
  const cPromo = head.indexOf('promo');
  const aliases: { name: string; key: string }[] = [];
  const discounts = new Map<string, number>();

  const trips = new Map<string, NewTrip>();
  const list: { name: string; done: boolean }[] = [];
  let budget: string | null = null;
  let listIncluded = false, budgetIncluded = false;
  let items = 0;
  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    const mark = (r[cDate] ?? '').trim();
    if (mark === DISCOUNT_MARK) {
      const id = cTrip >= 0 ? (r[cTrip] ?? '').trim() : '';
      const value = parseNumber(r[cPrice] ?? '');
      if (!id || !Number.isFinite(value) || value <= 0 || discounts.has(id)) throw new Error('Remise invalide ligne ' + line);
      discounts.set(id, value);
      return;
    }
    if (mark === LIST_MARK) {
      listIncluded = true;
      if (productKey(r[cName] ?? '')) list.push({ name: cleanName(r[cName]), done: (r[cQty] ?? '').trim() === '1' });
      return;
    }
    if (mark === BUDGET_MARK) {
      budgetIncluded = true;
      budget = (r[cPrice] ?? '').trim() || null;
      return;
    }
    if (mark === ALIAS_MARK) {
      const key = (r[cUnit] ?? '').trim();
      if (key && productKey(r[cName] ?? '')) aliases.push({ name: cleanName(r[cName]), key });
      return;
    }
    if (r.every((c) => !c.trim())) return;
    const date = (r[cDate] ?? '').trim();
    const store = cleanName(r[cStore] ?? '');
    const name = cleanName(r[cName] ?? '');
    const q = parseNumber(r[cQty] ?? '');
    const price = parseNumber(r[cPrice] ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !store || !productKey(name) || !(q > 0) || !(price >= 0)) {
      throw new Error('Ligne ' + line + ' illisible');
    }
    const tripKey = cTrip >= 0 && r[cTrip] ? 'id:' + r[cTrip] : date + '|' + productKey(store);
    let trip = trips.get(tripKey);
    if (!trip) {
      trip = { store, date, items: [] };
      trips.set(tripKey, trip);
    }
    trip.items.push({ name, unit: (r[cUnit] ?? '').trim() || 'pièce', qty: q, unitPrice: price, promo: cPromo >= 0 && (r[cPromo] ?? '').trim() === '1' });
    items++;
  });
  // A metadata-only or truncated export cannot silently erase recorded purchases.
  if (!trips.size) throw new Error('Aucune course dans la sauvegarde.');
  for (const [id, discount] of discounts) {
    const trip = trips.get('id:' + id);
    if (!trip || discount > trip.items.reduce((sum, item) => sum + item.qty * item.unitPrice, 0)) throw new Error('Remise sans course valide');
    trip.discount = discount;
  }

  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM items', []);
    await db.runAsync('DELETE FROM aliases', []);
    await db.runAsync('DELETE FROM trips', []);
    await db.runAsync('DELETE FROM products', []);
    await db.runAsync('DELETE FROM stores', []);
    const storeIds = new Map<string, number>();
    const productIds = new Map<string, number>();
    let pending: (number | string)[][] = [];
    let processed = 0;
    const expected = [...trips.values()].reduce((n, trip) => n + trip.items.filter(it => !STAMP_NAME.test(it.name)).length, 0);
    onProgress?.(0, expected);
    const flush = async () => {
      if (!pending.length) return;
      const placeholders = pending.map(() => '(?,?,?,?,?)').join(',');
      await db.runAsync('INSERT INTO items (trip_id, product_id, qty, unit_price, promo) VALUES ' + placeholders, pending.flat());
      processed += pending.length;
      pending = [];
      if (processed % 1000 === 0 || processed === expected) onProgress?.(processed, expected);
    };
    for (const trip of trips.values()) {
      const sk = productKey(trip.store);
      let sid = storeIds.get(sk);
      if (sid === undefined) { sid = await storeId(db, trip.store); storeIds.set(sk, sid); }
      const inserted = await db.runAsync('INSERT INTO trips (store_id, date, stamp, discount) VALUES (?,?,?,?)', [sid, trip.date, stampOf(trip), trip.discount ?? 0]);
      for (const it of trip.items) {
        if (STAMP_NAME.test(it.name)) continue;
        const pk = JSON.stringify([productKey(it.name), it.unit]);
        let pid = productIds.get(pk);
        if (pid === undefined) { pid = await productId(db, it.name, it.unit); productIds.set(pk, pid); }
        pending.push([inserted.lastInsertRowId, pid, it.qty, it.unitPrice, it.promo ? 1 : 0]);
        if (pending.length >= 100) await flush();
      }
    }
    await flush();
    await dropUnusedProducts(db);
    if (listIncluded) {
      await db.runAsync('DELETE FROM list_items', []);
      for (const l of list) {
        await db.runAsync('INSERT OR IGNORE INTO list_items (name, key, done) VALUES (?, ?, ?)', [l.name, productKey(l.name), l.done ? 1 : 0]);
      }
    }
    if (budgetIncluded) await setPref(db, 'budget', budget ?? '');
    for (const a of aliases) {
      const p = await db.getFirstAsync<{ id: number }>('SELECT id FROM products WHERE key = ?', [productKey(a.name)]);
      if (p) await db.runAsync('INSERT OR IGNORE INTO aliases (key, product_id) VALUES (?, ?)', [a.key, p.id]);
    }
  });
  return { trips: trips.size, items };
}

export async function counts(db: Db): Promise<{ trips: number; products: number; items: number }> {
  const row = await db.getFirstAsync<{ trips: number; products: number; items: number }>(
    `SELECT (SELECT COUNT(*) FROM trips) AS trips, (SELECT COUNT(*) FROM products) AS products, (SELECT COUNT(*) FROM items) AS items`,
    [],
  );
  return row ?? { trips: 0, products: 0, items: 0 };
}

// ---------- preferences ----------

export async function getPref(db: Db, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM prefs WHERE key = ?', [key]);
  return row?.value ?? null;
}

export async function setPref(db: Db, key: string, value: string): Promise<void> {
  await db.runAsync('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
}

// ---------- statistics ----------

export type StoreSpend = { store: string; total: number; trips: number };
export type ProductSpend = { id: number; name: string; total: number; qty: number; unit: string };
export type PriceMove = { id: number; name: string; unit: string; before: number; now: number; change: number; spend: number };
export type MonthStats = {
  month: string;
  total: number;
  trips: number;
  prevTotal: number;
  byStore: StoreSpend[];
  topProducts: ProductSpend[];
  moves: PriceMove[];
  /** Price effect as a percentage of the comparable regular-price basket at its prior prices. */
  inflation: number | null;
  compared: number;
  /** Estimated price effect for comparable regular-price purchases only: actual spend minus prior price × quantity. */
  priceEffect: number;
};

function prevMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

export async function monthStats(db: Db, month: string): Promise<MonthStats> {
  const sum = await monthSummary(db, month);
  const prev = await monthSummary(db, prevMonth(month));
  const byStore = await db.getAllAsync<StoreSpend>(
    `SELECT s.name AS store, SUM(COALESCE((SELECT SUM(i.qty * i.unit_price) FROM items i WHERE i.trip_id = t.id), 0) + t.stamp - t.discount) AS total, COUNT(t.id) AS trips
     FROM trips t JOIN stores s ON s.id = t.store_id
     WHERE t.date >= ?1 || '-01' AND t.date < ?1 || '-32' GROUP BY s.id ORDER BY total DESC`,
    [month],
  );
  const topProducts = await db.getAllAsync<ProductSpend>(
    `SELECT p.id, p.name, p.unit, SUM(i.qty * i.unit_price) AS total, SUM(i.qty) AS qty
     FROM items i JOIN trips t ON t.id = i.trip_id JOIN products p ON p.id = i.product_id
     WHERE t.date >= ?1 || '-01' AND t.date < ?1 || '-32' GROUP BY p.id ORDER BY total DESC LIMIT 5`,
    [month],
  );
  // Compare regular purchases with the last regular price before the month.
  // Weight by the quantity actually bought, not the last receipt's price.
  const rows = await db.getAllAsync<{ id: number; name: string; unit: string; now: number; before: number | null; spend: number; qty: number }>(
    `SELECT p.id, p.name, p.unit, SUM(i.qty*i.unit_price)/SUM(i.qty) AS now,
       (SELECT i3.unit_price FROM items i3 JOIN trips t3 ON t3.id = i3.trip_id
         WHERE i3.product_id = p.id AND i3.promo = 0 AND i3.unit_price > 0
           AND t3.date < ?1 || '-01' ORDER BY t3.date DESC, i3.id DESC LIMIT 1) AS before,
       SUM(i.qty * i.unit_price) AS spend, SUM(i.qty) AS qty
     FROM items i JOIN trips t ON t.id = i.trip_id JOIN products p ON p.id = i.product_id
     WHERE t.date >= ?1 || '-01' AND t.date < ?1 || '-32'
       AND i.promo = 0 AND i.unit_price > 0 AND i.qty > 0 GROUP BY p.id`,
    [month],
  );
  const compared = rows.filter((r) => r.before !== null && r.before > 0 && !STAMP_NAME.test(r.name));
  const moves: PriceMove[] = compared.map((r) => ({ id: r.id, name: r.name, unit: r.unit,
    before: r.before as number, now: r.now, spend: r.spend, change: ((r.now - (r.before as number)) / (r.before as number)) * 100 }));
  const baselineCost = compared.reduce((a, r) => a + (r.before as number) * r.qty, 0);
  const priceEffect = compared.reduce((a, r) => a + r.spend - (r.before as number) * r.qty, 0);
  const inflation = baselineCost > 0 ? priceEffect / baselineCost * 100 : null;
  moves.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  return { month, total: sum.total, trips: sum.trips, prevTotal: prev.total, byStore, topProducts, moves, inflation, compared: moves.length, priceEffect: Math.round(priceEffect * 100) / 100 };
}

// ---------- "bch7al ?" : what do I usually pay, and where is it cheapest ----------

/** Regular prices first; promotional-only observations remain visible as history. */
export async function pricesByStore(db: Db, productId: number, asOf = todayIso()): Promise<StorePrice[]> {
  return storePriceObservations(await productHistory(db, productId), asOf);
}

/** Historical verdicts use the same rule as product detail: 1–5 distinct purchase days,
 * strictly before this trip's day. The database has no reliable same-day purchase time.
 */
export async function tripVerdicts(db: Db, tripId: number): Promise<Record<number, Verdict | null>> {
  const rows = await db.getAllAsync<{ id: number; unit_price: number; usual: number | null }>(
    `SELECT i.id, i.unit_price,
       (SELECT AVG(price) FROM (SELECT price, ROW_NUMBER() OVER (ORDER BY price) AS pos, COUNT(*) OVER () AS n FROM (
         SELECT SUM(o.qty*o.unit_price)/SUM(o.qty) AS price FROM items o JOIN trips ot ON ot.id = o.trip_id
         WHERE o.product_id = i.product_id AND o.promo = 0 AND o.unit_price > 0 AND o.qty > 0
           AND ot.date < t.date
         GROUP BY ot.date ORDER BY ot.date DESC LIMIT ${REFERENCE_DAYS}
       ) x) WHERE pos IN ((n+1)/2,(n+2)/2)) AS usual
     FROM items i JOIN trips t ON t.id = i.trip_id WHERE i.trip_id = ?`,
    [tripId],
  );
  const out: Record<number, Verdict | null> = {};
  for (const r of rows) out[r.id] = verdict(r.unit_price, r.usual);
  return out;
}

/** Money spent in each week of a month: days 1–7, 8–14, 15–21, 22 to the end. */
export async function weekSpend(db: Db, month: string): Promise<number[]> {
  const rows = await db.getAllAsync<{ w: number; total: number }>(
    `SELECT MIN(3, (CAST(substr(t.date, 9, 2) AS INTEGER) - 1) / 7) AS w, SUM(COALESCE((SELECT SUM(i.qty * i.unit_price) FROM items i WHERE i.trip_id = t.id), 0) + t.stamp - t.discount) AS total
     FROM trips t WHERE substr(t.date, 1, 7) = ? GROUP BY w`,
    [month],
  );
  const weeks = [0, 0, 0, 0];
  for (const r of rows) weeks[r.w] = r.total;
  return weeks;
}

// ---------- shopping list ----------

export type ListRow = { id: number; name: string; done: number };
export type ListLine = ListRow & { unit: string | null; best: { store: string; price: number } | null; prices: Record<string, number>; dates: Record<string, string> };
export type StorePlan = { store: string; total: number; covered: number; cheapest: number; recent: number };
export type ListPlan = { lines: ListLine[]; stores: StorePlan[]; todo: number; known: number };

/** Adds an article to the list. Returns false when it is already there (it is then un-ticked). */
export async function addListItem(db: Db, name: string): Promise<boolean> {
  const clean = cleanName(name);
  const product = await findProduct(db, clean);
  const display = product?.name ?? clean;
  const key = productKey(display);
  if (!key) throw new Error('Nom vide');
  const found = product
    ? await db.getFirstAsync<{ id: number }>('SELECT id FROM list_items WHERE key = ? OR key IN (SELECT a.key FROM aliases a WHERE a.product_id = ? AND NOT EXISTS (SELECT 1 FROM products p WHERE p.key = a.key AND p.id <> a.product_id)) ORDER BY id LIMIT 1', [key, product.id])
    : await db.getFirstAsync<{ id: number }>('SELECT id FROM list_items WHERE key = ?', [key]);
  if (found) {
    await db.runAsync('UPDATE list_items SET done = 0 WHERE id = ?', [found.id]);
    return false;
  }
  await db.runAsync('INSERT INTO list_items (name, key) VALUES (?, ?)', [display, key]);
  return true;
}

export async function setListDone(db: Db, id: number, done: boolean): Promise<void> {
  await db.runAsync('UPDATE list_items SET done = ? WHERE id = ?', [done ? 1 : 0, id]);
}

export async function removeListItem(db: Db, id: number): Promise<void> {
  await db.runAsync('DELETE FROM list_items WHERE id = ?', [id]);
}

export async function clearListDone(db: Db): Promise<void> {
  await db.runAsync('DELETE FROM list_items WHERE done = 1', []);
}

export async function listCount(db: Db): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM list_items WHERE done = 0', []);
  return row?.n ?? 0;
}

/**
 * The latest regular price per store, ranked by coverage first.
 * Compare total basket prices only for fully covered lists; partial totals are estimates.
 */
export async function listPlan(db: Db, asOf = todayIso()): Promise<ListPlan> {
  const rows = await db.getAllAsync<ListRow & { key: string }>('SELECT id, name, key, done FROM list_items ORDER BY done, id', []);
  const prices = await db.getAllAsync<{ key: string; unit: string; store: string; price: number; date: string }>(
    `SELECT key, unit, store, price, date FROM (
     SELECT l.key, p.unit, s.name AS store, i.unit_price AS price, t.date, i.id,
       ROW_NUMBER() OVER (PARTITION BY l.id,s.id ORDER BY t.date DESC,i.id DESC) AS rn
     FROM list_items l JOIN products p ON p.id = COALESCE((SELECT id FROM products WHERE key = l.key), (SELECT product_id FROM aliases WHERE key = l.key))
     JOIN items i ON i.product_id = p.id JOIN trips t ON t.id = i.trip_id JOIN stores s ON s.id = t.store_id
     WHERE i.promo = 0 AND i.unit_price > 0 AND t.date <= ?
     ) WHERE rn = 1 ORDER BY date DESC,id DESC`,
    [asOf],
  );
  const latest = new Map<string, { unit: string; prices: Record<string, number>; dates: Record<string,string> }>();
  for (const r of prices) {
    let e = latest.get(r.key);
    if (!e) latest.set(r.key, (e = { unit: r.unit, prices: {}, dates: {} }));
    if (!(r.store in e.prices)) { e.prices[r.store] = r.price; e.dates[r.store] = r.date; } // rows come newest first
  }
  const lines: ListLine[] = rows.map(({ key, ...row }) => {
    const e = latest.get(key);
    const all = Object.entries(e?.prices ?? {}).sort((a, b) => a[1] - b[1]);
    return { ...row, unit: e?.unit ?? null, prices: e?.prices ?? {}, dates: e?.dates ?? {}, best: all.length ? { store: all[0][0], price: all[0][1] } : null };
  });
  const todo = lines.filter((l) => !l.done);
  const plan = new Map<string, StorePlan>();
  for (const l of todo) {
    for (const [store, price] of Object.entries(l.prices)) {
      const sp = plan.get(store) ?? { store, total: 0, covered: 0, cheapest: 0, recent: 0 };
      sp.total += price;
      sp.covered++;
      if (priceAgeLabel(l.dates[store], asOf) === 'récent') sp.recent++;
      if (l.best && price <= l.best.price) sp.cheapest++;
      plan.set(store, sp);
    }
  }
  const stores = [...plan.values()].sort((a, b) => b.covered - a.covered || (a.covered === todo.length ? a.total - b.total : b.cheapest - a.cheapest) || a.store.localeCompare(b.store));
  return { lines, stores, todo: todo.length, known: todo.filter((l) => l.best).length };
}

// ---------- "Ton mois" ----------

export type MonthRecap = {
  month: string;
  total: number;
  trips: number;
  prevTotal: number;
  items: number;
  /** Where most of the money went. */
  mainStore: StoreSpend | null;
  /** Estimated savings on comparable purchases versus regular prices at other stores in the same month. */
  bestStore: { store: string; saved: number } | null;
  rise: PriceMove | null;
  drop: PriceMove | null;
  inflation: number | null;
};

export async function monthRecap(db: Db, month: string, computed?: MonthStats): Promise<MonthRecap> {
  const stats = computed?.month === month ? computed : await monthStats(db, month);
  const sum = await monthSummary(db, month);
  const bought = await db.getAllAsync<{ product_id: number; store: string; qty: number; spend: number }>(
    `SELECT i.product_id, s.name AS store, SUM(i.qty) AS qty, SUM(i.qty*i.unit_price) AS spend
     FROM items i JOIN trips t ON t.id = i.trip_id JOIN stores s ON s.id = t.store_id WHERE t.date >= ?1 || '-01' AND t.date < ?1 || '-32' GROUP BY i.product_id, s.id`,
    [month],
  );
  const avgs = await db.getAllAsync<{ product_id: number; store: string; avg: number }>(
    `SELECT i.product_id, s.name AS store, SUM(i.qty*i.unit_price)/SUM(i.qty) AS avg
     FROM items i JOIN trips t ON t.id = i.trip_id JOIN stores s ON s.id = t.store_id
     WHERE t.date >= ?1 || '-01' AND t.date < ?1 || '-32' AND i.promo = 0 AND i.qty > 0 AND i.unit_price > 0
     GROUP BY i.product_id, s.id`,
    [month],
  );
  const elsewhere = new Map<number, { store: string; avg: number }[]>();
  for (const a of avgs) elsewhere.set(a.product_id, [...(elsewhere.get(a.product_id) ?? []), a]);
  const saved = new Map<string, number>();
  for (const b of bought) {
    const others = (elsewhere.get(b.product_id) ?? []).filter((o) => o.store !== b.store);
    if (!others.length) continue;
    const ref = others.reduce((x, o) => x + o.avg, 0) / others.length;
    saved.set(b.store, (saved.get(b.store) ?? 0) + ref * b.qty - b.spend);
  }
  const best = [...saved.entries()].sort((a, b) => b[1] - a[1])[0];
  const real = stats.moves.filter((m) => !/timbre/i.test(m.name));
  const rise = [...real].sort((a, b) => b.change - a.change)[0];
  const drop = [...real].sort((a, b) => a.change - b.change)[0];
  return {
    month,
    total: stats.total,
    trips: stats.trips,
    prevTotal: stats.prevTotal,
    items: sum.items,
    mainStore: stats.byStore[0] ?? null,
    bestStore: best && best[1] >= 0.5 ? { store: best[0], saved: Math.round(best[1] * 100) / 100 } : null,
    rise: rise && rise.change > 0.05 ? rise : null,
    drop: drop && drop.change < -0.05 ? drop : null,
    inflation: stats.inflation,
  };
}

export function previousMonth(month: string): string {
  return prevMonth(month);
}
