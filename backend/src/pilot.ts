// Phase 0.6: single-owner pilot or explicit multi-installation mode; provider caps always apply.
// Missing values, excessive limits, or malformed configuration fail closed.
import { MODELS, type QuotaEnv } from './quota';
export type PilotConfig = QuotaEnv & {
  PILOT_UID?: string; PILOT_ENABLED?: string;
  GROQ_API_KEY?: string; GEMINI_API_KEY?: string; GEMINI_INPUT_TOKEN_UPPER_BOUND?: string;
  FIREBASE_PROJECT_NUMBER?: string; FIREBASE_ANDROID_APP_ID?: string;
};
export function pilotUid(value: string | undefined): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
function bounded(value: string | undefined, max: number): boolean {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) <= max;
}
export function pilotReady(env: PilotConfig): boolean {
  if (env.PUBLIC_SCANNING_ENABLED !== undefined && !['true', 'false'].includes(env.PUBLIC_SCANNING_ENABLED)) return false;
  if (env.PILOT_OWNER_UNLIMITED !== undefined && !['true', 'false'].includes(env.PILOT_OWNER_UNLIMITED)) return false;
  if (env.PILOT_ENABLED !== 'true' || env.SCAN_ENABLED !== 'true' || !pilotUid(env.PILOT_UID) ||
      !bounded(env.GLOBAL_DAILY_LIMIT, 5) || !bounded(env.GLOBAL_MONTHLY_LIMIT, 20) ||
      env.GLOBAL_CONCURRENT_LIMIT !== '1' || !bounded(env.GLOBAL_ADMISSIONS_PER_MINUTE, 4) ||
      !/^\d+$/.test(env.FIREBASE_PROJECT_NUMBER ?? '') ||
      !env.FIREBASE_ANDROID_APP_ID?.startsWith('1:' + env.FIREBASE_PROJECT_NUMBER + ':android:')) return false;
  if (env.SCAN_PROVIDER === 'groq') return env.GROQ_ZDR_CONFIRMED === 'true' && !!env.GROQ_API_KEY?.trim();
  if (env.SCAN_PROVIDER !== undefined && env.SCAN_PROVIDER !== 'gemini') return false;
  if (!env.GEMINI_API_KEY?.trim() || !bounded(env.GEMINI_INPUT_TOKEN_UPPER_BOUND, 30000)) return false;
  try {
    const caps = JSON.parse(env.PROVIDER_LIMITS_JSON);
    return !!caps && typeof caps === 'object' && Object.keys(caps).length === MODELS.length &&
      MODELS.every((model,i) => {
        const c = caps[model];
        return c && Number.isSafeInteger(c.rpm) && c.rpm > 0 && c.rpm <= (i===2?12:4) &&
          Number.isSafeInteger(c.rpd) && c.rpd > 0 && c.rpd <= (i===2?400:16) &&
          Number.isSafeInteger(c.tpm) && c.tpm > 0 && c.tpm <= 200000;
      });
  } catch { return false; }
}

