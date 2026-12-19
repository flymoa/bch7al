// Phase 0.3: offline JWT signature verification using Google's rotating public keys.
// No credentials, token contents, or attacker-controlled URLs are logged or fetched.
const PROJECT_ID = 'bch7al-security';
const AUTH_KEYS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const CHECK_KEYS = 'https://firebaseappcheck.googleapis.com/v1/jwks';
const ALG = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
const MAX_JWT = 8192;
const REFRESH_COOLDOWN_MS = 30_000;
type ObjectValue = Record<string, unknown>;
export type FirebaseConfig = { FIREBASE_PROJECT_NUMBER?: string; FIREBASE_ANDROID_APP_ID?: string };
export type AuthResult =
  | { ok: true; uid: string; appId: string }
  | { ok: false; status: 401 | 503; error: 'unauthorized' | 'security_unavailable' };

class InvalidToken extends Error {}
class KeyUnavailable extends Error {}
const invalid = (): never => { throw new InvalidToken(); };
function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return value as ObjectValue;
}
function bytes(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return invalid();
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function decodePart(value: string): ObjectValue {
  return object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes(value))));
}
function parse(token: string, requireType: boolean) {
  if (token.length > MAX_JWT) return invalid();
  const parts = token.split('.');
  if (parts.length !== 3) return invalid();
  const [encodedHeader, encodedClaims, encodedSignature] = parts;
  const header = decodePart(encodedHeader);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(header.kid) ||
      (requireType ? header.typ !== 'JWT' : header.typ !== undefined && header.typ !== 'JWT') ||
      'crit' in header || 'b64' in header) return invalid();
  return { kid: header.kid, claims: decodePart(encodedClaims),
    data: new TextEncoder().encode(encodedHeader + '.' + encodedClaims), signature: bytes(encodedSignature) };
}
function seconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function dates(c: ObjectValue, now: number, auth: boolean) {
  if (!seconds(c.exp) || c.exp <= now ||
      (c.iat !== undefined && (!seconds(c.iat) || c.iat > now + 30 || c.iat >= c.exp)) ||
      (c.nbf !== undefined && (!seconds(c.nbf) || c.nbf > now))) return invalid();
  if (auth && (!seconds(c.iat) || !seconds(c.auth_time) ||
      c.auth_time > now + 30 || c.auth_time > c.iat + 30)) return invalid();
}
function maxAge(response: Response): number {
  const control = response.headers.get('cache-control') ?? '';
  if (/\b(?:no-store|no-cache)\b/i.test(control)) return 0;
  const m = /(?:^|,)\s*max-age=(\d+)/i.exec(control);
  const age = Number(response.headers.get('age') ?? '0');
  const ttl = m ? Number(m[1]) : 60;
  return Math.max(0, Math.min(21600, ttl - (Number.isFinite(age) && age >= 0 ? age : ttl))) * 1000;
}

