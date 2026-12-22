// Usage: npx tsx tests/gemini.test.ts — Gemini reply -> articles
import assert from 'node:assert/strict';
import { callGemini, GEMINI_MODELS, geminiRead, geminiText, geminiToReceipt } from '../backend/src/gemini';
import { hasArabicLetters } from '../src/format';
import { productSearchUrl, receiptProductCode, searchableBarcode } from '../src/product-search';

const reply = (text: string) => ({ status: 'completed', steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text }] }] });

// Arabic receipt, a weight whose printed quantity is rounded, a nameless line, stamp duty twice
const soufi = geminiToReceipt(geminiText(reply('```json\n' + JSON.stringify({
  store: 'SOUFI alimentation', date: '2026-11-12', total: 71.88, article_count: 5,
  items: [
    { name: 'كريم كاسطرو 1لتر', qty: 1, unit: 'piece', unit_price: 28, line_total: 28 },
    { name: 'شعرية صنية 250 غ', qty: 2, unit: 'piece', unit_price: 9, line_total: 18 },
    { name: 'فطر اسود عبار', qty: 0.04, unit: 'kg', unit_price: 240, line_total: 10.8 },
    { name: '', qty: 1, unit: 'piece', unit_price: 7, line_total: 7 },
    { name: 'TOTAL', qty: 1, unit: 'piece', unit_price: 63.8, line_total: 63.8 },
    { name: 'Droits de timbre', qty: 1, unit: 'piece', unit_price: 0.08, line_total: 0.08 },
    { name: 'DONT DROIT DE TIMBRE', qty: 1, unit: 'piece', unit_price: 0.08, line_total: 0.08 },
  ],
}) + '\n```')));
assert.equal(soufi.store, 'Soufi');
assert.equal(soufi.date, '2026-11-12');
assert.equal(soufi.total, 71.88);
assert.equal(soufi.expected, 5);
assert.deepEqual(soufi.items.map((i) => [i.name, i.qty, i.unitPrice, i.unit, !!i.unnamed]), [
  ['كريم كاسطرو 1لتر', 1, 28, 'pièce', false],
  ['شعرية صنية 250 غ', 2, 9, 'pièce', false],
  ['فطر اسود عبار', 0.045, 240, 'kg', false],
  ['Article à nommer', 1, 7, 'pièce', true],
]);
assert.equal(soufi.stamp, 0.08, 'stamp duty is kept apart, once');

// A wrong unit price is corrected from the printed line amount; strings and commas are accepted
const fix = geminiToReceipt('{"store":"Carrefour Market Agadir","date":"12/11/2026","total":"15,00","article_count":null,"items":[{"name":"LAIT UHT","qty":"3","unit":"piece","unit_price":"4,50","line_total":"15,00"},{"name":"x","qty":1,"unit":"piece","unit_price":0,"line_total":0}]}');
assert.equal(fix.store, 'Carrefour Market');
assert.equal(fix.date, null);
assert.equal(fix.total, 15);
assert.deepEqual(fix.items.map((i) => [i.name, i.qty, i.unitPrice]), [['LAIT UHT', 3, 5]]);

