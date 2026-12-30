// v4 « Majorelle Nuit »: aliases, promo flag, pack sizes, name matching, price effect.
// Usage: npx tsx tests/products.test.ts
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import * as D from '../src/db';
import { basePrice, closestName, dh, packSize, productConflict, ryal, similarity, verdict } from '../src/format';
import { productIcon, storeBrand, storeIcon } from '../src/icons';
import { productCategory } from '../src/product-category';
import { receiptMemory } from '../src/receipt-matching';

function adapter(): any {
  const raw = new DatabaseSync(':memory:');
  return {
    async execAsync(sql: string) { raw.exec(sql); },
    async runAsync(sql: string, params: any[] = []) { const r = raw.prepare(sql).run(...params); return { lastInsertRowId: Number(r.lastInsertRowid), changes: Number(r.changes) }; },
    async getAllAsync(sql: string, params: any[] = []) { return raw.prepare(sql).all(...params).map((r: any) => ({ ...r })); },
    async getFirstAsync(sql: string, params: any[] = []) { const r = raw.prepare(sql).get(...params); return r ? { ...r } : null; },
    async withTransactionAsync(fn: () => Promise<void>) { raw.exec('BEGIN'); try { await fn(); raw.exec('COMMIT'); } catch (e) { raw.exec('ROLLBACK'); throw e; } },
  };
}

