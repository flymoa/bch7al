import { DurableObject } from "cloudflare:workers";
import { pilotReady } from "./pilot";
import { handleSecureScan } from "./scan-handler";
import { handleCredits } from "./credits-handler";
import { QuotaPolicy, quotaUserKey, isUnlimitedPilot, publicScanningEnabled, type QuotaEnv } from "./quota";

interface Env extends QuotaEnv {
  PILOT_ENABLED?: string;
  PILOT_UID?: string;
  GROQ_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GEMINI_INPUT_TOKEN_UPPER_BOUND: string;
  FIREBASE_PROJECT_NUMBER: string;
  FIREBASE_ANDROID_APP_ID: string;
  SCAN_QUOTA: DurableObjectNamespace<ScanQuota>;
}
// Every future scan must use exactly this single object. Never shard by UID.
// The owner is always explicitly configured; multi-installation access is opt-in.
const QUOTA_OBJECT_NAME = "global-v1";
const CLEANUP_INTERVAL = 24 * 60 * 60 * 1000;
export class ScanQuota extends DurableObject<Env> {
  private policy: QuotaPolicy;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    if (ctx.id.toString() !== env.SCAN_QUOTA.idFromName(QUOTA_OBJECT_NAME).toString()) {
      throw new Error("invalid_quota_object");
    }
    // Synchronous migrations complete before the constructor returns.
    this.policy = new QuotaPolicy({
      query: (statement, ...params) => this.ctx.storage.sql.exec(statement, ...params).toArray(),
      transaction: fn => this.ctx.storage.transactionSync(fn)
    }, env);
  }
  // Internal RPC only: UID comes from the verified Firebase authorization gate.
  async beginScan(uid: string, requestId: string) {
    const result = this.policy.begin(await quotaUserKey(uid), requestId, isUnlimitedPilot(this.env, uid), publicScanningEnabled(this.env));
    if (result.allowed && await this.ctx.storage.getAlarm() === null) {
      await this.ctx.storage.setAlarm(Date.now() + CLEANUP_INTERVAL);
    }
    return result;
  }
  async reserveProviderAttempt(uid: string, requestId: string, lease: string, ordinal: number,
      model: string, inputTokenUpperBound: number) {
    return this.policy.reserveAttempt(await quotaUserKey(uid), requestId, lease, ordinal, model, inputTokenUpperBound, isUnlimitedPilot(this.env, uid), publicScanningEnabled(this.env));
  }
  async settleProviderAttempt(uid: string, requestId: string, lease: string, ordinal: number) {
    return this.policy.settleAttempt(await quotaUserKey(uid), requestId, lease, ordinal);
  }
  async finishScan(uid: string, requestId: string, lease: string, refundConfirmedFailure = false) {
    return this.policy.finish(await quotaUserKey(uid), requestId, lease, refundConfirmedFailure);
  }
  async remaining(uid: string) {
    return this.policy.remaining(await quotaUserKey(uid), isUnlimitedPilot(this.env, uid));
  }
  async alarm() {
    const { more, hasData } = this.policy.cleanup();
    if (more || hasData) await this.ctx.storage.setAlarm(Date.now() + (more ? 60_000 : CLEANUP_INTERVAL));
  }
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/health")
      return Response.json({ status: "ok", scanning: pilotReady(env) }, { headers: { "Cache-Control": "no-store" } });
    if (path === "/scan-credits") {
      if (!pilotReady(env)) return Response.json({ error: 'scanner_disabled' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
      return handleCredits(request, env, () => env.SCAN_QUOTA.getByName(QUOTA_OBJECT_NAME));
    }
    // Default configuration is closed; an explicitly configured pilot or opt-in multi-installation mode is required.
    if (path === "/scan") {
      if (!pilotReady(env)) return Response.json({ error: "scanner_disabled" }, { status: 503, headers: { "Cache-Control": "no-store" } });
      return handleSecureScan(request, env, () => env.SCAN_QUOTA.getByName(QUOTA_OBJECT_NAME));
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  }
};


