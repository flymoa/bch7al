// Server-side admission policy. No receipt images, content, results, or tokens stored.
export const MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'] as const;
export const GROQ_MODEL_ID = 'qwen/qwen3.8-27b';
export const GROQ_TOKEN_RESERVATION = 8000;
const GROQ_DAY_MS = 24 * 60 * 60 * 1000;
const GROQ_ATTEMPT_CAP = 24;
type Model = typeof MODELS[number] | typeof GROQ_MODEL_ID;
type Caps = { rpm: number; rpd: number; tpm: number };
export const DAILY_SCANS = 5;
export const MONTHLY_SCANS = 20;
// Current scanner has a 65s total budget, 25s per call, three formats per model.
export const LEASE_MS = 120_000;
export const CALL_BUDGET_MS = 25_000;
export const CALL_START_GRACE_MS = 5_000;
export const MAX_ATTEMPTS = 9;
const RETAIN_MS = 48 * 60 * 60 * 1000;
const MINUTE = 60_000;
export type QuotaEnv = {
  SCAN_PROVIDER?: string; GROQ_ZDR_CONFIRMED?: string;
  SCAN_ENABLED: string; GLOBAL_DAILY_LIMIT: string; GLOBAL_MONTHLY_LIMIT: string;
  GLOBAL_CONCURRENT_LIMIT: string; GLOBAL_ADMISSIONS_PER_MINUTE: string; PROVIDER_LIMITS_JSON: string;
  PILOT_ENABLED?: string; PILOT_UID?: string; PILOT_OWNER_UNLIMITED?: string; PUBLIC_SCANNING_ENABLED?: string;
};
type Config = { daily: number; monthly: number; concurrent: number; admissions: number; providers: Partial<Record<Model, Caps>> };
type SqlArg = string | number | null;
type Row = Record<string, unknown>;
export interface QuotaDb {
  query(sql: string, ...params: SqlArg[]): Row[];
  transaction<T>(fn: () => T): T;
}
type Denial = 'disabled' | 'invalid' | 'duplicate' | 'busy' | 'user_daily' | 'user_monthly' |
  'global_daily' | 'global_monthly' | 'admission_rate' | 'lease_expired' | 'attempt_limit' | 'provider_rpm' | 'provider_rpd' | 'provider_tpm' | 'attempt_in_flight';
