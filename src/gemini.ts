// Gemini (Google AI Studio, free key, no bank card). Gemini looks at the photo itself and
// answers with the list of articles, so Arabic names, tilted photos and grouped receipts
// are read directly. The conversion code is separate from the network call so it can be
// tested in Node.
import { inferStamp, knownStore, UNNAMED, type ReceiptItem, type ReceiptResult } from './receipt';

/** Tried in this order; the first one the key may use is remembered. */
export const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
const URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

const PROMPT = `Tu lis la photo d'un ticket de caisse marocain (français et/ou arabe). Réponds uniquement avec un objet JSON :
{"store": string|null, "date": "AAAA-MM-JJ"|null, "total": number|null, "article_count": number|null, "stamp_duty": number|null,
 "items": [{"n": string, "f": string|null, "q": number, "k": boolean, "p": number|null, "t": number}]}
Clés des articles : n = nom imprimé, f = nom normalisé en français, q = quantité (ou poids en kilos), k = true si vendu au poids, p = prix du kilo (seulement si k est true, sinon null), t = montant imprimé de la ligne.

Règles :
- Une entrée par article acheté, dans l'ordre du ticket. Ne saute aucun article et n'en invente aucun.
- "n" : le nom tel qu'il est imprimé (garde l'arabe et les abréviations), sans code-barres, sans code TVA, sans prix. Si le nom est illisible ou absent, mets "".
- "f" : pour CHAQUE ligne lisible, donne un libellé français écrit en alphabet latin. Traduis la description même si le produit commercial exact est inconnu. Pour une marque ou un mot arabe inconnu, translittère fidèlement en lettres latines sans deviner une marque. Garde les détails, la variante, les abréviations non résolues, le poids, le volume et le conditionnement imprimés ; convertis aussi les chiffres arabes et unités lisibles (غ → g, لتر → L). Exemples : "حليب سنطرال 1 لتر" → "Lait Centrale 1 L", "شعرية صينية 250 غ" → "Vermicelles chinois 250 g", "فطر أسود" → "Champignons noirs".
- L'incertitude sur une marque ou une variante n'est PAS une raison de laisser le nom en arabe : traduis les mots compris et translittère le reste. N'invente jamais de marque, de variante ou de conditionnement. N'utilise pas le prix pour identifier le produit. Si "n" est vide ou entièrement illisible, mets "f" = null ; si un code seul est lisible, conserve ce code sans inventer sa signification.
- Avant de répondre, vérifie que chaque article lisible a un "f" sans lettres arabes, sans changer son "n" ni les valeurs numériques. Ne remplace pas un libellé précis par un nom générique.
- Article au poids : "k" = true, "q" = le poids en kilos, "p" = le prix du kilo. Sinon "k" = false et "p" = null.
- "2 x 2,50" veut dire q = 2 et t = 5.00 (t = le montant imprimé pour la ligne).
- Une remise sur un article se retire de son "t".
- Ne mets PAS dans items : sous-totaux de rayon, lignes TOTAL, TVA, paiement (espèces, carte), rendu, points de fidélité.
- Le droit de timbre (« DROITS DE TIMBRE », souvent près de ESPECES) n'est PAS un article : ne le mets pas dans items, mets son montant dans "stamp_duty" (une seule fois, même s'il est imprimé deux fois). S'il n'est pas imprimé, "stamp_duty" = null.
- "total" : le total à payer TTC, droit de timbre compris. "article_count" : le nombre d'articles imprimé sur le ticket, sinon null.
- "store" : l'enseigne (Marjane, Carrefour, BIM...). "date" : la date d'achat.
- Les nombres utilisent un point décimal. Si un chiffre est illisible, déduis-le des autres colonnes de la ligne ; sinon laisse l'article avec ce que tu lis.`;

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
const STAMP = /t[il1][mn]bre|تنبر|تمبر|طابع/i;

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
  let stamp: number | null = n(data.stamp_duty);
  for (const raw of Array.isArray(data.items) ? data.items : []) {
    let qty = n(raw?.q ?? raw?.qty) ?? 1;
    let unitPrice = n(raw?.p ?? raw?.unit_price);
    const line = n(raw?.t ?? raw?.line_total);
    if (qty <= 0) qty = 1;
    if (unitPrice === null && line !== null) unitPrice = line / qty;
    if (unitPrice === null || unitPrice <= 0) continue;
    const kg = raw?.k === true || raw?.unit === 'kg' || !Number.isInteger(qty);
    // The printed line amount is the most reliable number: make the others agree with it.
    if (line !== null && line > 0 && Math.abs(qty * unitPrice - line) > 0.06) {
      if (kg) qty = round(line / unitPrice, 3);
      else if (Number.isInteger(qty)) unitPrice = line / qty;
    }
    const printed = String(raw?.n ?? raw?.name ?? '').replace(/\s+/g, ' ').trim();
    const normalized = typeof raw?.f === 'string' ? raw.f.replace(/\s+/g, ' ').trim() : '';
    const name = printed ? normalized || printed : '';
    // Gemini sometimes still lists it as an article: take the amount, keep it out of the items.
    if (STAMP.test(printed) || STAMP.test(name)) {
      if (stamp === null || stamp <= 0) stamp = round(line ?? unitPrice, 2);
      continue;
    }
    const nonProduct = /^(sous[- ]?)?total\b|^t\.?v\.?a\b|^rendu\b|^esp[eè]ces?\b/i;
    if (nonProduct.test(printed) || nonProduct.test(name)) continue;
    const item: ReceiptItem = { name: name || UNNAMED, qty: kg ? round(qty, 3) : qty, unitPrice: round(unitPrice, 2), unit: kg ? 'kg' : 'pièce' };
    if (!name) item.unnamed = true;
    if (printed && printed !== name) item.rawName = printed;
    items.push(item);
  }
  const date = typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : null;
  const storeText = typeof data.store === 'string' ? data.store.trim() : '';
  const count = n(data.article_count);
  return {
    store: storeText ? knownStore(storeText) ?? storeText : null,
    date,
    items,
    total: n(data.total),
    expected: count !== null && count > 0 ? Math.round(count) : null,
    rows: items.map((i) => `${i.rawName ?? i.name}  ${i.qty} x ${i.unitPrice.toFixed(2)}`),
    stamp: inferStamp(items, n(data.total), stamp),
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
      out = await ask(modes[i], apiKey, preferred, 25000);
      goodMode = i;
      break;
    } catch (e) {
      if (i === modes.length - 1 || !(e instanceof GeminiError) || e.status !== 400 || /api key|image/i.test(e.message)) throw e;
    }
  }
  if (!out) throw new Error('Gemini a échoué.');
  return { ...geminiToReceipt(geminiText(out.json)), model: out.model };
}