// Separate caches per issuer; never select keys from token-supplied URLs.
// Single flight and cooldown bound unknown-kid/failed-refresh requests per isolate.
class KeySet {
  private keys = new Map<string, CryptoKey>();
  private expires = 0;
  private nextRefresh = 0;
  private pending: Promise<void> | undefined;
  private url: string;
  private fetcher: typeof fetch;
  private now: () => number;
  constructor(url: string, fetcher: typeof fetch, now: () => number) {
    this.url = url;
    this.fetcher = fetcher;
    this.now = now;
  }
  private async refresh() {
    const fetcher = this.fetcher;
    // Only Google's documented endpoints, never a URL from JWT claims.
    // The alternate Auth spelling encodes the service-account path segment.
    const authSource = this.url === AUTH_KEYS;
    const urls = authSource
      ? [this.url, 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken%40system.gserviceaccount.com']
      : [this.url, 'https://firebaseappcheck.googleapis.com/v1beta/jwks'];
    for (let attempt = 0; attempt < urls.length; attempt++) {
      let stage = 'fetch';
      let status = 0;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetcher(urls[attempt], {
          // Manual mode works on our pinned Workers compatibility date.
          // Non-2xx responses are rejected below; never follow redirects.
          redirect: 'manual', signal: controller.signal, headers: { Accept: 'application/json' }
        });
        status = response.status;
        if (!response.ok) throw new KeyUnavailable();
        stage = 'json';
        const jwks = object(await response.json());
        if (!Array.isArray(jwks.keys) || jwks.keys.length < 1 || jwks.keys.length > 32) throw new KeyUnavailable();
        stage = 'import';
        const result = new Map<string, CryptoKey>();
        for (const item of jwks.keys) {
          const key = object(item);
          if (key.kty !== 'RSA' || (key.alg !== undefined && key.alg !== 'RS256') ||
              (key.use !== undefined && key.use !== 'sig') ||
              typeof key.kid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(key.kid) ||
              typeof key.n !== 'string' || typeof key.e !== 'string' ||
              bytes(key.n).length < 256 || result.has(key.kid)) throw new KeyUnavailable();
          const imported = await crypto.subtle.importKey('jwk', {
            kty: 'RSA', n: key.n, e: key.e, alg: 'RS256', ext: true
          }, ALG, false, ['verify']);
          result.set(key.kid, imported);
        }
        this.keys = result;
        this.expires = this.now() + maxAge(response);
        return;
      } catch (error) {
        // Fixed categories only. Never log tokens, claims, key contents or SDK exceptions.
        const name = error instanceof Error ? error.name : '';
        const category = controller.signal.aborted ? 'timeout' :
          name === 'TypeError' ? 'type-error' : name === 'DataError' ? 'key-data' : 'unavailable';
        console.warn('[firebase-key-refresh]', { source: authSource ? 'auth' : 'app-check',
          attempt: attempt + 1, stage, status, category });
      } finally {
        clearTimeout(timer);
      }
    }
    throw new KeyUnavailable();
  }
  async get(kid: string): Promise<CryptoKey> {
    const now = this.now();
    const existing = this.keys.get(kid);
    if (existing && now < this.expires) return existing;
    if (!this.pending && now >= this.nextRefresh) {
      this.nextRefresh = now + REFRESH_COOLDOWN_MS;
      this.pending = this.refresh().catch(() => { throw new KeyUnavailable(); })
        .finally(() => { this.pending = undefined; });
    }
    if (this.pending) {
      await this.pending;
      const fresh = this.keys.get(kid);
      if (fresh) return fresh; // freshly fetched even when Cache-Control forbids reuse
      return invalid();
    }
    if (now >= this.expires) throw new KeyUnavailable();
    return invalid();
  }
}
export function createFirebaseVerifier(fetcher: typeof fetch = (input, init) => fetch(input, init), clock = Date.now) {
  const authKeys = new KeySet(AUTH_KEYS, fetcher, clock);
  const checkKeys = new KeySet(CHECK_KEYS, fetcher, clock);
  return async function authenticate(request: Request, config: FirebaseConfig): Promise<AuthResult> {
    const project = config.FIREBASE_PROJECT_NUMBER;
    const app = config.FIREBASE_ANDROID_APP_ID;
    // App ID is project-bound and must be explicitly set; no wildcard/default trust.
    if (typeof project !== 'string' || !/^\d{1,20}$/.test(project) ||
        typeof app !== 'string' || !app.startsWith('1:' + project + ':android:') ||
        !/^1:\d{1,20}:android:[a-f0-9]{1,64}$/.test(app)) {
      return { ok: false, status: 503, error: 'security_unavailable' };
    }
    try {
      const bearer = request.headers.get('authorization');
      const checkToken = request.headers.get('x-firebase-appcheck');
      if (!bearer || !/^Bearer [A-Za-z0-9_.-]+$/i.test(bearer) || !checkToken) return invalid();
      const auth = parse(bearer.slice(7), false);
      const check = parse(checkToken, true);
      const now = Math.floor(clock() / 1000);
      dates(auth.claims, now, true);
      dates(check.claims, now, false);
      const uid = auth.claims.sub;
      if (auth.claims.iss !== 'https://securetoken.google.com/' + PROJECT_ID ||
          auth.claims.aud !== PROJECT_ID || typeof uid !== 'string' || !uid || uid.length > 128 ||
          check.claims.iss !== 'https://firebaseappcheck.googleapis.com/' + project ||
          !Array.isArray(check.claims.aud) || !check.claims.aud.includes('projects/' + project) ||
          check.claims.sub !== app) return invalid();
      // Unverified claims above only reject; no authorization until both signatures pass.
      const [idKey, appKey] = await Promise.all([authKeys.get(auth.kid), checkKeys.get(check.kid)]);
      const [idValid, checkValid] = await Promise.all([
        crypto.subtle.verify(ALG.name, idKey, auth.signature, auth.data),
        crypto.subtle.verify(ALG.name, appKey, check.signature, check.data)
      ]);
      if (!idValid || !checkValid) return invalid();
      // Recheck expiry after asynchronous key retrieval.
      const finished = Math.floor(clock() / 1000);
      dates(auth.claims, finished, true);
      dates(check.claims, finished, false);
      return { ok: true, uid, appId: app };
    } catch (error) {
      return error instanceof KeyUnavailable
        ? { ok: false, status: 503, error: 'security_unavailable' }
        : { ok: false, status: 401, error: 'unauthorized' };
    }
  };
}
export const authenticateFirebaseRequest = createFirebaseVerifier();

// Future scan entry point: the callback receives only verified identity.
// Not wired to a public route in Phase 0.3.
export async function withFirebaseAuthentication(
  request: Request,
  config: FirebaseConfig,
  next: (identity: { uid: string; appId: string }) => Promise<Response>,
  verify = authenticateFirebaseRequest
): Promise<Response> {
  const result = await verify(request, config);
  if (!result.ok) {
    return Response.json({ error: result.error }, {
      status: result.status, headers: { 'Cache-Control': 'no-store' }
    });
  }
  return next({ uid: result.uid, appId: result.appId });
}

