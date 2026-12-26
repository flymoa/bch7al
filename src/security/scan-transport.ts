import type { ReceiptItem, ReceiptResult } from '../receipt';
import type { SecurityTokens } from './firebase-core';

type ModelReceipt = ReceiptResult & { model: string };
const models = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'qwen/qwen3.8-27b'];
const timeoutMs = 105_000;
export class ScanTransportError extends Error {
  constructor(public code: string, public ambiguous = false, public retryAfterSeconds?: number) { super(code); }
}
// A request ID is a deduplication identifier, not an authorization credential.
export function newScanRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  // Older Hermes runtimes may lack Web Crypto. Identity is scoped by the
  // verified UID on the server; this non-secret random ID grants no access.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const n = Math.floor(Math.random() * 16);
    return (c === 'x' ? n : (n & 3) | 8).toString(16);
  });
}
export function scanEndpoint(configured: string | undefined): string | null {
  if (!configured) return null;
  try {
    const u = new URL(configured);
    // No user-editable endpoint. Only the project's Cloudflare Worker host
    // may receive Firebase credentials. A custom domain needs a reviewed change.
    if (u.protocol !== 'https:' || u.hostname !== 'bch7al-api.roomleft-usb-scanner.workers.dev' ||
        u.port || u.username || u.password || u.pathname !== '/scan' || u.search || u.hash) return null;
    return u.href;
  } catch { return null; }
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
const strOrNull = (x: unknown) => x === null || typeof x === 'string';
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const numOrNull = (x: unknown) => x === null || finite(x);
function item(x: unknown): x is ReceiptItem {
  return record(x) && typeof x.name === 'string' && finite(x.qty) && finite(x.unitPrice) &&
    (x.unit === 'pièce' || x.unit === 'kg') &&
    (x.rawName === undefined || typeof x.rawName === 'string') &&
    (x.productCode === undefined || typeof x.productCode === 'string') &&
    (x.unnamed === undefined || typeof x.unnamed === 'boolean');
}
function strings(x: unknown): x is string[] { return Array.isArray(x) && x.every(v => typeof v === 'string'); }
function readResult(data: unknown): ModelReceipt {
  if (!record(data) || !record(data.receipt)) throw new ScanTransportError('invalid_response', true);
  const r = data.receipt;
  if (!strOrNull(r.store) || !strOrNull(r.date) || !numOrNull(r.total) || !numOrNull(r.expected) ||
      !numOrNull(r.stamp) || !Array.isArray(r.items) || !r.items.every(item) || !strings(r.rows) ||
      (r.discount !== undefined && (!finite(r.discount) || r.discount < 0)) ||
      (r.reviewWarnings !== undefined && !strings(r.reviewWarnings)) ||
      typeof r.model !== 'string' || !models.includes(r.model)) throw new ScanTransportError('invalid_response', true);
  // Do not let any arbitrary properties on a response overwrite photo/engine.
  return {
    store: r.store as string | null, date: r.date as string | null, total: r.total as number | null,
    expected: r.expected as number | null, stamp: r.stamp as number | null,
    items: r.items.map(i => ({ name: i.name, qty: i.qty, unitPrice: i.unitPrice, unit: i.unit,
      ...(i.rawName === undefined ? {} : { rawName: i.rawName }),
      ...(i.productCode === undefined ? {} : { productCode: i.productCode }),
      ...(i.unnamed === undefined ? {} : { unnamed: i.unnamed }) })),
    rows: r.rows, model: r.model, ...(r.reviewWarnings === undefined ? {} : { reviewWarnings: r.reviewWarnings }),
    ...(r.discount === undefined ? {} : { discount: r.discount as number })
  };
}
const safeCodes = new Set(['unauthorized','security_unavailable','scanner_disabled','user_daily_limit',
  'user_monthly_limit','service_quota','scan_busy','duplicate_scan','scan_unavailable','unreadable',
  'bad_request','payload_too_large','upload_timeout','method_not_allowed']);
export function createScanTransport(configured: string | undefined,
    tokens: (force: boolean) => Promise<SecurityTokens>, fetcher: typeof fetch = (input, init) => fetch(input, init)) {
  const endpoint = scanEndpoint(configured);
  return async function requestScan(image: string, requestId: string, preferred?: string | null): Promise<ModelReceipt> {
    if (!endpoint) throw new ScanTransportError('scanner_disabled');
    for (const force of [false, true]) {
      let auth: SecurityTokens;
      try { auth = await tokens(force); } catch { throw new ScanTransportError('security_unavailable'); }
      if (!auth.ok) throw new ScanTransportError('security_unavailable');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      let data: unknown;
      try {
        response = await fetcher(endpoint, {
          method: 'POST', redirect: 'error', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth.idToken,
            'X-Firebase-AppCheck': auth.appCheckToken },
          body: JSON.stringify({ requestId, image, ...(preferred && models.includes(preferred) ? { preferred } : {}) })
        });
        if (response.url && response.url !== endpoint) throw new ScanTransportError('invalid_response', true);
        data = await response.json();
      } catch (e) {
        if (e instanceof ScanTransportError) throw e;
        // The server may have received the submission; keep this request ID.
        throw new ScanTransportError('network', true);
      } finally { clearTimeout(timer); }
      if (response.ok) return readResult(data);
      const error = record(data) && typeof data.error === 'string' && safeCodes.has(data.error) ? data.error : 'scan_unavailable';
      // Only a definitive auth rejection happens before admission; refresh once.
      if (response.status === 401 && error === 'unauthorized' && !force) continue;
      // A gateway can return 5xx after the scan was accepted. Unknown errors
      // retain the ID to avoid silently paying for a second scan.
      const known = record(data) && typeof data.error === 'string' && safeCodes.has(data.error);
      const retry = response.status === 429 && error === 'service_quota' && record(data) ? data.retryAfterSeconds : undefined;
      const retryAfterSeconds = typeof retry === 'number' && Number.isInteger(retry) && retry >= 1 && retry <= 60 ? retry : undefined;
      throw new ScanTransportError(error, !known || (response.status >= 500 && error === 'scan_unavailable'), retryAfterSeconds);
    }
    throw new ScanTransportError('unauthorized');
  };
}

