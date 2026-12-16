// Usage: npx tsx tests/receipt.test.ts
import assert from 'node:assert/strict';
import { parseReceipt, stripReceiptItemCode, toRows, type OcrLine } from '../src/receipt';

// Name and price arrive as separate OCR lines on the same row, like a real receipt.
const L = (text: string, top: number, left = 10): OcrLine => ({ text, top, left, height: 20 });
const lines: OcrLine[] = [
  L('MARJANE HAY RIAD', 10), L('Rabat - Tel 0537 00 00 00', 35),
  L('Date: 09/11/2026 18:42', 60),
  L('LAIT CENTRALE 1L', 100), L('45,00', 101, 300), L('6 x 7,50', 125),
  L('HUILE LESIEUR 5L', 150), L('98.00', 152, 300),
  L('TOMATES', 175), L('0,750 kg x 8,00', 176, 150), L('6,00', 177, 300),
  L('6111245590018 SUCRE 2KG', 200), L('21,00 DH', 200, 300),
  L('REMISE TOTALE', 225), L('-2,00', 226, 300),
  L('SOUS TOTAL', 250), L('168,00', 250, 300),
  L('TOTAL', 275), L('168,00', 276, 300),
  L('ESPECES', 300), L('200,00', 300, 300),
  L('RENDU', 325), L('32,00', 325, 300),
];
const rows = toRows(lines);
assert.equal(rows[3], 'LAIT CENTRALE 1L  45,00');
const r = parseReceipt(rows);
assert.equal(r.store, 'Marjane');
assert.equal(r.date, '2026-11-09');
assert.equal(r.total, 168);
assert.deepEqual(r.items.map((i) => i.name), ['Lait Centrale 1L', 'Huile Lesieur 5L', 'Tomates', 'Sucre 2KG']);
assert.deepEqual([r.items[0].qty, r.items[0].unitPrice], [6, 7.5], 'detail line under the product');
const byName = Object.fromEntries(r.items.map((i) => [i.name.toLowerCase(), i]));
assert.equal(byName['huile lesieur 5l'].unitPrice, 98);
assert.deepEqual([byName['tomates'].qty, byName['tomates'].unitPrice, byName['tomates'].unit], [0.75, 8, 'kg']);
assert.equal(byName['sucre 2kg'].unitPrice, 21, 'barcode is stripped from the name');
assert.ok(!r.items.some((i) => /total|espece|rendu|remise/i.test(i.name)), 'totals and payment lines are skipped');

// quantity written on the line itself
const r2 = parseReceipt(['BIM', '12-11-26', 'Yaourt nature 4 x 2,50 10,00', 'Pain 1,20', 'TOTAL A PAYER 11,20']);
assert.equal(r2.store, 'BIM');
assert.equal(r2.date, '2026-11-12');
assert.deepEqual(r2.items, [{ name: 'Yaourt nature', qty: 4, unitPrice: 2.5, unit: 'pièce' }, { name: 'Pain', qty: 1, unitPrice: 1.2, unit: 'pièce' }]);
assert.equal(r2.total, 11.2);

// "6 x 7,50" printed on the line after the product
const r3 = parseReceipt(['Lait Centrale 45,00', '6 x 7,50']);
assert.deepEqual(r3.items, [{ name: 'Lait Centrale', qty: 6, unitPrice: 7.5, unit: 'pièce' }]);
const r4 = parseReceipt(['2 x 3,00', 'Eau Sidi Ali 6,00']);
assert.deepEqual(r4.items, [{ name: 'Eau Sidi Ali', qty: 2, unitPrice: 3, unit: 'pièce' }], 'detail line before the product');

// nothing readable
assert.deepEqual(parseReceipt(['merci de votre visite']).items, []);
console.log('All receipt checks passed.', r.items.length, 'items:', r.items.map((i) => `${i.name} ${i.qty}×${i.unitPrice}`).join(' | '));