async function main() {
  // pack sizes -> price per kg / L
  assert.deepEqual(packSize('Huile Lesieur 5L'), { amount: 5, base: 'L' });
  assert.deepEqual(packSize('Farine 500G'), { amount: 0.5, base: 'kg' });
  assert.deepEqual(packSize('Coca 33CL'), { amount: 0.33, base: 'L' });
  assert.deepEqual(packSize('Eau Sidi Ali 6x1,5L'), { amount: 9, base: 'L' });
  assert.equal(packSize('Lait Centrale'), null);
  assert.equal(packSize('Pile LR06'), null);
  assert.deepEqual(basePrice(96.5, 'pièce', 'Huile 5L'), { price: 19.3, base: 'L' });
  assert.equal(basePrice(7.5, 'pièce', 'Lait 1L'), null, 'a 1 L pack adds nothing');
  assert.deepEqual(basePrice(8, 'kg', 'Tomates'), { price: 8, base: 'kg' });
  assert.equal(dh(12.5), '12,50 DH');
  assert.equal(ryal(6), '120 ryal');

  // name matching
  assert.ok(similarity('LAIT CENTRALE 1L DEMI', 'Lait Centrale 1L') >= 0.6);
  assert.ok(similarity('Huile Lesieur', 'Farine Mouna') < 0.3);
  const known = [{ name: 'Lait Centrale 1L' }, { name: 'Huile Lesieur 5L' }];
  assert.equal(closestName('LAIT CENTRALE DEMI ECR', known)?.name, 'Lait Centrale 1L');
  assert.equal(closestName('Lait Centrale 1L', known), null, 'exact names need no question');
  assert.equal(closestName('Sardines', known), null);
  assert.equal(closestName('Huile Lesieur 1L', known), null);
  assert.equal(productConflict({name:'Farine 500 g'}, {name:'Farine 0.5 kg'}), null);
  assert.ok(productConflict({name:'Eau 6x1L'}, {name:'Eau 1x6L'}));
  assert.ok(productConflict({name:'حليب 500 مل'}, {name:'Lait 1L'}));
  assert.ok(productConflict({name:'Lait entier'}, {name:'Lait écrémé'}));
  assert.ok(productConflict({name:'Coca Original'}, {name:'Coca Zero'}));
  assert.ok(productConflict({name:'Riz',unit:'kg'}, {name:'Riz',unit:'pièce'}));
  assert.equal(closestName('Lait Centrale', [{name:'Lait Centrale 1L',unit:'kg'}], 0.6, 'pièce'), null);

  // Product-memory regression: use a separate database so the original history tests stay intact.
  const memoryDb = adapter();
  await D.onOpen(memoryDb);
  await D.saveTrip(memoryDb, { store: 'Marjane', date: '2026-10-01', items: [
    { name: 'Lait Centrale 1L', unit: 'pièce', qty: 1, unitPrice: 7, confirmedReceiptAlias: 'حليب سنطرال لتر' },
    { name: 'Lait Centrale 500 ml', unit: 'pièce', qty: 1, unitPrice: 4 },
    { name: 'Huile Lesieur 5L', unit: 'pièce', qty: 1, unitPrice: 95 },
  ] });
  const milk1 = (await D.findProduct(memoryDb, 'Lait Centrale 1L'))!;
  const milk500 = (await D.findProduct(memoryDb, 'Lait Centrale 500 ml'))!;
  const readMemory = async () => receiptMemory(await D.listProducts(memoryDb, '', 'name', -1), await D.listReceiptAliases(memoryDb));
  let recognize = await readMemory();
  assert.equal(recognize({ name: 'Traduction imprécise', rawName: 'حَلِيب سنطرال لتر', unit: 'pièce' }).exact?.id, milk1.id);
  const fuzzy = recognize({ name: 'Produit laitier', rawName: 'حليب سنطرال', unit: 'pièce' });
  assert.equal(fuzzy.exact, null);
  assert.equal(fuzzy.suggestion?.id, milk1.id);
  assert.equal(await D.findProduct(memoryDb, 'حليب سنطرال'), null, 'a suggestion alone must not write an alias');
  await D.saveTrip(memoryDb, { store: 'BIM', date: '2026-10-02', items: [
    { name: milk1.name, unit: milk1.unit, qty: 2, unitPrice: 7, confirmedReceiptAlias: 'حليب سنطرال' },
  ] });
  recognize = await readMemory();
  assert.equal(recognize({ name: 'Autre traduction', rawName: 'حليب سنطرال', unit: 'pièce' }).exact?.id, milk1.id);
  assert.equal((await D.getProduct(memoryDb, milk1.id))?.n, 2);
  assert.equal((await D.listProducts(memoryDb)).length, 3);
  const translated = recognize({ name: milk1.name, rawName: 'حليب جديد', unit: 'pièce' });
  assert.equal(translated.exact, null);
  assert.equal(translated.suggestion?.id, milk1.id);
  assert.equal(translated.reviewRequired, true);
  const collision = recognize({ name: milk500.name, rawName: 'حليب سنطرال', unit: 'pièce' });
  assert.equal(collision.exact, null);
  assert.equal(collision.reviewRequired, true);
  assert.equal(collision.suggestion, null, 'a contradictory pack size must not be suggested');
  const wrongUnit = recognize({ name: milk1.name, unit: 'kg' });
  assert.equal(wrongUnit.exact, null);
  assert.equal(wrongUnit.suggestion, null);
  assert.equal(wrongUnit.reviewRequired, true);
  assert.equal(recognize({ name: 'Huile Lesieur 1L', unit: 'pièce' }).suggestion, null);
  await D.addAlias(memoryDb, 'HUILE LESIEUR TABLE 5L', (await D.findProduct(memoryDb, 'Huile Lesieur 5L'))!.id);
  recognize = await readMemory();
  assert.equal(recognize({ name: 'LESIEUR TABLE', unit: 'pièce' }).suggestion?.name, 'Huile Lesieur 5L');
  const ties = receiptMemory([{id: 1, name: 'Riz blanc', unit: 'kg'}, {id: 2, name: 'Riz rond', unit: 'kg'}], []);
  assert.equal(ties({name:'Riz',unit:'kg'}).suggestion, null);

  // verdict band ±5 %
  assert.equal(verdict(7.3, 7)!.kind, 'normal');
  assert.equal(verdict(7.4, 7)!.kind, 'high');
  assert.equal(verdict(6.6, 7)!.kind, 'good');

  // icons never fall back to colour emoji, always a named icon
  assert.equal(productIcon('Lait Centrale'), 'dairy');
  assert.equal(storeIcon('Souk Had'), 'market');
  assert.equal(storeBrand('BİM Rabat'), 'bim');
  assert.equal(storeBrand('Carrefour-Market Casa'), 'carrefour-market');
  assert.equal(storeBrand('Carrefour'), 'carrefour');
  assert.equal(storeBrand('Marjane Market'), 'marjane-market');
  assert.equal(storeBrand('مرجان'), 'marjane');
  assert.equal(storeBrand('Aswak Assalam'), 'aswak-assalam');
  assert.equal(storeBrand('Bimbo'), null);
  assert.equal(productCategory('Beurre Jaouda 200 g'), 'butter');
  assert.equal(productCategory('Chocolat noir Jardin 100 g'), 'chocolate');
  assert.equal(productCategory('Coca-Cola Zero 1 L'), 'cola');
  assert.equal(productCategory('Dentifrice Rivage 50 ml'), 'toothpaste');
  assert.equal(productCategory('Produit non reconnu'), 'pack');
  const receiptThumbnails = {
    'Boisson gazeuse pomme 1.5L': 'soda',
    'Boisson gazeuse 1L Hawaii': 'soda',
    'Edam boule Acheese Au KG': 'cheese',
    'Oland Slice 24T': 'cheese',
    'CRÈME DESSERT CARAME': 'dessert',
    'DESSERT CHOCO DANETT': 'dessert',
    'DANETTE TIRAMISU 80G': 'dessert',
    'CREME 450ML GASTRO': 'cream',
    'Café 3 en 1 crèm Nescafe': 'coffee',
    'CHERGUI FAWAKIH MANGUE': 'yogurtDrink',
    'PACK GAUFRETTES CHOC': 'wafer',
    'Filet de poulet': 'poultry',
    'Pilon de poulet': 'poultry',
    'Faux filet de veau au KG': 'meat',
    'Olive vert (bla 3dem)': 'olives',
    'Huile d’olive 1 L': 'oil',
    'AVOCAT LOCAL (kg)': 'avocado',
    'Burger 4P Bimbo': 'buns',
    'PAIN DE MIE PAIN D O': 'sandwichBread',
    '15-Lot de 3 torchons FRE': 'towel',
    'Chewing Gum Original': 'gum',
    'Salade': 'salad',
    'Sach 200 g Witors': 'candy',
    'Thé Sultan 200 g': 'tea',
    'Sac E Shop PETI65GS': 'pack',
  } as const;
  for (const [label, category] of Object.entries(receiptThumbnails)) {
    assert.equal(productCategory(label), category, label);
  }



  const db = adapter();
  await D.onOpen(db);
  await D.onOpen(db);
  const t1 = await D.saveTrip(db, { store: 'Marjane', date: '2026-10-01', items: [
    { name: 'Lait Centrale 1L', unit: 'pièce', qty: 2, unitPrice: 7 },
    { name: 'Huile Lesieur 5L', unit: 'pièce', qty: 1, unitPrice: 95 },
  ] });
  await D.saveTrip(db, { store: 'BIM', date: '2026-10-08', items: [{ name: 'Lait Centrale 1L', unit: 'pièce', qty: 1, unitPrice: 7.2 }] });
  // promo price stays out of the usual price
  await D.saveTrip(db, { store: 'Carrefour', date: '2026-10-15', items: [{ name: 'Lait Centrale 1L', unit: 'pièce', qty: 4, unitPrice: 5, promo: true }] });
  let milk = (await D.findProduct(db, 'lait centrale 1l'))!;
  assert.equal(milk.avg_price!.toFixed(2), ((7 + 7.2) / 2).toFixed(2), 'promo excluded from usual price');
  const hist = await D.productHistory(db, milk.id);
  assert.equal(hist.filter((h) => h.promo).length, 1);

  const storeScope = { store: 'Marjane' };
  const storeMilk = await D.listProducts(db, 'lait', 'recent', 1, 0, storeScope);
  assert.deepEqual(storeMilk.map(p => [p.last_price, p.prev_price, p.n]), [[7, null, 1]]);
  assert.equal(await D.countCatalog(db, 'lait', 'recent', storeScope), 1);
  assert.equal(await D.countCatalog(db, '', 'recent', { ...storeScope, promotions: true }), 0);
  assert.deepEqual((await D.listProducts(db, '', 'recent', 10, 0, { promotions: true })).map(p => p.id), [milk.id]);

  // alias: a receipt spelling linked once resolves by itself next time
  await D.addAlias(db, 'LAIT CENTRALE DEMI ECR', milk.id);
  assert.equal((await D.findProduct(db, 'Lait centrale demi ecr'))!.id, milk.id);
  await D.saveTrip(db, { store: 'Marjane', date: '2026-11-02', items: [{ name: 'LAIT CENTRALE DEMI ECR', unit: 'pièce', qty: 1, unitPrice: 7.5 }] });
  milk = (await D.getProduct(db, milk.id))!;
  assert.equal(milk.n, 4, 'scanned spelling joined the same history');
  assert.equal(await D.countCatalog(db, '', 'recent', { promotions: true }), 0);
  assert.equal(await D.countCatalog(db, '', 'moves', storeScope), 1);
  assert.equal((await D.listProducts(db, 'demi ecr', 'moves', 10, 0, storeScope))[0]?.prev_price, 7);
  assert.equal((await D.listProducts(db)).length, 2);
  assert.deepEqual(await D.listAliases(db, milk.id), ['lait centrale demi ecr']);

  // rename keeps the old spelling as an alias; merge moves aliases to the survivor
  const huile = (await D.findProduct(db, 'Huile Lesieur 5L'))!;
  await D.addListItem(db, huile.name);
  await D.updateProduct(db, huile.id, 'Huile de table 5L', 'pièce');
  assert.equal((await D.listPlan(db, '2026-11-03')).lines[0].name, 'Huile de table 5L');
  assert.ok((await D.listPlan(db, '2026-11-03')).lines[0].best);
  await D.removeListItem(db, (await D.listPlan(db, '2026-11-03')).lines[0].id);
  assert.equal((await D.findProduct(db, 'huile lesieur 5l'))!.id, huile.id);
  const t5 = await D.saveTrip(db, { store: 'BIM', date: '2026-11-03', items: [{ name: 'Lait UHT 1L', unit: 'pièce', qty: 1, unitPrice: 7 }] });
  const uht = (await D.findProduct(db, 'Lait UHT 1L'))!;
  await D.addListItem(db, 'Lait UHT 1L');
  await D.addListItem(db, 'Lait Centrale 1L');
  await D.addAlias(db, 'حليب سنطرال', milk.id);
  assert.equal((await D.listProducts(db, 'حليب'))[0].id, milk.id);
  assert.equal((await D.listProducts(db, 'demi ecr'))[0].id, milk.id);
  await assert.rejects(D.addAlias(db, 'حليب سنطرال', uht.id), /autre produit/);
  await assert.rejects(D.updateProduct(db, uht.id, 'حليب سنطرال', 'pièce'), /Nom déjà utilisé/);
  await assert.rejects(D.updateProduct(db, uht.id, 'Lait Centrale 1L', 'pièce'), /Nom déjà utilisé/);
  assert.ok((await D.mergeCandidates(db,uht)).some(p=>p.id===milk.id));
  assert.equal((await D.mergeCandidates(db,uht,'حليب'))[0]?.id,milk.id);
  assert.equal((await D.mergeCandidates(db,uht,'Lait Centrale 1L'))[0]?.id,milk.id);
  assert.ok(!(await D.mergeCandidates(db,uht,'huile')).length);
  const totalsBefore = await D.listTrips(db);
  const preMerge = await D.exportCsv(db);
  const survivor = await D.mergeProducts(db, uht, milk);
  assert.deepEqual(await D.listTrips(db), totalsBefore);
  assert.equal((await D.listPlan(db, '2026-11-03')).lines.length, 1);
  assert.equal((await D.listPlan(db, '2026-11-03')).lines[0].name, milk.name);
  assert.equal(await D.addListItem(db, 'حليب سنطرال'), false);
  assert.ok((await D.listPlan(db, '2026-11-03')).lines[0].best);
  assert.equal(survivor, milk.id);
  assert.equal((await D.findProduct(db, 'lait uht 1l'))!.id, milk.id, 'merged name points at the survivor');
  const recovery = adapter();
  await D.onOpen(recovery);
  await D.importCsv(recovery, preMerge.csv);
  assert.notEqual((await D.findProduct(recovery, 'Lait UHT 1L'))!.id, (await D.findProduct(recovery, 'Lait Centrale 1L'))!.id);
  assert.equal((await D.listPlan(recovery, '2026-11-03')).lines.length, 2);
  assert.deepEqual((await D.listTrips(recovery)).map(x => x.total).sort(), totalsBefore.map(x => x.total).sort());
  await assert.rejects(D.addAlias(db, 'Huile de table 1L', huile.id), /Contenances/);
  await assert.rejects(D.updateProduct(db, huile.id, 'Huile de table 1L', 'pièce'), /Contenances/);
  // Simulate a legacy shadowed alias. The canonical name must keep priority.
  await db.runAsync('INSERT INTO aliases(key,product_id) VALUES (?,?)', ['huile de table 5l', milk.id]);
  assert.equal((await D.findProduct(db,'Huile de table 5L'))!.id,huile.id);
  assert.deepEqual((await D.listProducts(db,'huile de table 5l')).map(p=>p.id),[huile.id]);
  await assert.rejects(D.updateProduct(db,huile.id,'Huile de table premium 5L','pièce'),/Ancien libellé en conflit/);
  await D.removeAlias(db,'huile de table 5l');

  // backup round trip keeps promo and aliases
  const { csv } = await D.exportCsv(db);
  assert.match(csv, /;promo;course/);
  const db2 = adapter();
  await D.onOpen(db2);
  await D.importCsv(db2, csv);
  const milk2 = (await D.findProduct(db2, 'LAIT CENTRALE DEMI ECR'))!;
  assert.equal(milk2.name, 'Lait Centrale 1L');
  assert.equal((await D.productHistory(db2, milk2.id)).filter((h) => h.promo).length, 1);
  assert.deepEqual(await D.productHistory(db2, milk2.id), await D.productHistory(db, milk.id));
  assert.equal((await D.listProducts(db2, 'حليب'))[0].id, milk2.id);

  // month: price effect = (now − before) × qty
  const nov = await D.monthStats(db, '2026-11');
  assert.ok(nov.priceEffect > 0, 'milk dearer in November');
  void t1; void t5;

  // a v4 database (version 4) upgrades in place without losing anything
  const old = adapter();
  await old.execAsync(`CREATE TABLE stores (id INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE);
    CREATE TABLE products (id INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, unit TEXT NOT NULL DEFAULT 'pièce');
    CREATE TABLE trips (id INTEGER PRIMARY KEY NOT NULL, store_id INTEGER NOT NULL REFERENCES stores(id), date TEXT NOT NULL);
    CREATE TABLE items (id INTEGER PRIMARY KEY NOT NULL, trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products(id), qty REAL NOT NULL, unit_price REAL NOT NULL);
    CREATE TABLE prefs (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    CREATE TABLE list_items (id INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, done INTEGER NOT NULL DEFAULT 0);
    INSERT INTO stores VALUES (1, 'BIM', 'bim'); INSERT INTO products VALUES (1, 'Sucre', 'sucre', 'kg');
    INSERT INTO trips VALUES (1, 1, '2026-09-01'); INSERT INTO items VALUES (1, 1, 1, 2, 9.5);
    PRAGMA user_version = 4;`);
  await D.onOpen(old);
  const sugar = (await D.getTrip(old, 1))!;
  assert.equal(sugar.items[0].unit_price, 9.5);
  assert.equal(sugar.items[0].promo, 0);
  // a phone whose user_version is already 5 but has no aliases table / promo column is repaired
  const ahead = adapter();
  await ahead.execAsync(`CREATE TABLE stores (id INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE);
    CREATE TABLE products (id INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, unit TEXT NOT NULL DEFAULT 'pièce');
    CREATE TABLE trips (id INTEGER PRIMARY KEY NOT NULL, store_id INTEGER NOT NULL REFERENCES stores(id), date TEXT NOT NULL);
    CREATE TABLE items (id INTEGER PRIMARY KEY NOT NULL, trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products(id), qty REAL NOT NULL, unit_price REAL NOT NULL);
    INSERT INTO stores VALUES (1, 'BIM', 'bim'); INSERT INTO products VALUES (1, 'Sucre', 'sucre', 'kg');
    INSERT INTO trips VALUES (1, 1, '2026-09-01'); INSERT INTO items VALUES (1, 1, 1, 2, 9.5);
    PRAGMA user_version = 5;`);
  await D.onOpen(ahead);
  assert.deepEqual(await D.schemaInfo(ahead), { version: 7, ok: true });
  assert.equal((await D.getTrip(ahead, 1))!.items[0].promo, 0, 'trip opens');
  assert.equal((await D.listProducts(ahead)).length, 1, 'products list works');
  assert.equal(await D.findProduct(ahead, 'Sucre').then((p) => p!.name), 'Sucre', 'scan lookup works');
  // v6: the stamp duty saved as a product line moves onto its trip, and the product disappears
  const stamped = adapter();
  await stamped.execAsync(`CREATE TABLE stores (id INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE);
    CREATE TABLE products (id INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, unit TEXT NOT NULL DEFAULT 'pièce');
    CREATE TABLE trips (id INTEGER PRIMARY KEY NOT NULL, store_id INTEGER NOT NULL REFERENCES stores(id), date TEXT NOT NULL);
    CREATE TABLE items (id INTEGER PRIMARY KEY NOT NULL, trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products(id), qty REAL NOT NULL, unit_price REAL NOT NULL, promo INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE aliases (key TEXT PRIMARY KEY NOT NULL, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE);
    INSERT INTO stores VALUES (1, 'BIM', 'bim');
    INSERT INTO products VALUES (1, 'Sucre', 'sucre', 'kg'); INSERT INTO products VALUES (2, 'Droit de timbre', 'droit de timbre', 'pièce');
    INSERT INTO trips VALUES (1, 1, '2026-11-01'); INSERT INTO items VALUES (1, 1, 1, 2, 9.5, 0); INSERT INTO items VALUES (2, 1, 2, 1, 0.05, 0);
    PRAGMA user_version = 5;`);
  await D.onOpen(stamped);
  const st1 = (await D.getTrip(stamped, 1))!;
  assert.deepEqual([st1.items.map((i) => i.name), st1.trip.stamp, st1.trip.total, st1.trip.n], [['Sucre'], 0.05, 19.05, 1]);
  assert.deepEqual((await D.listProducts(stamped)).map((p) => p.name), ['Sucre'], 'stamp duty is not a product');
  assert.equal((await D.monthSummary(stamped, '2026-11')).total, 19.05, 'month total keeps the tax');
  // saving / editing a trip with its stamp, and a backup round trip
  const id = await D.saveTrip(stamped, { store: 'Marjane', date: '2026-11-20', stamp: 0.25, items: [{ name: 'Huile', unit: 'pièce', qty: 1, unitPrice: 100 }] });
  assert.equal((await D.getTrip(stamped, id))!.trip.total, 100.25);
  await D.saveTrip(stamped, { id, store: 'Marjane', date: '2026-11-20', stamp: 0, items: [{ name: 'Huile', unit: 'pièce', qty: 1, unitPrice: 100 }] });
  assert.equal((await D.getTrip(stamped, id))!.trip.stamp, 0, 'paid by card: stamp removed');
  const { csv: stampCsv } = await D.exportCsv(stamped);
  await D.importCsv(stamped, stampCsv);
  const back = (await D.listTrips(stamped)).find((t) => t.date === '2026-11-01')!;
  assert.deepEqual([back.stamp, back.total, back.n], [0.05, 19.05, 1], 'backup keeps the stamp on its trip');
  assert.equal((await D.listProducts(stamped)).some((p) => /timbre/i.test(p.name)), false);
  console.log('v4 tests passed');
}

main().catch((e) => { console.error(e); process.exit(1); });

// --- calendar helpers
import { monthGrid, shiftMonth } from '../src/format';
{
  const g = monthGrid('2026-11'); // 1 Nov 2026 is a Sunday -> 6 empty cells before it (Monday-first)
  if (g[0].filter((c) => c === null).length !== 6 || g[0][6] !== '2026-11-01') throw new Error('monthGrid lead');
  if (g.flat().filter(Boolean).length !== 30 || g.some((w) => w.length !== 7)) throw new Error('monthGrid size');
  if (shiftMonth('2026-12', 1) !== '2027-01' || shiftMonth('2026-01', -1) !== '2025-12') throw new Error('shiftMonth');
  console.log('calendar helpers ok');
}
