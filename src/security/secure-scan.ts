import type { Db } from '../db';
import { requireConsent } from './consent';
import { getFirebaseSecurityTokens } from './firebase';
import { createScanTransport, scanEndpoint } from './scan-transport';

// Public endpoint identifier only. No key or token is embedded by Expo.
export const privateScan = process.env.EXPO_PUBLIC_BCH7AL_SCANNER === 'private-gemini';
const configured = privateScan ? process.env.EXPO_PUBLIC_BCH7AL_SCAN_URL : undefined;
export const secureScanConfigured = !!scanEndpoint(configured);
export async function secureScan(db: Db, image: string, requestId: string, preferred?: string | null) {
  const send = createScanTransport(configured, async force => {
    await requireConsent(db);
    return getFirebaseSecurityTokens(force);
  }, async (url, init) => {
    // The user may withdraw while a picker or token refresh is in progress.
    await requireConsent(db);
    return fetch(url, init);
  });
  return send(image, requestId, preferred);
}

export type ScanCredits = { daily: number | null; monthly: number | null; dailyUsed?: number; monthlyUsed?: number };
export async function getScanCredits(db: Db): Promise<ScanCredits> {
  const endpoint = scanEndpoint(configured);
  if (!endpoint) throw new Error('unavailable');
  await requireConsent(db);
  const auth = await getFirebaseSecurityTokens(false);
  if (!auth.ok) throw new Error('unavailable');
  await requireConsent(db);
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
    const validUsed = (x: unknown) => x === undefined || (typeof x === 'number' && Number.isInteger(x) && x >= 0);
    if (!validUsed(data.dailyUsed) || !validUsed(data.monthlyUsed)) throw new Error('unavailable');
    return { daily: data.daily, monthly: data.monthly, dailyUsed: data.dailyUsed, monthlyUsed: data.monthlyUsed };
  } finally { clearTimeout(timeout); }
}