// ---- Real Carrefour Market receipt (12/11/2026): group subtotals in bold, article codes, weighed line ----
{
  const R = (text: string, top: number, left = 10): OcrLine => ({ text, top, left, height: 18 });
  const lines: OcrLine[] = [
    R('Carrefour', 380, 350), R('market', 430, 460), R('LabelVie', 495, 600),
    R('Carrefour Market', 570, 435), R('EL HOUDA', 603, 480), R('ICE 000078523000008', 637, 420),
    R('P.N : 25900525', 668, 445), R('Tel 05 28 32 25 69', 698, 425),
    R('12/11/2026 - 19:51:56', 800, 315), R('8 2 66238', 798, 630),
    R('OPERATION : VENTE', 868, 435),
    R('(4)2000002693406', 905, 225), R('FILET COLIN ALASKA B', 903, 435), R('34.90', 900, 750),
    R('SURGELE', 938, 225), R('34.90', 938, 470),
    R('(1)2700997030582', 972, 225), R('EDAM BOULE FRICO AU', 971, 437), R('30.58', 967, 752),
    R('(1)2707827014620', 1006, 225), R('FROMAGE FUME NATURE', 1004, 437), R('14.62', 999, 752),
    R('FROMAGERIE', 1041, 225), R('45.20', 1041, 472),
    R('(1)7622202376115', 1072, 225), R('CHEWING GUM ORIGINAL', 1070, 438), R('3.95', 1065, 767),
    R('BISCUITERIE', 1109, 222), R('3.95', 1109, 472),
    R('(4)2303641', 1140, 225), R('CHAMPIGNON DE PARIS', 1138, 440), R('32.62', 1131, 757),
    R('0.628 kg x 51.95 MAD/kg', 1174, 320),
    R('FRUITS ET LEGUMES', 1208, 222), R('32.62', 1208, 472),
    R('PAIEMENT', 1268, 490),
    R('TOTAL :', 1308, 218), R('116.96', 1291, 760),
    R('DONT DOIT DE TIMBRE : 0.29', 1343, 218),
    R('200.00', 1393, 762), R('ESPECES', 1416, 216), R('0.29', 1431, 787),
    R('DROITS TIMBRE', 1451, 216), R('83.04', 1468, 778), R('Rendu (ESPECES)', 1488, 218),
    R('NOMBRE ARTICLES : 5', 1562, 215), R('Club Carrefour', 1592, 460),
    R('Ancien Solde : 307 Points', 1670, 400),
    R('VENTILATION PAR TAUX TVA', 1880, 210),
    R('CODE', 1922, 208), R('TOT.HT', 1919, 316), R('TAUX', 1917, 449), R('T.V.A', 1914, 568), R('T.T.C', 1911, 697),
    R('4', 1965, 210), R('67.5200', 1962, 304), R('0.00%', 1959, 437), R('0.0000', 1955, 557), R('67.52', 1952, 700),
    R('1', 2007, 210), R('40.9583', 2005, 304), R('20.00%', 2001, 434), R('8.1917', 1997, 560), R('49.15', 1994, 700),
    R('TOTAL', 2050, 208), R('8.1917', 2042, 560), R('116.67', 2038, 693),
    R('50 DH OFFERTS SUR VOS COURSES EN LIGNE !', 2285, 310), R('Code Promo : WELCOME', 2398, 425),
  ];
  const res = parseReceipt(toRows(lines));
  assert.equal(res.store, 'Carrefour Market');
  assert.equal(res.date, '2026-11-12');
  assert.equal(res.total, 116.96);
  assert.deepEqual(
    res.items.map((i) => [i.name, i.qty, i.unitPrice, i.unit]),
    [
      ['Filet Colin Alaska B', 1, 34.9, 'pièce'],
      ['Edam Boule Frico Au', 1, 30.58, 'pièce'],
      ['Fromage Fume Nature', 1, 14.62, 'pièce'],
      ['Chewing Gum Original', 1, 3.95, 'pièce'],
      ['Champignon De Paris', 0.628, 51.95, 'kg'],
    ],
  );
  const paid = res.items.reduce((a, i) => a + i.qty * i.unitPrice, 0) + (res.stamp ?? 0);
  assert.ok(Math.abs(paid - 116.96) < 0.02, 'items + stamp duty = what was paid');
  console.log('Carrefour receipt read:', res.items.length, 'items, total', res.total);
}

