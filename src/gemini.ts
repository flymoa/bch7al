// Gemini (Google AI Studio, free key, no bank card). Gemini looks at the photo itself and
// answers with the list of articles, so Arabic names, tilted photos and grouped receipts
// are read directly. The conversion code is separate from the network call so it can be
// tested in Node.
import { inferStamp, knownStore, isReceiptDepartment, stripReceiptItemCode, UNNAMED, type ReceiptItem, type ReceiptResult } from './receipt';

/** Tried in this order; the first one the key may use is remembered. */
export const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
const URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

const PROMPT = `Lis ce ticket marocain (arabe, français ou mixte). Renvoie uniquement le JSON :
{"store":string|null,"date":"AAAA-MM-JJ"|null,"total":number|null,"article_count":number|null,"stamp_duty":number|null,"items":[{"n":string,"f":string|null,"q":number,"k":boolean,"p":number|null,"t":number}]}

PRIORITÉ : lis tous les noms d'articles, même en arabe, avant de les traduire.
- n : recopie le nom réellement visible, y compris les mots arabes et les fragments lisibles. Ne laisse n vide que si aucun nom n'est lisible. Une marque inconnue ou une traduction incertaine n'est PAS un nom illisible. f : traduis les mots compris en français, translittère les marques inconnues en alphabet latin, conserve les variantes et formats imprimés. Si la traduction est incertaine, conserve n ; ne devine rien.
- q = quantité achetée, k = vendu au poids, p = prix/kg si k, sinon null ; t = montant total imprimé de la ligne. Ne confonds pas la contenance du produit avec q.
- Soufi / El Herri (arabe) : les colonnes, de gauche à droite, sont montant (المجموع), prix unitaire (الثمن), nom (المادة), quantité (العدد). Exemple : 18.00 | 9.00 | شعرية صنية 250 غ | 2 → n "شعرية صنية 250 غ", f "Vermicelles chinois 250 g", q 2, k false, p null, t 18. Rassemble les libellés sur plusieurs lignes.
- Carrefour / Marjane : retire le code article et son préfixe TVA avant le nom, ex. (4)2303641 CHAMPIGNON DE PARIS → CHAMPIGNON DE PARIS. Garde les chiffres utiles du nom. Le montant est à droite ; la ligne suivante peut préciser 2 x 2,50 ou 0.628 kg x 51.95 MAD/kg. BIM : ignore %20 et l'astérisque du prix.
- Chaque ligne achetée avec montant positif doit rester un article. Recopie t avec son signe réel ; t négatif SEULEMENT si un signe moins est effectivement imprimé sur le montant de cette ligne. N'invente aucune annulation ni remise. L'application rapproche les annulations exactes elle-même.
- Ignore sous-totaux de rayon, TOTAL, TVA, paiement, monnaie rendue et fidélité. total = montant final à payer (TOTAL TTC ou المجموع final), timbre compris s'il figure déjà dans le total. stamp_duty = droit de timbre explicitement imprimé, une seule fois, sinon null. Ne prends ni les espèces données ni le rendu pour le total. Ne déduis pas le timbre d'un écart.
- article_count = nombre imprimé (sinon null). Ne change pas les noms ni les montants pour le faire correspondre. Si un poids tronqué et le prix/kg sont lisibles, déduis le poids du montant. Garde les autres valeurs telles que lues.
- Vérifie que tous les articles lisibles ont leur nom d'origine dans n et que f est renseigné si possible. Aucune ligne de produit ne doit être omise parce que sa traduction est incertaine.`;

const SCHEMA = {
  type: 'object',
  properties: {
    store: { type: ['string', 'null'] },
    date: { type: ['string', 'null'] },
    total: { type: ['number', 'null'] },
    article_count: { type: ['number', 'null'] },
    stamp_duty: { type: ['number', 'null'] },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'string' },
          f: { type: ['string', 'null'] },
          q: { type: 'number' },
          k: { type: 'boolean' },
          p: { type: ['number', 'null'] },
          t: { type: 'number' },
        },
        required: ['n', 'f', 'q', 'k', 'p', 't'],
      },
    },
  },
  required: ['store', 'date', 'total', 'article_count', 'stamp_duty', 'items'],
};

