// Gemini (Google AI Studio, free key, no bank card). Gemini looks at the photo itself and
// answers with the list of articles, so Arabic names, tilted photos and grouped receipts
// are read directly. The conversion code is separate from the network call so it can be
// tested in Node.
import { receiptProductCode } from '../../src/product-search';
import { inferStamp, knownStore, isReceiptDepartment, stripReceiptItemCode, UNNAMED, type ReceiptItem, type ReceiptResult } from '../../src/receipt';

/** Tried in this order; the first one the key may use is remembered. */
export const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
const URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

const PROMPT = `Lis ce ticket marocain (arabe, français ou mixte). Renvoie uniquement le JSON :
{"store":string|null,"date":"AAAA-MM-JJ"|null,"total":number|null,"article_count":number|null,"stamp_duty":number|null,"items":[{"n":string,"f":string|null,"c":string|null,"q":number,"k":boolean,"p":number|null,"t":number}]}

PRIORITÉ : lis tous les noms d'articles, même en arabe, avant de les traduire.
- n : recopie le nom réellement visible, y compris les mots arabes et les fragments lisibles. Ne laisse n vide que si aucun nom n'est lisible. Une marque inconnue ou une traduction incertaine n'est PAS un nom illisible. f : traduis les mots compris en français, translittère les marques inconnues en alphabet latin, conserve les variantes et formats imprimés. Si la traduction est incertaine, conserve n ; ne devine rien.
- c : code article/barres clairement lisible avant le nom (chiffres seuls, sans préfixe TVA), sinon null. Ne l’inclus jamais dans n ou f, ne l’invente pas.
- q = quantité achetée, k = vendu au poids, p = prix/kg si k, sinon null ; t = montant total imprimé de la ligne. Ne confonds pas la contenance du produit avec q.
- Soufi / El Herri (arabe) : les colonnes, de gauche à droite, sont montant (المجموع), prix unitaire (الثمن), nom (المادة), quantité (العدد). Exemple : 18.00 | 9.00 | شعرية صنية 250 غ | 2 → n "شعرية صنية 250 غ", f "Vermicelles chinois 250 g", q 2, k false, p null, t 18. Rassemble les libellés sur plusieurs lignes.
- Carrefour / Marjane : retire le code article et son préfixe TVA avant le nom, ex. (4)2303641 CHAMPIGNON DE PARIS → CHAMPIGNON DE PARIS. Garde les chiffres utiles du nom. Le montant est à droite ; la ligne suivante peut préciser 2 x 2,50 ou 0.628 kg x 51.95 MAD/kg. BIM : ignore %20 et l'astérisque du prix.
- Chaque ligne achetée avec montant positif doit rester un article. Recopie t avec son signe réel ; t négatif SEULEMENT si un signe moins est effectivement imprimé sur le montant de cette ligne. N'invente aucune annulation ni remise. L'application rapproche les annulations exactes elle-même.
- Les lignes de remise clairement identifiées (remise, réduction, promotion, discount, avantage) avec un montant négatif sont des lignes distinctes : conserve leur libellé et montant négatif dans items. Ne transforme jamais une annulation de produit en remise et ne compte pas deux fois un récapitulatif de remise.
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
          c: { type: ['string', 'null'] },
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
  let discount = 0;
  let discountSummary = 0;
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
    if (line !== null && line < 0 && /\b(remise|r[ée]duction|promotion|discount|avantage)\b/i.test(printed || normalized)) {
      if (/^(?:sous[- ]?)?total\b/i.test(printed || normalized)) discountSummary += Math.abs(line);
      else discount += Math.abs(line);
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
    const code = receiptProductCode(raw?.c, raw?.n ?? raw?.name ?? raw?.raw_name);
    if (code) item.productCode = code;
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
  // A summary repeats the individual discount lines; use it only when those are absent.
  discount = discount || discountSummary;
  const date = typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : null;
  const count = n(data.article_count);
  const printedTotal = n(data.total);
  const discountedTotal = items.reduce((sum, item) => sum + item.qty * item.unitPrice, 0) + (stamp ?? 0) - discount;
  if (discount > 0 && (printedTotal === null || Math.abs(discountedTotal - printedTotal) > 0.10)) {
    reviewWarnings.push('Remise à vérifier : le total du ticket ne permet pas de confirmer le montant.');
  }
  return {
    store,
    date,
    items,
    total: printedTotal,
    expected: count !== null && count > 0 ? Math.round(count) : null,
    rows: items.map((i) => `${i.rawName ?? i.name}  ${i.qty} x ${i.unitPrice.toFixed(2)}`),
    stamp: inferStamp(items, n(data.total), stamp),
    ...(discount > 0 ? { discount: round(discount, 2) } : {}),
    ...(reviewWarnings.length ? { reviewWarnings } : {}),
  };
}

export class GeminiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export async function callGemini(body: object, apiKey: string, ms: number): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
      signal: controller.signal,
      redirect: 'manual',
      body: JSON.stringify(body),
    });
    // Never forward the API key or receipt to a redirect destination.
    // Match fetch redirect-error behavior without requiring a Workers flag.
    if (res.status >= 300 && res.status < 400) throw new TypeError('Gemini redirect rejected');
    const json: any = await res.json().catch(() => ({}));
    const err = json?.error ?? json?.errors?.[0];
    // Some gateways return a structured error even with HTTP 200.
    if (!res.ok || err || json?.status === 'failed') {
      const code = Number(err?.code);
      const status = !res.ok ? res.status : Number.isInteger(code) && code >= 400 && code <= 599 ? code : 500;
      throw new GeminiError(err?.message || `Gemini a répondu ${status}`, status);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

// Reserve part of the online budget for every configured model, including
// request-format retries. A temporarily busy model is tried after healthy ones.
export const SCAN_BUDGET_MS = 65000;
const ATTEMPT_MS = 25000;
const COOLDOWN_MS = 60000;
export function createGeminiState() {
  return { cooldown: new Map<string, number>(), cooldownKey: undefined as string | undefined,
    modesByModel: new Map<string, number>() };
}
export type GeminiState = ReturnType<typeof createGeminiState>;
const defaultState = createGeminiState();
// Admission failure is not a model failure; never try more providers after a fatal gate error.
export class ScanGateError extends Error {
  constructor(public code: string, public status: number) { super(code); }
}
function supportedModels(preferred?: string | null, apiKey?: string, state = defaultState): string[] {
  const { cooldown } = state;
  if (state.cooldownKey !== apiKey?.trim()) { cooldown.clear(); state.cooldownKey = apiKey?.trim(); }
  const models = [...new Set([...(preferred && GEMINI_MODELS.includes(preferred) ? [preferred] : []), ...GEMINI_MODELS])];
  const now = Date.now();
  return [...models.filter(m => (cooldown.get(m) ?? 0) <= now), ...models.filter(m => (cooldown.get(m) ?? 0) > now)];
}
const messageOf = (e: unknown) => e instanceof Error ? e.message : String(e);
function isOverloaded(e: unknown): boolean {
  return /high demand|overload|temporarily unavailable|resource.exhausted|rate.limit|quota|unavailable|capacity|too many requests/i.test(messageOf(e))
    || (e instanceof GeminiError && (e.status === 429 || e.status === 503 || e.status === 502 || e.status === 504));
}
function canSwitch(e: unknown): boolean {
  if (isOverloaded(e)) return true;
  if (e instanceof GeminiError) return [400, 403, 404, 408, 409, 422, 425].includes(e.status) || e.status >= 500;
  return e instanceof Error && (e.name === 'AbortError' || /network|fetch|timeout/i.test(e.message));
}
function fatalRequest(e: unknown): boolean {
  return e instanceof GeminiError && (e.status === 401 || /api.key.*(?:invalid|not valid|expired|missing)|(?:invalid|expired|missing).*api.key/i.test(e.message));
}
function remaining(deadline: number): number { return Math.min(ATTEMPT_MS, deadline - Date.now()); }
function noteFailure(model: string, e: unknown, state = defaultState) {
  if (isOverloaded(e)) state.cooldown.set(model, Date.now() + COOLDOWN_MS);
  // Never log a key, photo, receipt content or provider response body.
  console.warn('[receipt scan]', model, e instanceof GeminiError ? e.status : 'request failed');
}

// Request-format compatibility is remembered separately for each model.
type ModelReceipt = ReceiptResult & { model: string };
const namedCount = (res: ReceiptResult) => res.items.filter(i => !i.unnamed).length;

/** Gemini-only extraction. Try another supported model when the API fails or
 * the result contains no readable names. Never combine items from different scans.
 */
export async function geminiRead(base64: string, mime: string, apiKey: string, preferred?: string | null,
    transport: typeof callGemini = callGemini, state = defaultState): Promise<ModelReceipt> {
  const { modesByModel, cooldown } = state;
  const input = [{ type: 'text', text: PROMPT }, { type: 'image', data: base64, mime_type: mime }];
  const deadline = Date.now() + SCAN_BUDGET_MS;
  const modes: ((model: string) => object)[] = [
    (model) => ({ model, input, store: false, response_format: { type: 'text', mime_type: 'application/json', schema: SCHEMA }, generation_config: { thinking_level: 'minimal' } }),
    (model) => ({ model, input, store: false, response_format: { type: 'text', mime_type: 'application/json', schema: SCHEMA }, generation_config: { thinking_level: 'low' } }),
    (model) => ({ model, input, store: false }),
  ];
  let last: unknown = new Error('Gemini n’a pas pu lire le ticket.');
  let best: ModelReceipt | undefined;
  const models = supportedModels(preferred, apiKey, state);
  const failures: unknown[] = [];
  for (let m = 0; m < models.length; m++) {
    const model = models[m];
    // Each model gets a share of the remaining time; its format retries share it.
    const modelDeadline = Math.min(deadline, Date.now() + Math.floor((deadline - Date.now()) / (models.length - m)));
    for (let i = modesByModel.get(model) ?? 0; i < modes.length; i++) {
      const ms = remaining(modelDeadline);
      if (ms <= 0) break;
      let json: any;
      try {
        json = await transport(modes[i](model), apiKey, ms);
        modesByModel.set(model, i);
      } catch (e) {
        last = e;
        if (e instanceof ScanGateError || fatalRequest(e)) throw e;
        noteFailure(model, e, state);
        // Busy responses must switch models immediately, regardless of HTTP status.
        // Retry formats only for a genuine schema/configuration compatibility error.
        if (!isOverloaded(e) && e instanceof GeminiError && e.status === 400
          && /thinking|schema|response.format|generation.config|unsupported|unknown field|unrecognized field/i.test(e.message)
          && !/api key|image/i.test(e.message) && i + 1 < modes.length) continue;
        failures.push(e);
        // A model-specific failure must not prevent trying the other configured models.
        break;
      }
      let result: ModelReceipt;
      try {
        result = { ...geminiToReceipt(geminiText(json)), model };
      } catch (e) {
        last = e;
        failures.push(e);
        noteFailure(model, e, state);
        break; // malformed or incomplete response: try the next model
      }
      cooldown.delete(model);
      const named = namedCount(result);
      if (named > 0 && (!best || named > namedCount(best))) best = result;
      // Accept normal results immediately. A genuinely unnamed line can remain for review.
      if (named > 0 && named * 2 >= result.items.length) return result;
      last = new Error('Gemini n’a pas reconnu suffisamment de noms. Réessaie avec une photo nette.');
      failures.push(last);
      break;
    }
  }
  if (best) return best;
  if (failures.length && failures.every(isOverloaded)) {
    if (failures.every(e => e instanceof GeminiError && e.status === 429)) throw new GeminiError('Quota Gemini atteint.', 429);
    throw new GeminiError('Le service de lecture est temporairement indisponible. Réessaie dans quelques instants.', 503);
  }
  if (failures.some(isOverloaded) || Date.now() >= deadline) throw new GeminiError('Le service de lecture est temporairement indisponible. Réessaie dans quelques instants.', 503);
  throw last;
}