// ---- Same Carrefour receipt with typical camera misreads ----
{
  const rows = [
    'Carrefour Market', 'EL HOUDA', '12/11/2026 - 19:51:56',
    '(4)2000002693406  FILET COLIN ALASKA B  34.90',
    'SURGELE  34.90',
    '(1)27009970305B2  EDAM BOULE FRICO AU  30.58', // 8 read as B
    '1)2707827014620  FROMAGE FUME NATURE  14,62', // lost "(" and comma price
    'FROMAGERIE  45.20',
    '(l)7622202376115  CHEWING GUM ORIGINAL  3.95', // 1 read as l
    'BISCUITERIE  3.95',
    '(4)2303641 CHAMPIGNON DE PARIS  32.62',
    '0.628 kg x 51.95 MAD/kg',
    'FRUITS ET LEGUMES  32.62',
    '116.96', 'TOTAL :', 'NOMBRE ARTICLES : 5',
  ];
  const res = parseReceipt(rows);
  assert.deepEqual(res.items.map((i) => i.name), ['Filet Colin Alaska B', 'Edam Boule Frico Au', 'Fromage Fume Nature', 'Chewing Gum Original', 'Champignon De Paris']);
  assert.equal(res.expected, 5);
}

// ---- A product whose code was not read at all must still be kept, and a group line must not become a product ----
{
  const rows = [
    'Carrefour Market',
    '(4)2000002693406  FILET COLIN ALASKA B  34.90',
    'SURGELE  34.90',
    'EDAM BOULE FRICO AU  30.58', // code missing entirely
    '(1)2707827014620  FROMAGE FUME NATURE  14.62',
    'FROMAGERIE  45.20',
    'NOMBRE ARTICLES : 3',
  ];
  const res = parseReceipt(rows);
  assert.deepEqual(res.items.map((i) => i.name), ['Filet Colin Alaska B', 'Edam Boule Frico Au', 'Fromage Fume Nature']);
}

// ---- Group line read without its amount matching (an item before it was missed) is still not a product ----
{
  const res = parseReceipt(['(1)2707827014620  FROMAGE FUME NATURE  14.62', 'FROMAGERIE  45.20', '(1)7622202376115  CHEWING GUM  3.95']);
  assert.deepEqual(res.items.map((i) => i.name), ['Fromage Fume Nature', 'Chewing Gum']);
}
console.log('Misread checks passed.');

// ---- Real BIM receipt (12.11.2026): VAT code "%20" or "Z20" and a star before each price ----
{
  const rows = [
    'BIM MAROC', 'MAHASIN AMCERNATE', 'IMM SIS A LOTISSEMENT AMSERNAT LOT N° 59', 'AGADIR',
    '12.11.2026 13:42  N° Ticket : 47', '2087001121160537004',
    'PILES ALC4P LR06 POW  %20  *12.50',
    'PILES LR03 4PC POWER  Z20  *12.50',
    'GAUF CACO CENTRO142G  %20  *8.90',
    'TOTAL  *33.90 DH',
    'DROITS DE TIMBRE  *0.08 DH',
    'TOTAL TTC  *33.98 DH',
    'DONT TVA  *5.65 DH',
    'Especes  *40.00', 'RENDU  *-6.02',
    'TVA  TauxTVA  TVA Montant  TVA incluse',
    '%0.  0.00  *0.00  *0.00',
    '%20  28.25  *5.65  *33.90',
    'NOMBRE ARTICLES : 3',
    'TP:32020417  Id.Fiscal:1108770', 'R.C. No:8633 - Mohammedia  CNSS:7794987', 'ICE :001527053000001',
    'S.CAPITAL:264.824.000,00 DH', 'MERCI DE VOTRE VISITE ET A BIENTOT...',
  ];
  const res = parseReceipt(rows);
  assert.equal(res.store, 'BIM');
  assert.equal(res.date, '2026-11-12');
  assert.equal(res.total, 33.98, 'TOTAL TTC is what was paid');
  assert.equal(res.expected, 3);
  assert.deepEqual(res.items.map((i) => [i.name, i.qty, i.unitPrice]), [
    ['Piles ALC4P LR06 Pow', 1, 12.5],
    ['Piles LR03 4PC Power', 1, 12.5],
    ['Gauf Caco CENTRO142G', 1, 8.9],
  ]);
  const sum = res.items.reduce((a, i) => a + i.qty * i.unitPrice, 0) + (res.stamp ?? 0);
  assert.equal(Math.round(sum * 100) / 100, 33.98, 'items + stamp duty = what was paid');
}