// Older reply shape, error replies, and junk
assert.equal(geminiText({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }), 'ok');
assert.throws(() => geminiText({ error: { message: 'API key not valid' } }), /API key not valid/);
assert.throws(() => geminiToReceipt('désolé'), /liste/);
// The new reply shape: stamp duty in its own field
const own = geminiToReceipt('{"store":"BIM","date":null,"total":8.98,"article_count":1,"stamp_duty":0.08,"items":[{"name":"GAUFRETTE","qty":1,"unit":"piece","unit_price":8.9,"line_total":8.9}]}');
assert.deepEqual([own.items.length, own.stamp], [1, 0.08]);
// Not on the ticket: never guessed from the total
const inferred = geminiToReceipt('{"store":"BIM","date":null,"total":100.25,"article_count":1,"stamp_duty":null,"items":[{"name":"HUILE","qty":1,"unit":"piece","unit_price":100,"line_total":100}]}');
assert.equal(inferred.stamp, null);
// Paid by card: total = articles, no stamp
assert.equal(fix.stamp, null);
const short = geminiToReceipt('{"store":"BIM","date":null,"total":19.5,"article_count":2,"stamp_duty":null,"items":[{"n":"LAIT","q":2,"k":false,"p":null,"t":13},{"n":"TOMATE","q":0.75,"k":true,"p":8,"t":6}]}');
assert.equal(short.items.length, 2);
assert.equal(short.items[0].unitPrice, 6.5);
assert.equal(short.items[1].unit, 'kg');
assert.equal(short.items[1].unitPrice, 8);
// Smart names: French normalization preserves the original receipt spelling and amounts.
const smart = geminiToReceipt(JSON.stringify({
  store: 'Soufi', date: null, total: 40, article_count: null, stamp_duty: null,
  items: [
    { n: 'حليب سنطرال 1 لتر', f: 'Lait Centrale 1 L', q: 2, k: false, p: null, t: 16 },
    { n: 'LS TND 750', f: null, q: 1, k: false, p: null, t: 10 },
    { n: 'طماطم', f: 'Tomates', q: 0.5, k: true, p: 8, t: 4 },
    { n: '', f: 'Marque inventée', q: 1, k: false, p: null, t: 10 },
  ],
}));
assert.deepEqual(smart.items.map((i) => [i.name, i.rawName, i.qty, i.unitPrice, i.unit, !!i.unnamed]), [
  ['Lait Centrale 1 L', 'حليب سنطرال 1 لتر', 2, 8, 'pièce', false],
  ['LS TND 750', undefined, 1, 10, 'pièce', false],
  ['Tomates', 'طماطم', 0.5, 8, 'kg', false],
  ['Article à nommer', undefined, 1, 10, 'pièce', true],
]);
assert.equal(smart.rows[0], 'حليب سنطرال 1 لتر  2 x 8.00');
assert.equal(smart.items.reduce((sum, i) => sum + i.qty * i.unitPrice, 0), 40);
const filtered = geminiToReceipt(JSON.stringify({ items: [
  { n: 'TOTAL', f: 'Article', q: 1, k: false, p: null, t: 10 },
  { n: 'Droits de timbre', f: 'Taxe', q: 1, k: false, p: null, t: 0.2 },
]}));
assert.equal(filtered.items.length, 0);
assert.equal(filtered.stamp, 0.2);
const partial = geminiToReceipt(JSON.stringify({ items: [
  { n: 'كريم كاسطرو 1 لتر', f: 'Crème Kastro 1 L', q: 1, k: false, p: null, t: 28 },
  { n: 'شعرية صينية 250 غ', f: 'Vermicelles chinois 250 g', q: 2, k: false, p: null, t: 18 },
  { n: 'منتج غير واضح', f: null, q: 1, k: false, p: null, t: 5 },
  { n: 'فطر أسود', f: 'Champignons أسود', q: 0.5, k: true, p: 8, t: 4 },
]}));
assert.deepEqual(partial.items.map((i) => hasArabicLetters(i.name)), [false, false, true, true]);
assert.equal(partial.items[0].rawName, 'كريم كاسطرو 1 لتر');
assert.equal(partial.items[1].unitPrice, 9);
assert.equal(hasArabicLetters('Lait ١ لتر'), true);
assert.equal(hasArabicLetters('Lait ١ L'), false);
// Receipt fixtures transcribed from six real examples. No customer or loyalty data.
const piece = (n: string, f: string | null, t: number, q = 1) => ({ n, f, q, k: false, p: null, t });
const kg = (n: string, f: string, q: number, p: number, t: number) => ({ n, f, q, k: true, p, t });
const fixture = (store: string, date: string, total: number, article_count: number, stamp_duty: number | null, items: object[]) =>
  geminiToReceipt(JSON.stringify({ store, date, total, article_count, stamp_duty, items }));
