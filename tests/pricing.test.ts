// Usual price (last 3 purchases), ticket verdicts, backup of list + budget, migration resume.
// Usage: npx tsx tests/pricing.test.ts
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as D from '../src/db';
import { priceReference, storePriceObservations, freshPriceDate, priceAgeLabel } from '../src/pricing';
import { basePrice, packSize, verdict } from '../src/format';
const mk = () => { const raw = new DatabaseSync(':memory:'); return { raw, db: { async execAsync(s: string) { raw.exec(s); }, async runAsync(s: string, p: any[] = []) { const r = raw.prepare(s).run(...p); return { lastInsertRowId: Number(r.lastInsertRowid), changes: Number(r.changes) }; }, async getAllAsync(s: string, p: any[] = []) { return raw.prepare(s).all(...p).map((r: any) => ({ ...r })); }, async getFirstAsync(s: string, p: any[] = []) { const r = raw.prepare(s).get(...p); return r ? { ...r } : null; }, async withTransactionAsync(f: any) { raw.exec('BEGIN'); try { await f(); raw.exec('COMMIT'); } catch (e) { raw.exec('ROLLBACK'); throw e; } } } as any }; };
const it = (unitPrice: number) => ({ name: 'Lait', unit: 'pièce', qty: 1, unitPrice });
(async () => {
  const { db, raw } = mk();
  await D.onOpen(db);
  const ids: number[] = [];
  for (const [d, p] of [['2026-01-01', 5], ['2026-03-01', 6], ['2026-09-01', 6.7], ['2026-10-01', 6.8], ['2026-11-01', 7.2]] as const)
    ids.push(await D.saveTrip(db, { store: 'BIM', date: d, items: [it(p)] }));
  const p = (await D.listProducts(db))[0];
  assert.equal(Math.round(p.avg_price! * 100), Math.round(((6.7 + 6.8 + 7.2) / 3) * 100)); // last 3 only
  const v1 = Object.values(await D.tripVerdicts(db, ids[0]))[0];
  assert.equal(v1, null); // nothing before the first trip
  const v5 = Object.values(await D.tripVerdicts(db, ids[4]))[0]!;
  assert.equal(v5.kind, 'high');

  // backup round trip with list + budget
  await D.addListItem(db, 'Huile'); await D.setPref(db, 'budget', '2000');
  const { csv } = await D.exportCsv(db);
  const b = mk(); await D.onOpen(b.db);
  const r = await D.importCsv(b.db, csv);
  assert.equal(r.trips, 5);
  assert.equal((await D.listPlan(b.db)).lines[0].name, 'Huile');
  assert.equal(await D.getPref(b.db, 'budget'), '2000');
  // migration resumes after a crash at version 1
  const c = mk(); await D.onOpen(c.db); c.raw.exec('PRAGMA user_version = 1'); await D.onOpen(c.db);
  // Exact freshness boundary; no future prices or ambiguous packaging conversions.
  assert.equal(freshPriceDate('2026-09-18', '2026-12-17'), true);
  assert.equal(freshPriceDate('2026-09-17', '2026-12-17'), false);
  assert.equal(freshPriceDate('2026-12-18', '2026-12-17'), false);
  assert.equal(packSize('Lait 1/2 L'), null);
  assert.equal(packSize('Pack 2x6x1L'), null);
  assert.equal(packSize('Savon 500g + 100g'), null);
  assert.equal(basePrice(10, 'pièce', 'Lait 1/2 L'), null);

  const f = mk(); await D.onOpen(f.db);
  const buy = (date: string, store: string, unitPrice: number, qty = 1, promo = false) =>
    D.saveTrip(f.db, { date, store, items: [{ ...it(unitPrice), qty, promo }] });
  await buy('2026-01-01', 'Ancien', 1);
  await buy('2026-11-01', 'BIM', 10);
  await buy('2026-11-01', 'BIM', 12, 3); // same day counts once (weighted day price 11.5)
  const early = await buy('2026-11-02', 'BIM', 11);
  assert.deepEqual(Object.values(await D.tripVerdicts(f.db, early))[0], verdict(11, 6.25));
  await buy('2026-11-03', 'Promo seule', 2, 1, true);
  const later = await buy('2026-11-04', 'Marjane', 13);
  const milk = (await D.findProduct(f.db, 'Lait'))!;
  const h = await D.productHistory(f.db, milk.id);
  const ref = priceReference(h, '2026-11-04', true);
  assert.deepEqual(ref, { count: 3, usual: 11, latestDate: '2026-11-02' });
  assert.deepEqual(Object.values(await D.tripVerdicts(f.db, later))[0], verdict(13, ref.usual));
  await buy('2026-11-05', 'BIM', 3, 1, true);
  await buy('2026-12-18', 'Futur', 0.1);
  const allHistory = await D.productHistory(f.db, milk.id);
  const snapshot = await D.exportCsv(f.db);
  const stores = await D.pricesByStore(f.db, milk.id, '2026-12-17');
  assert.deepEqual(stores, storePriceObservations(allHistory, '2026-12-17'));
  assert.deepEqual(stores.filter(x => x.eligible).map(x => [x.store, x.price]), [['Ancien', 1], ['BIM', 11], ['Marjane', 13]]);
  assert.equal(stores.find(x => x.store === 'Ancien')?.eligible, true);
  assert.equal(stores.find(x => x.store === 'Promo seule')?.promo, true);
  assert.equal(stores.some(x => x.store === 'Futur'), false);
  assert.equal(priceReference(allHistory, '2027-04-01').usual, 11);
  await D.addListItem(f.db, 'Lait');
  const plan = await D.listPlan(f.db, '2026-12-17');
  assert.deepEqual(plan.lines[0].best, { store: 'Ancien', price: 1 });
  assert.deepEqual(Object.keys(plan.lines[0].prices).sort(), ['Ancien', 'BIM', 'Marjane']);
  assert.equal((await D.listPlan(f.db, '2027-04-01')).lines[0].best?.price, 0.1);
  assert.equal(priceAgeLabel('2026-01-01','2026-12-17'),'très ancien');
  const oldOnly = priceReference([{ date: '2026-01-01', store: 'Ancien', unit_price: 8, qty: 1, promo: 0 }], '2026-12-17');
  assert.deepEqual(oldOnly, { count: 1, usual: 8, latestDate: '2026-01-01' });
  assert.equal(priceAgeLabel(oldOnly.latestDate!, '2026-12-17'), 'très ancien');
  assert.deepEqual(priceReference([{ date: '2026-12-01', store: 'Promo', unit_price: 2, qty: 1, promo: 1 }], '2026-12-17'), { count: 0, usual: null, latestDate: null });
  // Pricing is read-only, including promotional history.
  assert.deepEqual(await D.productHistory(f.db, milk.id), allHistory);
  assert.equal((await D.exportCsv(f.db)).rows, snapshot.rows);

  const m = mk(); await D.onOpen(m.db);
  const mb = (date: string, store: string, price: number, qty = 1, promo = false) =>
    D.saveTrip(m.db, { date, store, items: [{ ...it(price), qty, promo }] });
  await mb('2026-10-25', 'BIM', 10);
  await mb('2026-11-01', 'BIM', 12, 3);
  await mb('2026-11-02', 'BIM', 8, 1);
  await mb('2026-11-03', 'BIM', 2, 1, true);
  await mb('2026-11-04', 'Marjane', 13, 1);
  const ms = await D.monthStats(m.db, '2026-11');
  assert.equal(ms.total, 59, 'actual spending includes promotions');
  assert.equal(ms.moves[0].now, 57 / 5, 'regular quantity-weighted price');
  assert.equal(ms.priceEffect, 7, 'actual regular spend minus prior price × qty');
  assert.ok(Math.abs(ms.inflation! - 14) < 1e-9);
  const recapBefore = await D.monthRecap(m.db, '2026-11');
  await mb('2026-12-01', 'Marjane', 999);
  assert.deepEqual(await D.monthRecap(m.db, '2026-11'), recapBefore, 'future purchases cannot rewrite past savings');
  assert.equal((await D.monthStats(m.db, '2026-11')).total, 59);
  // A full basket must be ranked by the total, not the number of low-priced items.
  const basket = mk(); await D.onOpen(basket.db);
  for (const [store, prices] of [['A', [1, 1, 100]], ['B', [2, 2, 5]]] as const) {
    await D.saveTrip(basket.db, { date: '2026-12-01', store, items: prices.map((unitPrice, i) =>
      ({ name: ['Riz', 'Sucre', 'Lait'][i], unit: 'pièce', qty: 1, unitPrice })) });
  }
  for (const name of ['Riz', 'Sucre', 'Lait']) await D.addListItem(basket.db, name);
  assert.deepEqual((await D.listPlan(basket.db, '2026-12-17')).stores.map(x => [x.store, x.total]), [['B', 9], ['A', 102]]);
  console.log('ok');
})();