// ---- Arabic receipt (Soufi, 12-11-2026): the camera reads the numbers but not the Arabic names ----
{
  const rows = [
    'P-1/1', 'soufi', 'ALIMENTATION', 'N° : 24057681', 'Le : 12-11-2026 [19:21]', 'M : Client Divers',
    '28.00  28.00  1',
    '7.00  7.00  180  1', // "180g" of the Arabic name survives as a number
    '18.00  9.00  250  2',
    '10.80  240.00  0.04', // weighed: really 0.045 kg, printed cut to 0.04
    '5.40  90.00  0.06',
    '10.00  10.00  200  1',
    '24.00  24.00  250  1',
    '33.00  33.00  jal  400  1',
    '7.00  7.00  Article  1',
    'Total :  143.20  ( Dhs )',
    'Cache :  143.20', 'Rendu :  0.00',
    'Editeur : abd  Article : 9 - Articles',
  ];
  const res = parseReceipt(rows);
  assert.equal(res.store, 'Soufi');
  assert.equal(res.date, '2026-11-12');
  assert.equal(res.total, 143.2);
  assert.equal(res.expected, 9);
  assert.equal(res.items.length, 9);
  assert.ok(res.items.every((i) => i.unnamed), 'Arabic names cannot be read: every line asks for a name');
  assert.deepEqual(res.items.map((i) => [i.qty, i.unitPrice, i.unit]), [
    [1, 28, 'pièce'], [1, 7, 'pièce'], [2, 9, 'pièce'], [0.045, 240, 'kg'], [0.06, 90, 'kg'],
    [1, 10, 'pièce'], [1, 24, 'pièce'], [1, 33, 'pièce'], [1, 7, 'pièce'],
  ]);
  const sum = res.items.reduce((a, i) => a + i.qty * i.unitPrice, 0) + (res.stamp ?? 0);
  assert.equal(Math.round(sum * 100) / 100, 143.2);
}
// Stamp duty misread as "Tihbre" is still the stamp duty, not a product.
{
  const res = parseReceipt(['Carrefour Market', '(1)7622202376115  CHEWING GUM  3.95', 'DONT DOIT DE TIHBRE : 0.29']);
  assert.deepEqual(res.items.map((i) => i.name), ['Chewing Gum']);
}
console.log('BIM and Arabic checks passed.');

// ---- Real Marjane receipt (23/07/2017) ----
{
  const rows = [
    'Marjane', 'MARJANE HOLDING', 'MARJANE MASSIRA', 'ICE : 001531173000020',
    '23/07/2017 16:07:46 8 17 7766',
    '(5)6111056009436 CADUM, SHAMP GH  22.95',
    '(5)5410076932535 H&S SH. 200ML ANTI-D  21.75',
    '(5)3610340015489 COLOR NATURALS 5 CHA  34.50',
    'BEAUTE-SANTE  79.20',
    '(5)8001585008148 GAUFRETTE BALC  2.95',
    '(5)6221134000108 BISC FLUTE CHOC 22.5',
    '2 x 2.50  5.00',
    'BISCUITERIE  7.95',
    'T O T A L  87.37',
    'DONT DROITS DE TIMBRE : 0.22',
    'ESPECES  100.00', 'DROITS DE TIMBRE  0.22', 'RENDU  12.63',
    "NOMBRE D'ARTICLES  6", 'TVA POUR INFORMATION  -',
    'N.  Tx  HT  TAXE  TTC', '5  20.00  72.61  14.54  87.15', 'total  72.61  14.54  87.15',
    '9072317077663', 'Visitez notre site www.marjane.ma',
  ];
  const res = parseReceipt(rows);
  assert.equal(res.store, 'Marjane');
  assert.equal(res.date, '2017-07-23');
  assert.equal(res.total, 87.37);
  assert.equal(res.expected, 6);
  assert.deepEqual(res.items.map((i) => [i.name, i.qty, i.unitPrice]), [
    ['Cadum, Shamp Gh', 1, 22.95],
    ['H&s Sh. 200ML Anti-d', 1, 21.75],
    ['Color Naturals 5 Cha', 1, 34.5],
    ['Gaufrette Balc', 1, 2.95],
    ['Bisc Flute Choc 22.5', 2, 2.5],
  ]);
  const paid = res.items.reduce((a, i) => a + i.qty * i.unitPrice, 0) + (res.stamp ?? 0);
  assert.equal(Math.round(paid * 100) / 100, 87.37);
}

