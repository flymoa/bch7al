import { DurableObject } from "cloudflare:workers";

interface Env {
  FIREBASE_PROJECT_NUMBER: string;
  FIREBASE_ANDROID_APP_ID: string;
  SCAN_QUOTA: DurableObjectNamespace<ScanQuota>;
  SCAN_ENABLED: string;
  GLOBAL_DAILY_LIMIT: string;
  GLOBAL_MONTHLY_LIMIT: string;
}
type Counter = { day: string; month: string; daily: number; monthly: number };
function increment(old: Counter | undefined, day: string, month: string): Counter {
  return { day, month, daily: (old?.day === day ? old.daily : 0) + 1,
    monthly: (old?.month === month ? old.monthly : 0) + 1 };
}
// Internal RPC only. No public route calls this until scan admission and provider budgets are implemented.
export class ScanQuota extends DurableObject<Env> {
  async reserve(uid: string) {
    const daily = Number(this.env.GLOBAL_DAILY_LIMIT);
    const monthly = Number(this.env.GLOBAL_MONTHLY_LIMIT);
    if (!uid || uid.length > 128 || !Number.isSafeInteger(daily) || daily <= 0 ||
        !Number.isSafeInteger(monthly) || monthly <= 0) return { allowed: false };
    const day = new Date().toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    return this.ctx.storage.transaction(async tx => {
      const userKey = "user:" + uid;
      const user = increment(await tx.get<Counter>(userKey), day, month);
      const global = increment(await tx.get<Counter>("global"), day, month);
      if (user.daily > 5 || user.monthly > 20 || global.daily > daily || global.monthly > monthly)
        return { allowed: false };
      await tx.put(userKey, user);
      await tx.put("global", global);
      return { allowed: true, dailyRemaining: 5 - user.daily, monthlyRemaining: 20 - user.monthly };
    });
  }
}
export default {
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/health")
      return Response.json({ status: "ok", scanning: false }, { headers: { "Cache-Control": "no-store" } });
    if (path === "/scan") return Response.json({ error: "scanner_disabled" }, { status: 503 });
    return Response.json({ error: "not_found" }, { status: 404 });
  }
};