const reconciles = (receipt: ReturnType<typeof geminiToReceipt>, expected: number) => {
  assert.equal(receipt.total, expected);
  assert.equal(Math.round((receipt.items.reduce((sum, i) => sum + Math.round(i.qty * i.unitPrice * 100) / 100, 0) + (receipt.stamp ?? 0)) * 100), Math.round(expected * 100));
};
const carrefourLong = fixture('Carrefour Market', '2026-12-02', 251.28, 22, null, [
  piece('(1)2707815013208 GOUDA PESTO VERT ACH', 'Gouda pesto vert ACH', 13.2),
  piece('(1)2707814023109 MAASDAM ACHEESE AU K', 'Maasdam A-cheese', 23.1),
  piece('(1)2708345023804 EDAM BOULE KROON AU', 'Edam boule Kroon', 23.8),
  piece('FROMAGERIE', 'Fromagerie', 60.1),
  piece('FLAN CARAMEL DANETTE', 'Flan caramel Danette', 5, 2),
  piece('DESSERT CHOCO DANETT', 'Dessert chocolat Danette', 5, 2),
  piece('CREME DESSERT CARAME', 'Crème dessert caramel', 5, 2),
  piece('YAOURT BRASSE STRACI', 'Yaourt brassé STRACI', 5.9, 2),
  piece('DANETTE TIRAMISU 80G', 'Danette tiramisu 80 g', 5, 2),
  piece('PACK UHT ENTIER JAOU', 'Pack UHT entier JAOU', 55.95),
  piece('CREMERIE', 'Crèmerie', 81.85),
  piece('(1)78 SAC NON TISSE 47 X 2', '(1)78 Sac non tissé 47 X 2', 1),
  piece('SACHERIE', 'Sacherie', 1),
  piece('CHEWING GUM ORIGINAL', 'Chewing-gum original', 3.95),
  piece('TUILES CHEESE PRINGL', 'Tuiles cheese Pringles', 19.9, 2),
  piece('MAIS DOUX AIGU 1/2', 'Maïs doux AIGU 1/2', 15.6),
  piece('LASAGNE CRF 500G', 'Lasagnes CRF 500 g', 35.5),
  kg('(4)2305170 MANGUE LOCALE FILIER', 'Mangue locale', 0.766, 27.95, 21.41),
  kg('(4)2303463 AVOCAT LOCAL FILIERE', 'Avocat local', 0.834, 19.5, 16.26),
  kg('(4)2305170 MANGUE LOCALE FILIER', 'Mangue locale', 0.766, -27.95, -21.41),
  kg('(4)2306014 MANGUE IMPORT', 'Mangue import', 0.780, 21.95, 17.12),
  piece('FRUITS ET LEGUMES', 'Fruits et légumes', 33.38),
  piece('CB AUTO', 'Carte bancaire', 251.28),
]);
reconciles(carrefourLong, 251.28);
assert.equal(carrefourLong.items.length, 16);
assert.equal(carrefourLong.expected, 22);
assert.equal(carrefourLong.stamp, null);
assert.ok(!carrefourLong.items.some(i => /mangue locale/i.test(i.name)));
assert.equal(carrefourLong.items.find(i => /Sac non/i.test(i.name))?.name, 'Sac non tissé 47 X 2');
assert.equal(carrefourLong.items[0].rawName, 'GOUDA PESTO VERT ACH');
const elHerri = fixture('EL HERRI', '2026-12-02', 526.82, 22, null, [
  piece('بن بوركر 220غ BIMBO', 'Pain burger Bimbo 220 g', 13),
  piece('خل سطر كبير', 'Vinaigre, grand format', 3.5),
  piece('زبدة جودة 200غ', 'Beurre Jaouda 200 g', 20),
  piece('سباكيتي كاليبة 250', 'Spaghetti Kaliba 250', 8, 2),
  piece('سكر براد اصفر', 'Sucre Brad jaune', 6.5),
  piece('طن جوني ف زيت', 'Thon Jouni à l’huile', 59, 2),
  kg('عجائن غذائية', 'Pâtes alimentaires', 2.01, 10.9, 21.91),
  piece('كلنكس كلاسيك 550', 'Mouchoirs Kleenex Classic 550', 16, 2),
  piece('ميكة بوبيل شيكي نيت 35 لتر /40', 'Sacs poubelle Chiki Net 35 L / 40', 25),
  piece('كريم فريش برو 1LITRE', 'Crème fraîche Pro 1 L', 28),
  piece('CHERGUI FAWAKIH MANGUE', 'Chergui Fawakih mangue', 12),
  piece('فرماج ميكي فود 500غ', 'Fromage Miki Food 500 g', 27),
  piece('مطيشة solis', 'Tomate Solis', 20, 2),
  piece('MUESLI GRANOLA CHOCOLAT', 'Muesli granola chocolat', 30),
  piece('لاصوص فرماج 1 لتر GOLDIUM', 'Sauce fromage Goldium 1 L', 40),
  kg('روز بسمتي عبار', 'Riz basmati', 1.02, 33, 33.66),
  piece('طورطيلا ميني deli sun 10 كومبلي', 'Mini tortillas Deli Sun complètes 10', 19),
  kg('ابلي عبار', 'Ebly', 0.55, 25, 13.75),
  piece('بابي كويزين سبيسيك 1', 'Papier cuisine', 20),
  piece('ميو اواني 1,25 ليكيد', 'Liquide vaisselle Mio 1,25', 14),
  piece('لينيا 200غ', 'Linia 200 g', 6.5),
  piece('لينجيت التنظيف predo 55', 'Lingettes nettoyage Predo 55', 90, 2),
]);
reconciles(elHerri, 526.82);
assert.equal(elHerri.store, 'El Herri');
assert.equal(elHerri.items[6].qty, 2.01);
assert.equal(elHerri.items[15].unitPrice, 33);
const bim = fixture('BIM', '2026-11-12', 33.98, 3, 0.08, [
  piece('PILES ALC4P LR06 POW %20', 'Piles alcalines LR06 4 pièces Power', 12.5),
  piece('PILES LR03 4PC POWER %20', 'Piles LR03 4 pièces Power', 12.5),
  piece('GAUF CACO CENTRO142G %20', 'Gaufrettes cacao Centro 142 g', 8.9),
  piece('DROITS DE TIMBRE', 'Droit de timbre', 0.08),
  piece('DONT TVA', null, 5.65),
  piece('ESPECES', null, 40),
  piece('RENDU', null, -6.02),
]);
reconciles(bim, 33.98);
assert.equal(bim.items.length, 3);
assert.equal(bim.stamp, 0.08);
assert.equal(bim.items[1].qty, 1);
const marjane = fixture('Marjane', '2017-07-23', 87.37, 6, 0.22, [
  piece('(5)6111056009436 CADUM, SHAMP GH', 'Shampooing Cadum GH', 22.95),
  piece('(5)5410076932535 H&S SH. 200ML ANTI-D', 'Shampooing H&S antipelliculaire 200 ml', 21.75),
  piece('COLOR NATURALS 5 CHA', 'Color Naturals 5 CHA', 34.5),
  piece('BEAUTE-SANTE', null, 79.2),
  piece('GAUFRETTE BALC', 'Gaufrette BALC', 2.95),
  piece('BISC FLUTE CHOC 22.5', 'Biscuit flûte chocolat 22.5', 5, 2),
  piece('BISCUITERIE', null, 7.95),
  piece('DONT DROITS DE TIMBRE', null, 0.22),
  piece('DROITS DE TIMBRE', null, 0.22),
]);
reconciles(marjane, 87.37);
assert.equal(marjane.items.length, 5);
assert.equal(marjane.stamp, 0.22);
const soufiReal = fixture('Soufi', '2026-11-12', 143.2, 9, null, [
  piece('كريم كاسطرو 1لتر', 'Crème Kastro 1 L', 28),
  piece('مايفين 180غ', 'Maifin 180 g', 7),
  piece('شعرية صنية 250 غ', 'Vermicelles chinois 250 g', 18, 2),
  kg('فطر اسود عبار', 'Champignons noirs', 0.04, 240, 10.8),
  kg('كاكاو عبار', 'Cacao en vrac', 0.06, 90, 5.4),
  piece('كريم فريش هولالا 200 مل', 'Crème fraîche Hulala 200 ml', 10),
  piece('مسكربون 250 غ', 'Mascarpone 250 g', 24),
  piece('بودوار 400 غ jal', 'Biscuits boudoirs JAL 400 g', 33),
  piece('Article', 'Article', 7),
]);
reconciles(soufiReal, 143.2);
assert.equal(soufiReal.items.length, 9);
assert.equal(soufiReal.items[3].qty, 0.045);
assert.equal(soufiReal.items[8].unnamed, true);
const carrefourShort = fixture('Carrefour Market', '2026-11-12', 116.96, 5, 0.29, [
  piece('(4)2000002693406 FILET COLIN ALASKA B', 'Filet de colin Alaska B', 34.9),
  piece('(1)2700997030582 EDAM BOULE FRICO AU', 'Edam boule Frico', 30.58),
  piece('2707827014620 FROMAGE FUME NATURE', 'Fromage fumé nature', 14.62),
  piece('CHEWING GUM ORIGINAL', 'Chewing-gum original', 3.95),
  kg('(4)2303641 CHAMPIGNON DE PARIS', 'Champignon de Paris', 0.628, 51.95, 32.62),
  piece('DONT DOIT DE TIMBRE', null, 0.29),
  piece('DROITS TIMBRE', null, 0.29),
]);
reconciles(carrefourShort, 116.96);
assert.equal(carrefourShort.items.length, 5);
assert.equal(carrefourShort.stamp, 0.29);
const unmatched = fixture('Carrefour Market', '2026-12-02', 10, 1, null, [
  piece('LAIT', 'Lait', 12), piece('REMISE', 'Remise', -2),
]);
assert.equal(unmatched.discount, 2);
assert.equal(unmatched.reviewWarnings, undefined);
assert.equal(unmatched.items[0].unitPrice, 12);
const ambiguousDiscount = fixture('BIM', '2026-12-02', 9, 1, null, [piece('LAIT', 'Lait', 12), piece('REMISE', 'Remise', -2)]);
assert.equal(ambiguousDiscount.discount, undefined);
assert.match(ambiguousDiscount.reviewWarnings?.[0] ?? '', /Remise à vérifier/);
const avantage = fixture('BIM', '2026-12-02', 15, 1, null, [piece('LAIT', 'Lait', 20), piece('TOTAL AVANTAGE', 'Total avantage', -5)]);
assert.equal(avantage.discount, 5);
assert.equal(avantage.items.length, 1);
const repeatedDiscount = fixture('BIM', '2026-12-02', 15, 1, null, [piece('LAIT', 'Lait', 20), piece('PROMOTION', 'Promotion', -5), piece('TOTAL AVANTAGE', 'Total avantage', -5)]);
assert.equal(repeatedDiscount.discount, undefined);
assert.match(repeatedDiscount.reviewWarnings?.[0] ?? '', /Remise à vérifier/);
// Regression: a positive Arabic item must not disappear if Gemini mis-signs q or p.
const positiveArabic = fixture('Soufi', '2026-11-12', 28.8, 3, null, [
  { n: 'شعرية صنية 250 غ', f: 'Vermicelles chinois 250 g', q: -2, k: false, p: null, t: 18 },
  { n: 'فطر اسود عبار', f: null, q: 0.045, k: true, p: -240, t: 10.8 },
]);
assert.equal(positiveArabic.items.length, 2);
assert.equal(positiveArabic.items[0].name, 'Vermicelles chinois 250 g');
assert.equal(positiveArabic.items[1].name, 'فطر اسود عبار');
assert.equal(positiveArabic.reviewWarnings, undefined);
reconciles(positiveArabic, 28.8);
const alternativeName = geminiToReceipt(JSON.stringify({items: [
  { n: '', name: 'كريم فريش', f: 'Crème fraîche', q: 1, k: false, p: null, t: 10 },
]}));
assert.equal(alternativeName.items[0].name, 'Crème fraîche');
assert.equal(alternativeName.items[0].rawName, 'كريم فريش');
// Product codes are separate metadata; names and amounts remain unchanged.
const codeReceipt = geminiToReceipt(JSON.stringify({ store: 'Carrefour Market', total: 3.95, items: [
  { n: '(1)7622202376115 CHEWING GUM ORIGINAL', f: 'Chewing-gum original', c: '7622202376115', q: 1, k: false, p: null, t: 3.95 },
] }));
assert.equal(codeReceipt.items[0].name, 'Chewing-gum original');
assert.equal(codeReceipt.items[0].rawName, 'CHEWING GUM ORIGINAL');
assert.equal(codeReceipt.items[0].productCode, '7622202376115');
assert.equal(codeReceipt.items[0].unitPrice, 3.95);
assert.equal(receiptProductCode(null, '(4)2303641 CHAMPIGNON'), '2303641');
assert.equal(receiptProductCode(null, '500 G Riz'), undefined);
assert.equal(searchableBarcode('4006381333931'), true);
assert.equal(searchableBarcode('2303641'), false);
assert.equal(searchableBarcode('4006381333932'), false);
assert.equal(new URL(productSearchUrl('شعرية صنية 250 غ', 'Soufi')).searchParams.get('q'), 'شعرية صنية 250 غ Soufi Maroc');
assert.ok(new URL(productSearchUrl('Lait', 'Carrefour', '4006381333931')).searchParams.get('q')?.includes('4006381333931'));
assert.ok(!new URL(productSearchUrl('Champignon', 'Carrefour', '2303641')).searchParams.get('q')?.includes('2303641'));