// ---- BIM as the phone may read it: the stamp amount on its own line, star read as "x" ----
{
  const variants = [
    ['BIM MAROC', 'GAUF CACO CENTRO142G  %20  *8.90', 'TOTAL  *8.90 DH', 'DROITS DE TIMBRE', '*0.08 DH', 'TOTAL TTC  *8.98 DH'],
    ['BIM MAROC', 'GAUF CACO CENTRO142G  %20  *8.90', 'TOTAL  *8.90 DH', '*0.08 DH', 'DROITS DE TIMBRE', 'TOTAL TTC  *8.98 DH'],
    ['BIM MAROC', 'GAUF CACO CENTRO142G  %20  *8.90', 'TOTAL  *8.90 DH', 'DROITS DE TIMBRE  x0.08 DH', 'TOTAL TTC  *8.98 DH'],
    ['BIM MAROC', 'GAUF CACO CENTRO142G  %20  *8.90', 'TOTAL  *8.90 DH', 'DROITS DE TIMBRE  +0.08 DH', 'TOTAL TTC  +8.98 DH'],
  ];
  for (const v of variants) {
    const res = parseReceipt(v);
    assert.deepEqual(res.items.map((i) => [i.name, i.unitPrice]), [['Gauf Caco CENTRO142G', 8.9]], v.join(' | '));
    assert.equal(res.stamp, 0.08, 'stamp kept apart: ' + v.join(' | '));
    assert.equal(res.total, 8.98, v.join(' | '));
  }
}
console.log('Marjane and stamp-duty checks passed.');

