import type { SecurityTokens } from './firebase-core';
import { scanEndpoint } from './scan-transport';

export type CreditsFailure = 'configuration' | 'unsupported' | 'security' | 'access' | 'connection' | 'service';
export class CreditsError extends Error {
  constructor(public reason: CreditsFailure) { super(reason); }
}

export function createCreditsTransport(configured: string | undefined, tokens: (force: boolean) => Promise<SecurityTokens>,
    fetcher: typeof fetch = (input, init) => fetch(input, init)) {
  return async (): Promise<{ daily: number | null; monthly: number | null }> => {
    const endpoint = scanEndpoint(configured);
    if (!endpoint) throw new CreditsError('configuration');
    const url = endpoint.replace(/\/scan$/, '/scan-credits');
    for (const force of [false, true]) {
      let auth: SecurityTokens;
      try { auth = await tokens(force); } catch { throw new CreditsError('security'); }
      if (!auth.ok) throw new CreditsError(auth.reason === 'unsupported' ? 'unsupported' : 'security');
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        let res: Response;
        try {
          res = await fetcher(url, { method: 'GET', redirect: 'error', signal: controller.signal,
            headers: { Authorization: 'Bearer ' + auth.idToken, 'X-Firebase-AppCheck': auth.appCheckToken } });
        } catch { throw new CreditsError('connection'); }
        if (res.url && res.url !== url) throw new CreditsError('service');
        if (res.status === 401 && !force) continue;
        if (res.status === 401 || res.status === 403) throw new CreditsError('access');
        if (!res.ok) throw new CreditsError('service');
        let data: { daily?: unknown; monthly?: unknown };
        try { data = await res.json(); } catch { throw new CreditsError('service'); }
        const valid = (x: unknown): x is number | null => x === null || (typeof x === 'number' && Number.isInteger(x) && x >= 0);
        if (!data || !valid(data.daily) || !valid(data.monthly) || (data.daily === null) !== (data.monthly === null)) throw new CreditsError('service');
        return { daily: data.daily, monthly: data.monthly };
      } finally { clearTimeout(timeout); }
    }
    throw new CreditsError('access');
  };
}
