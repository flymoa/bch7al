// Gemini (Google AI Studio, free key, no bank card). Gemini looks at the photo itself and
// answers with the list of articles, so Arabic names, tilted photos and grouped receipts
// are read directly. The conversion code is separate from the network call so it can be
// tested in Node.
import { inferStamp, knownStore, isReceiptDepartment, stripReceiptItemCode, UNNAMED, type ReceiptItem, type ReceiptResult } from './receipt';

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
- Carrefour Market / Marjane : à gauche, le préfixe TVA et le code article, ex. "(4)2303641 CHAMPIGNON DE PARIS" ou "(1)78 SAC NON TISSE 47 X 2". Supprime ENTIEREMENT "(4)2303641", "(1)78" et tout code-barres en tête de n ET f. Ce préfixe n'est ni la quantité ni le nom. Garde "CHAMPIGNON DE PARIS", "SAC NON TISSE 47 X 2". Ne supprime pas LR06, 200ML, 500G ni les chiffres utiles au produit. Les lignes FROMAGERIE, CREMERIE, SACHERIE, BISCUITERIE, EPICERIE, SURGELE, BEAUTE-SANTE et FRUITS ET LEGUMES en gras sont des sous-totaux de rayon, pas des articles.
- Carrefour / Marjane : le montant payé de chaque article est à droite. La ligne suivante "2 x 2,50" indique q = 2, t = 5.00 ; "0.628 kg x 51.95 MAD/kg" indique k = true, q = 0.628, p = 51.95, t = 32.62. Sans indication de quantité, q = 1, même pour un fromage ou un produit dont le nom contient "AU K". Un nombre de portions dans le NOM n'est pas la quantité achetée.
- Tickets arabes El Herri / Soufi : lire les colonnes de gauche à droite : المجموع = montant de la ligne t ; الثمن = prix unitaire ; المادة = nom n ; العدد = quantité q à droite. Regroupe les noms sur plusieurs lignes (ex. MUESLI / GRANOLA / CHOCOLAT). عبار / عيار et les quantités fractionnaires peuvent indiquer la vente au poids. Exemple "33,66 | 33,00 | رز بسمتي عبار | 1,02" = Riz basmati, q 1.02 kg, p 33, t 33.66. "18.00 | 9.00 | شعرية صنية 250 غ | 2" = q 2, t 18, paquet 250 g, pas 0.250 kg. Si le poids imprimé est tronqué (0.04, 240/kg, montant 10.80), q = 0.045. Le libellé générique "Article" sans description ne donne pas une identité : n = "", f = null, garde son montant.
- BIM : ignorer les marqueurs TVA %20 et l'astérisque des prix. "PILES LR03 4PC POWER %20 *12.50" = un paquet, q 1, t 12.50, nom sans %20. Ne transforme pas 4PC en q 4.
- Article au poids : k = true, q = poids en kg, p = prix/kg. Sinon k = false et p = null. t est TOUJOURS le montant de la ligne après remise, jamais le prix unitaire.
- Annulation : si une ligne positive et une ligne négative de même produit, quantité et montant s'annulent exactement, ne renvoie ni l'une ni l'autre (ex. MANGUE LOCALE FILIER +21.41 puis -21.41 ; garde la MANGUE IMPORT 17.12). Si la ligne négative ne peut pas être rapprochée avec certitude, conserve son t négatif pour vérification, sans inventer un autre montant. Une remise clairement liée à un article se retire de son t une seule fois.
- Ne mets PAS dans items : sous-totaux, TOTAL, TVA, carte/CB AUTO, espèces/cache, rendu, points, codes promo ou pied de ticket.
- Droit de timbre : prends uniquement le montant explicitement imprimé (DROITS DE TIMBRE, DONT DROIT DE TIMBRE, même avec faute d'impression). Jamais une ligne article. Si le même montant figure deux fois, compte-le UNE fois. Ne déduis pas de taxe du mode de paiement ni de l'écart des sommes. Absent = null.
- Total : choisis le montant final à payer, timbre inclus. BIM TOTAL 33.90 + timbre 0.08 = TOTAL TTC 33.98 (ne prends pas DONT TVA 5.65 ni espèces 40). Carrefour TOTAL 116.96 avec DONT timbre 0.29 déjà inclus ; ne pas ajouter 0.29 au TOTAL. Marjane TOTAL 87.37, DONT timbre 0.22 ; la table TVA 87.15 n'est pas le total payé. Tickets arabes المجموع en bas = total payé. Ne pas confondre avec le montant donné ou rendu.
- "article_count" = nombre imprimé (NOMBRE ARTICLES / عدد المنتوجات), pas un nombre recalculé. Les magasins comptent parfois les lignes, unités ou articles annulés différemment. Ne crée pas de lignes pour faire correspondre ce nombre.
- "store" : enseigne (Carrefour Market, Marjane, BIM, El Herri, Soufi...). "date" : date d'achat au format ISO (JJ/MM/AAAA sur ticket). Les décimales utilisent un point dans le JSON. Vérifie les montants et quantités par rapport aux colonnes et au total ; ne modifie jamais un total imprimé pour forcer une égalité. Si une valeur ne peut pas être lue, n'invente rien.`;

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
    const printed = cleanScannedName(raw?.n ?? raw?.name);
    const normalized = cleanScannedName(raw?.f);
    const name = printed && !/^articles?$/i.test(printed) ? normalized || printed : '';
    // Filter payment/tax lines before numeric reconciliation.
    if (STAMP.test(printed) || STAMP.test(normalized)) {
      const value = line ?? rawPrice;
      if ((stamp === null || stamp <= 0) && value !== null && value > 0) stamp = round(value, 2);
      continue;
    }
    if (NON_PRODUCT.test(printed) || NON_PRODUCT.test(normalized)) continue;
    if (grouped && isReceiptDepartment(printed)) continue;
    const cancelled = (line !== null && line < 0) || rawQty < 0 || (rawPrice !== null && rawPrice < 0);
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