let marjaneLines: OcrLine[] = [];
// ---- Marjane photo with real geometry (photo slightly tilted: prices sit ~25 px above their names) ----
{
  const L = (text: string, top: number, left: number, width: number, height = 34): OcrLine => ({ text, top, left, width, height });
  const lines: OcrLine[] = [
    L('Marjane', 450, 215, 235, 45), L('MARJANE HOLDING', 615, 300, 510, 42), L('MARJANE MASSIRA', 660, 300, 510, 42),
    L('ICE : 001531173000020', 710, 360, 390),
    L('23/07/2017 16:07:46 8 17 7766', 800, 310, 490),
    L('22.95', 832, 968, 88), L('(5)6111056009436 CADUM, SHAMP GH', 858, 120, 530),
    L('21.75', 877, 968, 88), L('(5)5410076932535 H&S SH. 200ML ANTI-D', 900, 120, 618),
    L('34.50', 922, 968, 88), L('(5)3610340015489 COLOR NATURALS 5 CHA', 945, 120, 618),
    L('79.20', 970, 820, 172, 44), L('BEAUTE-SANTE', 995, 77, 390, 44),
    L('2.95', 1012, 985, 70), L('(5)8001585008148 GAUFRETTE BALC', 1032, 120, 530),
    L('(5)6221134000108 BISC FLUTE CHOC 22.5', 1078, 77, 615),
    L('5.00', 1105, 985, 72), L('2 x 2.50', 1128, 280, 135),
    L('7.95', 1155, 852, 140, 44), L('BISCUITERIE', 1172, 77, 360, 44),
    L('87.37', 1248, 818, 172, 44), L('T', 1265, 80, 30, 44), L('O', 1265, 150, 36, 44), L('T', 1265, 222, 30, 44), L('A', 1265, 290, 36, 44), L('L', 1265, 352, 30, 44),
    L('DONT DROITS DE TIMBRE : 0.22', 1305, 75, 465),
    L('100.00', 1388, 950, 108), L('ESPECES', 1400, 115, 120),
    L('0.22', 1433, 990, 68), L('DROITS DE TIMBRE', 1443, 100, 260),
    L('12.63', 1480, 970, 88), L('RENDU', 1488, 118, 82),
    L('6', 1528, 1040, 18), L("NOMBRE D'ARTICLES", 1530, 100, 275),
    L('TVA POUR INFORMATION', 1572, 77, 320),
    L('N.', 1620, 150, 30), L('Tx', 1620, 290, 30), L('HT', 1620, 520, 40), L('TAXE', 1620, 680, 80), L('TTC', 1620, 880, 70),
    L('5', 1662, 150, 15), L('20.00', 1662, 245, 82), L('72.61', 1660, 497, 85), L('14.54', 1660, 670, 85), L('87.15', 1658, 882, 88),
    L('total', 1705, 148, 75), L('72.61', 1705, 497, 85), L('14.54', 1705, 670, 85), L('87.15', 1703, 882, 88),
    L('9072317077663', 1820, 440, 220),
    L('PENSEZ A RECHARGER VOTRE CARTE INWI A CETTE CAISSE', 1960, 130, 860),
  ];
  marjaneLines = lines;
  const res = parseReceipt(toRows(lines));
  assert.equal(res.store, 'Marjane');
  assert.equal(res.total, 87.37);
  assert.deepEqual(res.items.map((i) => [i.name, i.qty, i.unitPrice]), [
    ['Cadum, Shamp Gh', 1, 22.95],
    ['H&s Sh. 200ML Anti-d', 1, 21.75],
    ['Color Naturals 5 Cha', 1, 34.5],
    ['Gaufrette Balc', 1, 2.95],
    ['Bisc Flute Choc 22.5', 2, 2.5],
  ], toRows(lines).join('\n'));
  console.log('Tilted Marjane photo read correctly.');
}

// ---- The same photo held at other angles must read the same ----
{
  const rotate = (ls: OcrLine[], deg: number): OcrLine[] => {
    const r = (deg * Math.PI) / 180;
    return ls.map((l) => {
      const cx = l.left + (l.width ?? 0) / 2, cy = l.top + l.height / 2;
      const nx = cx * Math.cos(r) - cy * Math.sin(r), ny = cx * Math.sin(r) + cy * Math.cos(r);
      return { ...l, left: nx - (l.width ?? 0) / 2, top: ny - l.height / 2 + 400 };
    });
  };
  for (const deg of [-5, -3, -1.5, 0, 1.5, 3, 5]) {
    const res = parseReceipt(toRows(rotate(marjaneLines, deg)));
    assert.equal(res.total, 87.37, `Marjane at ${deg}°`);
    assert.deepEqual(res.items.map((i) => i.unitPrice), [22.95, 21.75, 34.5, 2.95, 2.5], `Marjane at ${deg}°: ` + res.items.map((i) => i.name).join(', '));
  }
  console.log('Tilt from -5° to +5° reads correctly.');
}

// Shared code cleanup: preserve actual product sizes and model numbers.
assert.equal(stripReceiptItemCode('(1)78 SAC NON TISSE 47 X 2'), 'SAC NON TISSE 47 X 2');
assert.equal(stripReceiptItemCode('(4)2303641 CHAMPIGNON DE PARIS'), 'CHAMPIGNON DE PARIS');
assert.equal(stripReceiptItemCode('2707827014620 FROMAGE FUME NATURE'), 'FROMAGE FUME NATURE');
assert.equal(stripReceiptItemCode('7UP 330ML'), '7UP 330ML');
assert.equal(stripReceiptItemCode('500 G Riz'), '500 G Riz');
