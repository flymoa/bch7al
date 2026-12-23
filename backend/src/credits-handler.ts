import { authenticateFirebaseRequest } from './firebase-auth';
import { publicScanningEnabled, type QuotaEnv } from './quota';
import type { FirebaseConfig } from './firebase-auth';

type CreditsEnv = QuotaEnv & FirebaseConfig;
type CreditsQuota = { remaining(uid: string): Promise<{ daily: number | null; monthly: number | null } | null> };
const response = (value: object, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

export function createCreditsHandler(verify = authenticateFirebaseRequest) {
  return async (request: Request, env: CreditsEnv, quota: () => CreditsQuota): Promise<Response> => {
    if (request.method !== 'GET') return response({ error: 'method_not_allowed' }, 405);
    const auth = await verify(request, env);
    if (!auth.ok) return response({ error: auth.error }, auth.status);
    if (auth.uid !== env.PILOT_UID && !publicScanningEnabled(env)) return response({ error: 'unauthorized' }, 403);
    try {
      const credits = await quota().remaining(auth.uid);
      if (credits) return response(credits);
    } catch { /* No sensitive details in the response. */ }
    return response({ error: 'unavailable' }, 503);
  };
}
export const handleCredits = createCreditsHandler();