// Network behavior: mocked API responses, no real key or quota required.
async function testGeminiFallback() {
  const originalFetch = globalThis.fetch;
  const seen: string[] = [];
  const good = { store: 'Soufi', total: 18, items: [
    { n: 'شعرية صنية 250 غ', f: 'Vermicelles chinois 250 g', q: 2, k: false, p: null, t: 18 },
  ] };
  const success = (payload: unknown) => new Response(JSON.stringify(reply(JSON.stringify(payload))), { status: 200 });
  try {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      seen.push(body.model);
      return seen.length === 1 ? new Response(JSON.stringify({ error: { message: 'Quota' } }), { status: 429 }) : success(good);
    };
    const fallback = await geminiRead('test', 'image/jpeg', 'test-key');
    assert.deepEqual(seen, GEMINI_MODELS.slice(0, 2));
    assert.equal(fallback.model, GEMINI_MODELS[1]);
    assert.equal(fallback.items[0].name, 'Vermicelles chinois 250 g');
    seen.length = 0;
    globalThis.fetch = async (_url, init) => {
      seen.push(JSON.parse(String(init?.body)).model);
      return seen.length === 1 ? success({ items: [{ n: '', f: null, q: 1, k: false, p: null, t: 18 }] }) : success(good);
    };
    assert.equal((await geminiRead('test', 'image/jpeg', 'test-key-unnamed')).model, GEMINI_MODELS[1]);
    assert.equal(seen.length, 2);
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'Quota' } }), { status: 429 });
    await assert.rejects(geminiRead('test', 'image/jpeg', 'test-key-quota'), /Quota/);
    globalThis.fetch = async () => success({ items: [{ n: '', q: 1, t: 18 }] });
    await assert.rejects(geminiRead('test', 'image/jpeg', 'test-key-no-names'), /noms/);
    seen.length = 0;
    globalThis.fetch = async (_url, init) => {
      seen.push(JSON.parse(String(init?.body)).model);
      return seen.length === 1 ? new Response(JSON.stringify({ error: { message: 'Overloaded' } }), { status: 503 }) : success(good);
    };
    assert.equal((await geminiRead('test', 'image/jpeg', 'test-key-overloaded', 'unapproved-paid-model')).model, GEMINI_MODELS[1]);
    assert.deepEqual(seen, GEMINI_MODELS.slice(0, 2));
    // Overload with an unexpected 400 must skip format retries, then try the next model.
    seen.length = 0;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)); seen.push(body.model);
      return seen.length === 1 ? new Response(JSON.stringify({ error: { message: 'currently experiencing high demand' } }), { status: 400 }) : success(good);
    };
    const preferred = GEMINI_MODELS[1];
    assert.equal((await geminiRead('test', 'image/jpeg', 'test-key-demand', preferred)).model, GEMINI_MODELS[0]);
    assert.deepEqual(seen, [preferred, GEMINI_MODELS[0]]);
    seen.length = 0;
    globalThis.fetch = async (_url, init) => { seen.push(JSON.parse(String(init?.body)).model); return success(good); };
    await geminiRead('test', 'image/jpeg', 'test-key-demand', preferred);
    assert.equal(seen[0], GEMINI_MODELS[0], 'cooldown deprioritizes a previously busy model');
    // Error embedded in a successful HTTP response must also trigger model failover.
    seen.length = 0;
    globalThis.fetch = async (_url, init) => {
      seen.push(JSON.parse(String(init?.body)).model);
      return seen.length === 1 ? new Response(JSON.stringify({ error: { code: 503, message: 'High demand' } }), { status: 200 }) : success(good);
    };
    assert.equal((await geminiRead('test', 'image/jpeg', 'test-key-body-error')).model, GEMINI_MODELS[1]);
    assert.deepEqual(seen, GEMINI_MODELS.slice(0, 2));
    seen.length = 0;
    globalThis.fetch = async (_url, init) => {
      seen.push(JSON.parse(String(init?.body)).model);
      return new Response(JSON.stringify({ error: { message: 'high demand' } }), { status: 503 });
    };
    await assert.rejects(geminiRead('test', 'image/jpeg', 'test-key-all-busy'), /temporairement indisponible/);
    assert.deepEqual(seen, GEMINI_MODELS);
    seen.length = 0;
    globalThis.fetch = async (_url, init) => {
      seen.push(JSON.parse(String(init?.body)).model);
      return new Response(JSON.stringify({ error: { message: 'API key invalid' } }), { status: 401 });
    };
    await assert.rejects(geminiRead('test', 'image/jpeg', 'test-key-invalid'), /API key invalid/);
    assert.equal(seen.length, 1);
    const realNow = Date.now;
    let now = realNow();
    try {
      Date.now = () => now;
      seen.length = 0;
      globalThis.fetch = async (_url, init) => {
        seen.push(JSON.parse(String(init?.body)).model);
        if (seen.length < 3) {
          now += 22000;
          const error = new Error('Timeout'); error.name = 'AbortError'; throw error;
        }
        return success(good);
      };
      assert.equal((await geminiRead('test', 'image/jpeg', 'test-key-slow')).model, GEMINI_MODELS[2]);
      assert.deepEqual(seen, GEMINI_MODELS);
    } finally { Date.now = realNow; }
    let redirectCalls = 0;
    globalThis.fetch = async (_url, init) => {
      redirectCalls++;
      assert.equal(init?.redirect, 'manual');
      return new Response(null, { status: 302, headers: { Location: 'https://example.invalid/' } });
    };
    await assert.rejects(callGemini({}, 'test-only', 1000), TypeError);
    assert.equal(redirectCalls, 1, 'Gemini never follows redirects');
  } finally { globalThis.fetch = originalFetch; }
}
testGeminiFallback().then(() => console.log('gemini: ok')).catch(e => { console.error(e); process.exitCode = 1; });