type Rejected = { allowed: false; reason: Denial; retryAfterSeconds?: number };
export type BeginResult = Rejected | { allowed: true; lease: string; expiresAt: number };
export type AttemptResult = Rejected | { allowed: true; dailyRemaining: number | null; monthlyRemaining: number | null; attemptNumber: number; permitExpiresAt: number };
const deny = (reason: Denial): Rejected => ({ allowed: false, reason });
function positive(n: unknown): n is number { return typeof n === 'number' && Number.isSafeInteger(n) && n > 0; }
function positiveString(s: string): number {
  return /^\d+$/.test(s) && positive(Number(s)) ? Number(s) : 0;
}
function config(env: QuotaEnv): Config | null {
  if (env.SCAN_ENABLED !== 'true') return null;
  const daily = positiveString(env.GLOBAL_DAILY_LIMIT);
  const monthly = positiveString(env.GLOBAL_MONTHLY_LIMIT);
  const concurrent = positiveString(env.GLOBAL_CONCURRENT_LIMIT);
  const admissions = positiveString(env.GLOBAL_ADMISSIONS_PER_MINUTE);
  if (!daily || !monthly || !concurrent || !admissions) return null;
  if (env.SCAN_PROVIDER === 'groq') {
    if (env.GROQ_ZDR_CONFIRMED !== 'true') return null;
    return { daily, monthly, concurrent, admissions, providers: {
      [GROQ_MODEL_ID]: { rpm: 1, rpd: GROQ_ATTEMPT_CAP, tpm: GROQ_TOKEN_RESERVATION }
    } };
  }
  if (env.SCAN_PROVIDER !== undefined && env.SCAN_PROVIDER !== 'gemini') return null;
  try {
    const providers = JSON.parse(env.PROVIDER_LIMITS_JSON);
    if (!providers || typeof providers !== 'object' || Array.isArray(providers) ||
        Object.keys(providers).length !== MODELS.length ||
        !MODELS.every(m => positive(providers[m]?.rpm) && positive(providers[m]?.rpd) && positive(providers[m]?.tpm))) return null;
    return { daily, monthly, concurrent, admissions, providers };
  } catch { return null; }
}
const uuid = (value: string) => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const hash = (value: string) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export async function quotaUserKey(uid: string): Promise<string> {
  if (typeof uid !== 'string' || !uid || uid.length > 128) throw new Error('invalid_uid');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(uid))),
    b => b.toString(16).padStart(2, '0')).join('');
}
// This is evaluated inside the Durable Object using the server-configured UID.
type ScanAccessConfig = Pick<QuotaEnv, 'SCAN_ENABLED' | 'PILOT_ENABLED' | 'PILOT_UID' | 'PILOT_OWNER_UNLIMITED' | 'PUBLIC_SCANNING_ENABLED'>;
export function publicScanningEnabled(env: ScanAccessConfig): boolean {
  return env.SCAN_ENABLED === 'true' && env.PILOT_ENABLED === 'true' &&
    env.PUBLIC_SCANNING_ENABLED === 'true' && typeof env.PILOT_UID === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(env.PILOT_UID);
}
export function isUnlimitedPilot(env: ScanAccessConfig, uid: string): boolean {
  return env.SCAN_ENABLED === 'true' && env.PILOT_ENABLED === 'true' &&
    env.PILOT_OWNER_UNLIMITED === 'true' && typeof env.PILOT_UID === 'string' &&
    /^[A-Za-z0-9_-]{1,128}$/.test(env.PILOT_UID) && uid === env.PILOT_UID;
}
function utcPeriods(now: number) {
  const d = new Date(now);
  return { day: d.toISOString().slice(0, 10), month: d.toISOString().slice(0, 7) };
}
const pacificDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit'
});
export function providerDay(now: number): string {
  const parts = pacificDate.formatToParts(new Date(now));
  const get = (type: string) => parts.find(p => p.type === type)?.value;
  return get('year') + '-' + get('month') + '-' + get('day');
}
export class QuotaPolicy {
  private db: QuotaDb;
  private settings: Config | null;
  private clock: () => number;
  constructor(db: QuotaDb, env: QuotaEnv, clock = Date.now) {
    this.db = db;
    this.settings = config(env);
    this.clock = clock;
    db.transaction(() => {
      db.query('CREATE TABLE IF NOT EXISTS scan_counts (scope TEXT NOT NULL, period TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(scope, period))');
      db.query('CREATE INDEX IF NOT EXISTS scan_counts_period ON scan_counts(period)');
      db.query('CREATE TABLE IF NOT EXISTS scan_requests (uid TEXT NOT NULL, request_id TEXT NOT NULL, lease TEXT NOT NULL, lease_until INTEGER NOT NULL, retain_until INTEGER NOT NULL, finished INTEGER NOT NULL DEFAULT 0, charged INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, attempt_open INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid, request_id))');
      db.query('CREATE INDEX IF NOT EXISTS scan_requests_active ON scan_requests(finished, lease_until)');
      db.query('CREATE INDEX IF NOT EXISTS scan_requests_retention ON scan_requests(retain_until)');
      db.query('CREATE TABLE IF NOT EXISTS scan_charge_periods (uid TEXT NOT NULL, request_id TEXT NOT NULL, day TEXT NOT NULL, month TEXT NOT NULL, retain_until INTEGER NOT NULL, PRIMARY KEY(uid, request_id))');
      db.query('CREATE INDEX IF NOT EXISTS scan_charge_periods_retention ON scan_charge_periods(retain_until)');
      db.query('CREATE TABLE IF NOT EXISTS provider_counts (model TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(model, day))');
      db.query('CREATE INDEX IF NOT EXISTS provider_counts_day ON provider_counts(day)');
      db.query('CREATE TABLE IF NOT EXISTS quota_events (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, model TEXT NOT NULL, at INTEGER NOT NULL, tokens INTEGER NOT NULL DEFAULT 0)');
      db.query('CREATE INDEX IF NOT EXISTS quota_events_window ON quota_events(kind, model, at)');
      db.query('CREATE INDEX IF NOT EXISTS quota_events_at ON quota_events(at)');
    });
  }
  private count(sql: string, ...params: SqlArg[]): number {
    return Number(this.db.query(sql, ...params)[0]?.count ?? 0);
  }
  private usage(uid: string, now: number) {
    const { day, month } = utcPeriods(now);
    const read = (scope: string, period: string) => this.count('SELECT count FROM scan_counts WHERE scope=? AND period=?', scope, period);
    return { day, month, ud: read('u:' + uid, day), um: read('u:' + uid, month), gd: read('global', day), gm: read('global', month) };
  }
  remaining(uid: string, unlimited = false) {
    if (!this.settings) return null;
    const usage = this.usage(uid, this.clock());
    return { daily: unlimited ? null : Math.max(0, DAILY_SCANS - usage.ud), monthly: unlimited ? null : Math.max(0, MONTHLY_SCANS - usage.um), dailyUsed: usage.ud, monthlyUsed: usage.um };
  }
  private limit(u: ReturnType<QuotaPolicy['usage']>, c: Config, unlimited: boolean, publicMode: boolean): Rejected | null {
    if (unlimited) return null;
    if (u.ud >= DAILY_SCANS) return deny('user_daily');
    if (u.um >= MONTHLY_SCANS) return deny('user_monthly');
    // In multi-installation mode, each UID has its own logical allowance.
    // Shared provider and admission caps always apply, including to the owner.
    if (publicMode) return null;
    if (u.gd >= c.daily) return deny('global_daily');
    if (u.gm >= c.monthly) return deny('global_monthly');
    return null;
  }
  private eventCount(kind: string, model: string, now: number) {
    return this.count('SELECT COUNT(*) AS count FROM quota_events WHERE kind=? AND model=? AND at>?', kind, model, now - MINUTE);
  }
  // Calculate cooldown from the actual rolling window. A rejected Groq retry
  // must not create an admission record or extend the wait.
  private retrySeconds(kind: string, model: string, now: number, cap: number): number {
    const events = this.db.query('SELECT at FROM quota_events WHERE kind=? AND model=? AND at>? ORDER BY at DESC LIMIT ?', kind, model, now - MINUTE, cap);
    const oldest = Number(events.at(-1)?.at ?? now);
    return Math.min(60, Math.max(1, Math.ceil((oldest + MINUTE - now) / 1000)));
  }
  begin(uid: string, requestId: string, unlimited = false, publicMode = false): BeginResult {
    const c = this.settings;
    if (!c) return deny('disabled');
    if (!hash(uid) || !uuid(requestId)) return deny('invalid');
    requestId = requestId.toLowerCase();
    return this.db.transaction(() => {
      const now = this.clock();
      if (this.db.query('SELECT 1 FROM scan_requests WHERE uid=? AND request_id=?', uid, requestId).length) return deny('duplicate');
      if (this.db.query('SELECT 1 FROM scan_requests WHERE uid=? AND finished=0 AND lease_until>? LIMIT 1', uid, now).length) return deny('busy');
      const limit = this.limit(this.usage(uid, now), c, unlimited, publicMode);
      if (limit) return limit;
      if (this.count('SELECT COUNT(*) AS count FROM scan_requests WHERE finished=0 AND lease_until>?', now) >= c.concurrent) return deny('busy');
      if (c.providers[GROQ_MODEL_ID]) {
        const providerBlocked = this.eventCount('provider', GROQ_MODEL_ID, now) >= 1;
        const admissionBlocked = this.eventCount('admission', '', now) >= c.admissions;
        if (providerBlocked || admissionBlocked) return {
          allowed: false, reason: providerBlocked ? 'provider_rpm' : 'admission_rate',
          retryAfterSeconds: Math.max(
            providerBlocked ? this.retrySeconds('provider', GROQ_MODEL_ID, now, 1) : 0,
            admissionBlocked ? this.retrySeconds('admission', '', now, c.admissions) : 0)
        };
      }
      if (this.eventCount('admission', '', now) >= c.admissions) return deny('admission_rate');
      const lease = crypto.randomUUID();
      const expiresAt = now + LEASE_MS;
      this.db.query('INSERT INTO scan_requests(uid, request_id, lease, lease_until, retain_until) VALUES (?,?,?,?,?)',
        uid, requestId, lease, expiresAt, now + RETAIN_MS);
      this.db.query("INSERT INTO quota_events(kind,model,at) VALUES ('admission','',?)", now);
      return { allowed: true, lease, expiresAt };
    });
  }
  reserveAttempt(uid: string, requestId: string, lease: string, ordinal: number, model: string, inputTokenUpperBound: number, unlimited = false, publicMode = false): AttemptResult {
    const c = this.settings;
    if (!c) return deny('disabled');
    if (!hash(uid) || !uuid(requestId) || !uuid(lease) || !Number.isSafeInteger(ordinal) ||
        ordinal < 1 || !positive(inputTokenUpperBound) || !Object.hasOwn(c.providers, model)) return deny('invalid');
    if (ordinal > MAX_ATTEMPTS) return deny('attempt_limit');
    return this.db.transaction(() => {
      const now = this.clock();
      const row = this.db.query('SELECT lease, lease_until, finished, charged, attempts, attempt_open FROM scan_requests WHERE uid=? AND request_id=?',
        uid, requestId.toLowerCase())[0];
      if (!row || row.lease !== lease || row.finished !== 0 || Number(row.lease_until) - now < CALL_BUDGET_MS + CALL_START_GRACE_MS) return deny('lease_expired');
      if (ordinal <= Number(row.attempts)) return deny('duplicate');
      if (ordinal !== Number(row.attempts) + 1) return deny('invalid');
      if (row.attempt_open !== 0) return deny('attempt_in_flight');
      const u = this.usage(uid, now);
      if (row.charged === 0) {
        const limit = this.limit(u, c, unlimited, publicMode);
        if (limit) return limit;
      }
      const cap = c.providers[model as Model];
      if (!cap) return deny('invalid');
      if (model === GROQ_MODEL_ID) {
        if (inputTokenUpperBound !== GROQ_TOKEN_RESERVATION) return deny('invalid');
        // A rolling 24-hour attempt cap is stricter than a fixed daily reset.
        if (this.count("SELECT COUNT(*) AS count FROM quota_events WHERE kind='provider' AND model=? AND at>?", model, now - GROQ_DAY_MS) >= GROQ_ATTEMPT_CAP)
          return deny('provider_rpd');
      }
      if (this.eventCount('provider', model, now) >= cap.rpm) return deny('provider_rpm');
      const usedTokens = this.count("SELECT COALESCE(SUM(tokens),0) AS count FROM quota_events WHERE kind='provider' AND model=? AND at>?", model, now - MINUTE);
      if (inputTokenUpperBound > cap.tpm - usedTokens) return deny('provider_tpm');
      const day = providerDay(now);
      if (this.count('SELECT count FROM provider_counts WHERE model=? AND day=?', model, day) >= cap.rpd) return deny('provider_rpd');
      // Count logical scans once, only when first provider authorization succeeds.
      if (row.charged === 0) {
        this.db.query('INSERT INTO scan_charge_periods(uid,request_id,day,month,retain_until) VALUES (?,?,?,?,?)', uid, requestId.toLowerCase(), u.day, u.month, now + RETAIN_MS);
        for (const scope of ['u:' + uid, 'global']) for (const period of [u.day, u.month]) {
          this.db.query('INSERT INTO scan_counts(scope,period,count) VALUES (?,?,1) ON CONFLICT(scope,period) DO UPDATE SET count=count+1', scope, period);
        }
      }
      this.db.query('INSERT INTO provider_counts(model,day,count) VALUES (?,?,1) ON CONFLICT(model,day) DO UPDATE SET count=count+1', model, day);
      this.db.query("INSERT INTO quota_events(kind,model,at,tokens) VALUES ('provider',?,?,?)", model, now, inputTokenUpperBound);
      this.db.query('UPDATE scan_requests SET charged=1, attempts=?, attempt_open=1 WHERE uid=? AND request_id=?', ordinal, uid, requestId.toLowerCase());
      const charge = row.charged === 0 ? 1 : 0;
      return { allowed: true, dailyRemaining: unlimited ? null : Math.max(0, DAILY_SCANS - u.ud - charge),
        monthlyRemaining: unlimited ? null : Math.max(0, MONTHLY_SCANS - u.um - charge), attemptNumber: ordinal, permitExpiresAt: now + CALL_START_GRACE_MS };
    });
  }
  settleAttempt(uid: string, requestId: string, lease: string, ordinal: number): boolean {
    if (!hash(uid) || !uuid(requestId) || !uuid(lease) || !Number.isSafeInteger(ordinal) || ordinal < 1) return false;
    return this.db.transaction(() => {
      const row = this.db.query('SELECT lease, finished, attempts, attempt_open FROM scan_requests WHERE uid=? AND request_id=?',
        uid, requestId.toLowerCase())[0];
      if (!row || row.lease !== lease || row.finished !== 0 || row.attempts !== ordinal) return false;
      // Idempotent settlement of the latest permit, no refund even on timeout.
      this.db.query('UPDATE scan_requests SET attempt_open=0 WHERE uid=? AND request_id=?', uid, requestId.toLowerCase());
      return true;
    });
  }
  finish(uid: string, requestId: string, lease: string, refundConfirmedFailure = false): boolean {
    if (!hash(uid) || !uuid(requestId) || !uuid(lease)) return false;
    return this.db.transaction(() => {
      const row = this.db.query('SELECT lease, finished, attempt_open FROM scan_requests WHERE uid=? AND request_id=?', uid, requestId.toLowerCase())[0];
      if (!row || row.lease !== lease || row.attempt_open !== 0) return false;
      if (row.finished === 1) return true;
      // Only the trusted handler can request a refund after exclusively definite provider errors.
      // Provider permits and anti-abuse events are never refunded.
      if (refundConfirmedFailure) {
        const periods = this.db.query('SELECT day, month FROM scan_charge_periods WHERE uid=? AND request_id=?', uid, requestId.toLowerCase())[0];
        if (periods && typeof periods.day === 'string' && typeof periods.month === 'string') {
          for (const scope of ['u:' + uid, 'global']) for (const period of [periods.day, periods.month]) {
            this.db.query('UPDATE scan_counts SET count=MAX(0,count-1) WHERE scope=? AND period=?', scope, period);
          }
        }
      }
      this.db.query('DELETE FROM scan_charge_periods WHERE uid=? AND request_id=?', uid, requestId.toLowerCase());
      this.db.query('UPDATE scan_requests SET finished=1 WHERE uid=? AND request_id=?', uid, requestId.toLowerCase());
      return true;
    });
  }
  cleanup(): { more: boolean; hasData: boolean } {
    return this.db.transaction(() => {
      const now = this.clock();
      const { day, month } = utcPeriods(now);
      // Bounded batches, indexed expiry predicates; keep active periods and replay records.
      const rules: [string, string, SqlArg[]][] = [
        ['quota_events', 'at<=? AND (model<>? OR at<=?)', [now - MINUTE, GROQ_MODEL_ID, now - GROQ_DAY_MS]],
        ['scan_requests', 'retain_until<=?', [now]],
        ['scan_charge_periods', 'retain_until<=?', [now]],
        ['scan_counts', 'period<? AND length(period)=10', [day]],
        ['scan_counts', 'period<? AND length(period)=7', [month]],
        ['provider_counts', 'day<?', [providerDay(now)]]
      ];
      let more = false;
      for (const [table, where, args] of rules) {
        const ids = this.db.query('SELECT rowid FROM ' + table + ' WHERE ' + where + ' LIMIT 501', ...args);
        if (ids.length > 500) more = true;
        // All SQL identifiers are constants above; rowid/values bound.
        this.db.query('DELETE FROM ' + table + ' WHERE rowid IN (SELECT rowid FROM ' + table + ' WHERE ' + where + ' LIMIT 500)', ...args);
      }
      const hasData = ['quota_events','scan_requests','scan_charge_periods','scan_counts','provider_counts'].some(t => this.db.query('SELECT 1 FROM ' + t + ' LIMIT 1').length > 0);
      return { more, hasData };
    });
  }
}

