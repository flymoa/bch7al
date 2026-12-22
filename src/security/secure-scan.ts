import { getFirebaseSecurityTokens } from './firebase';
import { createScanTransport, scanEndpoint } from './scan-transport';

// Public endpoint identifier only. No key or token is embedded by Expo.
const configured = process.env.EXPO_PUBLIC_BCH7AL_SCAN_URL;
export const secureScanConfigured = !!scanEndpoint(configured);
export const secureScan = createScanTransport(configured, getFirebaseSecurityTokens);

export async function getScanCredits(): Promise<{ daily: number | null; monthly: number | null }> {
  const endpoint = scanEndpoint(configured);
  if (!endpoint) throw new Error('unavailable');
  const auth = await getFirebaseSecurityTokens(false);
  if (!auth.ok) throw new Error('unavailable');
  const url = endpoint.replace(/\/scan$/, '/scan-credits');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'error', signal: controller.signal,
      headers: { Authorization: 'Bearer ' + auth.idToken, 'X-Firebase-AppCheck': auth.appCheckToken } });
    if (!res.ok || (res.url && res.url !== url)) throw new Error('unavailable');
    const data = await res.json();
    const valid = (x: unknown) => x === null || (typeof x === 'number' && Number.isInteger(x) && x >= 0);
    if (!data || !valid(data.daily) || !valid(data.monthly)) throw new Error('unavailable');
    return { daily: data.daily, monthly: data.monthly };
  } finally { clearTimeout(timeout); }
}
