import { callGroq, groqRead, GROQ_MODEL, GROQ_RESERVATION } from './groq';
import { authenticateFirebaseRequest, type FirebaseConfig } from './firebase-auth';
import { callGemini, createGeminiState, GEMINI_MODELS, GeminiError, geminiRead, ScanGateError, type GeminiState } from './gemini';
import { pilotUid } from "./pilot";
import { publicScanningEnabled, type AttemptResult, type BeginResult } from './quota';

type Verify = typeof authenticateFirebaseRequest;
export interface ScanQuotaRpc {
  beginScan(uid: string, requestId: string): Promise<BeginResult>;
  reserveProviderAttempt(uid: string, requestId: string, lease: string, ordinal: number, model: string, inputTokenUpperBound: number): Promise<AttemptResult>;
  settleProviderAttempt(uid: string, requestId: string, lease: string, ordinal: number): Promise<boolean>;
  finishScan(uid: string, requestId: string, lease: string, refundConfirmedFailure?: boolean): Promise<boolean>;
}
export interface ScanConfig extends FirebaseConfig {
  SCAN_ENABLED: string;
  PILOT_UID?: string;
  PILOT_ENABLED?: string;
  PUBLIC_SCANNING_ENABLED?: string;
  SCAN_PROVIDER?: string; GROQ_ZDR_CONFIRMED?: string; GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_INPUT_TOKEN_UPPER_BOUND?: string;
}
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_BASE64 = 6 * 1024 * 1024;
const MAX_UPLOAD_MS = 30_000;
type Payload = { requestId: string; image: string; preferred?: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function response(data: object, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
function failure(code: string, status: number, retryAfterSeconds?: number) {
  if (status === 429 && retryAfterSeconds !== undefined) return Response.json({ error: code, retryAfterSeconds }, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Retry-After': String(retryAfterSeconds) } });
  return response({ error: code }, status);
}
function gate(code: string, status: number): never { throw new ScanGateError(code, status); }
function quotaError(reason: string, retryAfterSeconds?: number): ScanGateError {
  if (retryAfterSeconds !== undefined && Number.isInteger(retryAfterSeconds) && retryAfterSeconds >= 1 && retryAfterSeconds <= 60 && ['admission_rate', 'provider_rpm', 'provider_tpm'].includes(reason)) return new ScanGateError('service_quota', 429, retryAfterSeconds);
  switch (reason) {
    case 'user_daily': return new ScanGateError('user_daily_limit', 429);
    case 'user_monthly': return new ScanGateError('user_monthly_limit', 429);
    case 'duplicate': return new ScanGateError('duplicate_scan', 409);
    case 'busy': return new ScanGateError('scan_busy', 409);
    case 'global_daily': case 'global_monthly': case 'admission_rate': return new ScanGateError('service_quota', 429);
    default: return new ScanGateError('scan_unavailable', 503);
  }
}

async function payload(request: Request): Promise<Payload> {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') gate('bad_request', 400);
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) gate('payload_too_large', 413);
  if (!request.body) gate('bad_request', 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = async () => {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > MAX_BODY_BYTES) gate('payload_too_large', 413);
        chunks.push(next.value);
      }
    };
    await Promise.race([read(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ScanGateError('upload_timeout', 408)), MAX_UPLOAD_MS);
    })]);
  } catch (e) {
    void reader.cancel().catch(() => {});
    throw e;
  } finally { if (timer !== undefined) clearTimeout(timer); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let data: unknown;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { return gate('bad_request', 400); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return gate('bad_request', 400);
  const d = data as Record<string, unknown>;
  if (Object.keys(d).some(k => !['requestId','image','preferred'].includes(k)) ||
      typeof d.requestId !== 'string' || !uuid.test(d.requestId) ||
      typeof d.image !== 'string' || !d.image || (d.preferred !== undefined && d.preferred !== null && typeof d.preferred !== 'string')) {
    return gate('bad_request', 400);
  }
  if (d.image.length > MAX_BASE64) return gate('payload_too_large', 413);
  // The existing client produces standard JPEG base64. Validate without a costly
  // full decode; neither the client MIME nor a client-supplied prompt is trusted.
  if (d.image.length % 4 !== 0 || !d.image.startsWith('/9j/') || !/^[A-Za-z0-9+/]+={0,2}$/.test(d.image)) return gate('bad_request', 400);
  return { requestId: d.requestId.toLowerCase(), image: d.image,
    preferred: typeof d.preferred === 'string' && GEMINI_MODELS.includes(d.preferred) ? d.preferred : undefined };
}

// Server-side reservation floor: text/schema UTF-8 bytes plus the documented
// Gemini 3 image allocation with generous overhead. This is a conservative
// estimate, not a provider guarantee. A verified configured bound is mandatory.
export function reservationFloor(body: object): number {
  const b = body as { input?: { type: string; data?: string }[] };
  const withoutImageBytes = { ...b, input: b.input?.map(item => {
    if (item.type !== 'image') return item;
    const { data: _data, ...rest } = item;
    return rest;
  }) };
  return new TextEncoder().encode(JSON.stringify(withoutImageBytes)).length + 2240 + 4096;
}
const MAX_STATE_ENTRIES = 256;
const STATE_TTL = 60 * 60 * 1000;
const scannerStates = new Map<string, { state: GeminiState; until: number }>();
function stateFor(uid: string): GeminiState {
  const now = Date.now();
  const prior = scannerStates.get(uid);
  scannerStates.delete(uid);
  if (scannerStates.size >= MAX_STATE_ENTRIES) {
    const first = scannerStates.keys().next().value;
    if (first !== undefined) scannerStates.delete(first);
  }
  const state = prior && prior.until > now ? prior.state : createGeminiState();
  scannerStates.set(uid, { state, until: now + STATE_TTL });
  return state;
}

export function createScanHandler(verify: Verify = authenticateFirebaseRequest, provider = callGemini, groqProvider = callGroq) {
  return async function scan(request: Request, env: ScanConfig, getQuota: () => ScanQuotaRpc): Promise<Response> {
    if (request.method !== 'POST') return failure('method_not_allowed', 405);
    const rawBound = env.GEMINI_INPUT_TOKEN_UPPER_BOUND ?? '';
    const groq = env.SCAN_PROVIDER === 'groq';
    if ((groq && env.GROQ_ZDR_CONFIRMED !== 'true') || (env.SCAN_PROVIDER !== undefined && !['gemini', 'groq'].includes(env.SCAN_PROVIDER))) return failure('scanner_disabled', 503);
    const bound = groq ? GROQ_RESERVATION : /^\d+$/.test(rawBound) ? Number(rawBound) : 0;
    const key = (groq ? env.GROQ_API_KEY : env.GEMINI_API_KEY)?.trim();
    if (env.SCAN_ENABLED !== 'true' || !pilotUid(env.PILOT_UID) || !key || !Number.isSafeInteger(bound) || bound <= 0) return failure('scanner_disabled', 503);
    try {
      // Auth first; unauthorized callers never cause body processing or quota writes.
      const auth = await verify(request, env);
      if (!auth.ok) {
        console.warn('[scan authorization]', auth.error, auth.status);
        return failure(auth.error, auth.status);
      }
      if (auth.uid !== env.PILOT_UID && !publicScanningEnabled(env)) {
        console.warn('[scan authorization]', 'pilot_uid_mismatch', 403);
        return failure("unauthorized", 403);
      }
      const input = await payload(request);
      if (request.signal.aborted) return failure('scan_unavailable', 503);
      const quota = getQuota();
      const begin = await quota.beginScan(auth.uid, input.requestId);
      if (!begin.allowed) {
        console.info('[scan admission]', begin.reason);
        throw quotaError(begin.reason, begin.retryAfterSeconds);
      }
      let ordinal = 0;
      let providerErrorSeen = false;
      let uncertainOrSuccessful = false;
      let extractionSucceeded = false;
      const transport: typeof callGemini = async (body, apiKey, ms) => {
        const stop = Date.now() + ms;
        if (request.signal.aborted || (!groq && bound < reservationFloor(body))) return gate('scan_unavailable', 503);
        const model = (body as { model?: unknown }).model;
        if (typeof model !== 'string' || !(groq ? model === GROQ_MODEL : GEMINI_MODELS.includes(model))) return gate('scan_unavailable', 503);
        // Ambiguous RPC outcomes are never retried: no provider call without a confirmed permit.
        let permit: AttemptResult;
        try { permit = await quota.reserveProviderAttempt(auth.uid, input.requestId, begin.lease, ordinal + 1, model, bound); }
        catch { return gate('scan_unavailable', 503); }
        if (!permit.allowed) {
          // A model-specific cap can fall back to the next approved model, exactly as a provider 429.
          if (['provider_rpm','provider_rpd','provider_tpm'].includes(permit.reason))
            throw new GeminiError('Quota Gemini atteint.', 429);
          throw quotaError(permit.reason);
        }
        ordinal++;
        try {
          const remaining = Math.min(ms, stop - Date.now(), begin.expiresAt - Date.now());
          if (permit.attemptNumber !== ordinal || Date.now() >= permit.permitExpiresAt ||
              remaining <= 0 || request.signal.aborted) return gate('scan_unavailable', 503);
          // Provider, prompt and credentials are selected by the server.
          let result: Awaited<ReturnType<typeof callGemini>>;
          try {
            result = await (groq ? groqProvider : provider)(body, apiKey, remaining);
            uncertainOrSuccessful = true;
          } catch (error) {
            if (error instanceof GeminiError && error.status !== 408) providerErrorSeen = true;
            else uncertainOrSuccessful = true;
            throw error;
          }
          const used = groq ? result?.usage?.total_tokens : result?.usage?.total_input_tokens;
          if (Number.isSafeInteger(used) && used >= 0) {
            console.info('[pilot usage]', model, groq ? 'total_tokens' : 'input_tokens', used, 'reserved', bound);
            if (used > bound) return gate('scan_unavailable', 503);
          } else if (groq) return gate('scan_unavailable', 503);
          else console.info('[pilot usage]', model, 'input_tokens_unavailable');
          return result;
        } finally {
          let settled = false;
          try { settled = await quota.settleProviderAttempt(auth.uid, input.requestId, begin.lease, ordinal); }
          catch { /* Unknown state: stop rather than spend another permit. */ }
          if (!settled) return gate('scan_unavailable', 503);
        }
      };
      try {
        const result = groq ? await groqRead(input.image, key, transport) : await geminiRead(input.image, 'image/jpeg', key, input.preferred, transport, stateFor(auth.uid));
        extractionSucceeded = true;
        return response({ receipt: result });
      } finally {
        // Refund the logical count only when every attempted provider call returned a definite error.
        // Ambiguous calls, successful provider responses and provider permits stay charged.
        const refund = !extractionSucceeded && providerErrorSeen && !uncertainOrSuccessful;
        try { await quota.finishScan(auth.uid, input.requestId, begin.lease, refund); } catch { /* no sensitive logs */ }
      }
    } catch (e) {
      if (e instanceof ScanGateError) return failure(e.code, e.status, e.retryAfterSeconds);
      if (e instanceof GeminiError && e.status === 429) return failure('service_quota', 429);
      if (e instanceof GeminiError && [401,403,500,502,503,504].includes(e.status)) return failure('scan_unavailable', 503);
      // Never return provider text, receipt data from errors, stack traces, or credentials.
      if (e instanceof GeminiError || e instanceof Error) {
        if (e instanceof Error && (e.name === 'AbortError' || /network|fetch|timeout|indisponible/i.test(e.message)))
          return failure('scan_unavailable', 503);
        // Only known extraction failures are classified as unreadable.
        if (e instanceof Error && /liste d'articles|réponse de Gemini est incomplète|reconnu suffisamment de noms|pu lire le ticket/i.test(e.message))
          return failure('unreadable', 422);
      }
      return failure('scan_unavailable', 503);
    }
  };
}
export const handleSecureScan = createScanHandler();