const n = (v: unknown): number | null => {
  const x = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v.replace(/\s/g, '').replace(',', '.')) : NaN;
  return Number.isFinite(x) ? x : null;
};
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
const STAMP = /t[il1|][mnh]{1,2}bre|تنبر|تمبر|طابع/i;
const NON_PRODUCT = /^(?:(?:sous[- ]?)?total\b|t\.?v\.?a\b|dont\s+tva\b|rendu\b|esp[eè]ces?\b|cb\s+auto\b|paiement\b|cache\b|cash\b|carte\s+bancaire\b|nombre\s+(?:d['’]?\s*)?articles?\b|المجموع\s*$|عدد\s+المنتوجات|الباقي\s*$)/i;
const nameKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
function cleanScannedName(value: unknown): string {
  return stripReceiptItemCode(typeof value === 'string' ? value : '')
    .replace(/\s+[%Z]\s?\d{1,2}\.?\s*$/i, '')
    .replace(/\s+/g, ' ').trim();
}

/** Pulls the answer's text out of Gemini's reply (current and older reply shapes). */
export function geminiText(resp: any): string {
  const err = resp?.error ?? resp?.errors?.[0];
  if (err) throw new Error(err.message || 'Erreur Gemini');
  const parts: string[] = [];
  for (const step of resp?.steps ?? resp?.outputs ?? []) {
    if (step?.type && step.type !== 'model_output' && step.type !== 'text') continue;
    if (typeof step?.text === 'string') parts.push(step.text);
    for (const c of step?.content ?? []) if (c?.type === 'text' && typeof c.text === 'string') parts.push(c.text);
  }
  if (!parts.length && typeof resp?.output_text === 'string') parts.push(resp.output_text);
  for (const c of resp?.candidates?.[0]?.content?.parts ?? []) if (typeof c?.text === 'string') parts.push(c.text);
  return parts.join('');
}

/** Gemini's JSON answer -> the same result the on-device reader gives, with sanity checks. */
export function geminiToReceipt(text: string): ReceiptResult {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error("Gemini n'a pas renvoyé de liste d'articles.");
  let data: any;
  try {
    data = JSON.parse(text.slice(a, b + 1));
  } catch {
    throw new Error('La réponse de Gemini est incomplète.');
  }
  const items: ReceiptItem[] = [];
  const amounts: number[] = [];
  const reviewWarnings: string[] = [];
  const storeText = typeof data.store === 'string' ? data.store.trim() : '';
  const store = storeText ? knownStore(storeText) ?? storeText : null;
  const grouped = /carrefour|marjane/i.test(store ?? '');
  let stamp: number | null = n(data.stamp_duty);
  for (const raw of Array.isArray(data.items) ? data.items : []) {
    const rawQty = n(raw?.q ?? raw?.qty) ?? 1;
    const rawPrice = n(raw?.p ?? raw?.unit_price);
    const line = n(raw?.t ?? raw?.line_total);
    const printed = cleanScannedName(raw?.n) || cleanScannedName(raw?.name) || cleanScannedName(raw?.raw_name);
    const normalized = cleanScannedName(raw?.f) || cleanScannedName(raw?.normalized_name);
    const name = printed && !/^articles?$/i.test(printed) ? normalized || printed : '';
    // Filter payment/tax lines before numeric reconciliation.
    if (STAMP.test(printed) || STAMP.test(normalized)) {
      const value = line ?? rawPrice;
      if ((stamp === null || stamp <= 0) && value !== null && value > 0) stamp = round(value, 2);
      continue;
    }
    if (NON_PRODUCT.test(printed) || NON_PRODUCT.test(normalized)) continue;
    if (grouped && isReceiptDepartment(printed)) continue;
    // The sign of the printed line total is authoritative. A stray sign on q/p
    // cannot turn a positive purchase into a cancellation.
    const cancelled = line !== null && line < 0;
    let qty = Math.abs(rawQty) || 1;
    let unitPrice = rawPrice === null ? null : Math.abs(rawPrice);
    const amount = line !== null ? Math.abs(line) : unitPrice === null ? null : qty * unitPrice;
    if (amount === null || amount === 0) continue;
    if (unitPrice === null) unitPrice = amount / qty;
    if (unitPrice <= 0) continue;
    const kg = raw?.k === true || raw?.unit === 'kg' || !Number.isInteger(qty);
    // The printed line amount is the most reliable number: make the others agree with it.
    if (Math.abs(qty * unitPrice - amount) > 0.06) {
      if (kg) qty = round(amount / unitPrice, 3);
      else if (Number.isInteger(qty)) unitPrice = amount / qty;
    }
    const item: ReceiptItem = { name: name || UNNAMED, qty: kg ? round(qty, 3) : qty, unitPrice: round(unitPrice, 2), unit: kg ? 'kg' : 'pièce' };
    if (!name) item.unnamed = true;
    if (printed && printed !== name) item.rawName = printed;
    if (cancelled) {
      // Only cancel one matching earlier purchase, with the same printed identity, units,
      // quantity and cent amount. Unmatched negatives need explicit user review.
      const key = nameKey(printed || name);
      let index = -1;
      for (let i = items.length - 1; i >= 0; i--) {
        const candidate = items[i];
        if (key && !item.unnamed && !candidate.unnamed &&
            nameKey(candidate.rawName ?? candidate.name) === key &&
            candidate.unit === item.unit && Math.abs(candidate.qty - item.qty) < 0.0005 &&
            amounts[i] === round(amount, 2)) { index = i; break; }
      }
      if (index >= 0) { items.splice(index, 1); amounts.splice(index, 1); }
      else reviewWarnings.push('Annulation ou remise à vérifier : ' + (name || printed || UNNAMED) + ' (-' + amount.toFixed(2) + ' DH)');
      continue;
    }
    items.push(item);
    amounts.push(round(amount, 2));
  }
  const date = typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : null;
  const count = n(data.article_count);
  return {
    store,
    date,
    items,
    total: n(data.total),
    expected: count !== null && count > 0 ? Math.round(count) : null,
    rows: items.map((i) => `${i.rawName ?? i.name}  ${i.qty} x ${i.unitPrice.toFixed(2)}`),
    stamp: inferStamp(items, n(data.total), stamp),
    ...(reviewWarnings.length ? { reviewWarnings } : {}),
  };
}

class GeminiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function call(body: object, apiKey: string, ms: number): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new GeminiError(json?.error?.message || `Gemini a répondu ${res.status}`, res.status);
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs one request, moving to the next model when one is not open to this key (404),
 * is out of free quota (429) or is overloaded (5xx). Returns the reply and the model used.
 */
async function ask(build: (model: string) => object, apiKey: string, preferred: string | null | undefined, ms: number): Promise<{ json: any; model: string }> {
  const models = [...new Set([preferred, ...GEMINI_MODELS].filter(Boolean) as string[])];
  let last: unknown;
  for (const model of models) {
    try {
      return { json: await call(build(model), apiKey, ms), model };
    } catch (e) {
      last = e;
      const status = e instanceof GeminiError ? e.status : 0;
      if (status === 404 || status === 429 || status >= 500) continue;
      throw e;
    }
  }
  throw last;
}

/** Checks a key with a tiny text question. Returns the model that answered. */
export async function geminiCheck(apiKey: string): Promise<string> {
  const { model } = await ask((m) => ({ model: m, input: 'Réponds seulement : ok', store: false }), apiKey, null, 20000);
  return model;
}

let goodMode = 0;

/** Sends one receipt photo to Gemini and returns its articles. */
export async function geminiRead(base64: string, mime: string, apiKey: string, preferred?: string | null): Promise<ReceiptResult & { model: string }> {
  const input = [{ type: 'text', text: PROMPT }, { type: 'image', data: base64, mime_type: mime }];
  // Reading a receipt is copying, not reasoning: least thinking first, then the older
  // setting, then the plain request. The mode that worked is remembered (no repeat 400).
  const modes: ((model: string) => object)[] = [
    (model) => ({ model, input, store: false, response_format: { type: 'text', mime_type: 'application/json', schema: SCHEMA }, generation_config: { thinking_level: 'minimal' } }),
    (model) => ({ model, input, store: false, response_format: { type: 'text', mime_type: 'application/json', schema: SCHEMA }, generation_config: { thinking_level: 'low' } }),
    (model) => ({ model, input }),
  ];
  let out: { json: any; model: string } | undefined;
  for (let i = goodMode; i < modes.length; i++) {
    try {
      out = await ask(modes[i], apiKey, preferred, 40000);
      goodMode = i;
      break;
    } catch (e) {
      if (i === modes.length - 1 || !(e instanceof GeminiError) || e.status !== 400 || /api key|image/i.test(e.message)) throw e;
    }
  }
  if (!out) throw new Error('Gemini a échoué.');
  return { ...geminiToReceipt(geminiText(out.json)), model: out.model };
}
