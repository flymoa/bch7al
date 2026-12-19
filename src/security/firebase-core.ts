// Framework-independent orchestration. Tokens live only in the request result;
// never persist them, include them in diagnostics, or log SDK exceptions.
import { classifyAppCheckError, type AppCheckDetail } from './app-check-runtime';

export type SecurityFailure = 'unsupported' | 'unavailable' | 'auth' | 'app-check' | 'timeout';
export type Failure = { ok: false; reason: SecurityFailure };
type TokenResult = { ok: true; token: string } | (Failure & { detail?: AppCheckDetail });
export type SecurityTokens = { ok: true; idToken: string; appCheckToken: string } | Failure;
export type Diagnostic = {
  auth: 'ok' | SecurityFailure;
  appCheck: 'ok' | SecurityFailure;
  appCheckDetail?: AppCheckDetail;
};

export interface SecurityAdapter<User, Check> {
  restoredUser(): Promise<User | null>;
  currentUser(): User | null;
  signIn(): Promise<User>;
  idToken(user: User, forceRefresh: boolean): Promise<string>;
  initializeCheck(): Promise<Check>;
  checkToken(check: Check, forceRefresh: boolean): Promise<string>;
}
type Flight<T> = { promise: Promise<T>; forced: boolean };

export function createSecurityService<User, Check>(load: () => Promise<SecurityAdapter<User, Check>>) {
  let adapterFlight: Promise<SecurityAdapter<User, Check>> | undefined;
  let authFlight: Promise<User> | undefined;
  let checkFlight: Promise<Check> | undefined;
  let restored = false;
  let idFlight: Flight<TokenResult> | undefined;
  let tokenFlight: Flight<TokenResult> | undefined;

  function adapter() {
    if (!adapterFlight) {
      adapterFlight = Promise.resolve().then(load).catch(() => {
        adapterFlight = undefined;
        throw new Error('unavailable');
      });
    }
    return adapterFlight;
  }

  function ensureUser(a: SecurityAdapter<User, Check>) {
    if (!authFlight) {
      authFlight = (async () => {
        if (!restored) {
          const user = await a.restoredUser();
          restored = true;
          if (user) return user;
        }
        return a.currentUser() ?? await a.signIn();
      })().finally(() => { authFlight = undefined; });
    }
    return authFlight;
  }

  function ensureCheck(a: SecurityAdapter<User, Check>) {
    if (!checkFlight) {
      checkFlight = Promise.resolve().then(() => a.initializeCheck()).catch(error => {
        checkFlight = undefined;
        throw error;
      });
    }
    return checkFlight;
  }

  async function run(kind: 'auth' | 'app-check', force: boolean): Promise<TokenResult> {
    let a: SecurityAdapter<User, Check>;
    try { a = await adapter(); } catch { return { ok: false, reason: 'unavailable' }; }
    if (kind === 'auth') {
      try {
        const token = await a.idToken(await ensureUser(a), force);
        return typeof token === 'string' && token.trim()
          ? { ok: true, token }
          : { ok: false, reason: 'auth' };
      } catch {
        return { ok: false, reason: 'auth' };
      }
    }
    let check: Check;
    try { check = await ensureCheck(a); }
    catch (error) { return { ok: false, reason: 'app-check', detail: classifyAppCheckError(error, 'setup') }; }
    try {
      const token = await a.checkToken(check, force);
      return typeof token === 'string' && token.trim()
        ? { ok: true, token }
        : { ok: false, reason: 'app-check', detail: 'empty-token' };
    } catch (error) {
      const detail = classifyAppCheckError(error, 'token');
      if (detail === 'provider-not-ready') checkFlight = undefined;
      return { ok: false, reason: 'app-check', detail };
    }
  }

  // A caller forcing refresh must not accidentally reuse a non-forced request.
  // Never start a second sign-in or token operation while the original is pending.
  function acquire(kind: 'auth' | 'app-check', force: boolean): Promise<TokenResult> {
    const active = kind === 'auth' ? idFlight : tokenFlight;
    if (active) {
      if (force && !active.forced) return active.promise.then(() => acquire(kind, true));
      return active.promise;
    }
    const promise = run(kind, force).finally(() => {
      if (kind === 'auth') idFlight = undefined;
      else tokenFlight = undefined;
    });
    const flight = { promise, forced: force };
    if (kind === 'auth') idFlight = flight;
    else tokenFlight = flight;
    return promise;
  }

  // The caller may stop waiting, but the underlying single-flight operation is
  // kept until it settles (native calls cannot be cancelled).
  function bounded(promise: Promise<TokenResult>, timeoutMs: number): Promise<TokenResult> {
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve({ ok: false, reason: 'timeout' }), timeoutMs);
      void promise.then(result => { clearTimeout(timer); resolve(result); });
    });
  }

  async function both(force: boolean, timeoutMs: number) {
    // Start App Check first; Auth is tested independently even if attestation fails.
    const [check, auth] = await Promise.all([
      bounded(acquire('app-check', force), timeoutMs),
      bounded(acquire('auth', force), timeoutMs),
    ]);
    return { auth, check };
  }

  return {
    async getTokens(forceRefresh = false, timeoutMs = 20000): Promise<SecurityTokens> {
      const { auth, check } = await both(forceRefresh, timeoutMs);
      if (!auth.ok) return { ok: false, reason: auth.reason };
      if (!check.ok) return { ok: false, reason: check.reason };
      return { ok: true, idToken: auth.token, appCheckToken: check.token };
    },
    async diagnose(forceRefresh = false, timeoutMs = 20000): Promise<Diagnostic> {
      const { auth, check } = await both(forceRefresh, timeoutMs);
      return { auth: auth.ok ? 'ok' : auth.reason, appCheck: check.ok ? 'ok' : check.reason,
        ...(!check.ok && check.detail ? { appCheckDetail: check.detail } : {}) };
    },
  };
}
