// Android RNFirebase 27.2.0 bridge contract. Do not expose native exception
// strings: they may contain identifiers or request details.
export interface PlayIntegrityBridge {
  configureProvider(appName: string, provider: 'playIntegrity', debugToken: null): Promise<void>;
  setTokenAutoRefreshEnabled(appName: string, enabled: boolean): void;
  getToken(appName: string, forceRefresh: boolean): Promise<{ token: string }>;
}

export async function initializePlayIntegrity(bridge: PlayIntegrityBridge, appName: string) {
  // Unlike the modular initializeAppCheck() wrapper in 27.2.0, this awaits
  // the exact native setup promise and propagates failure to single-flight.
  await bridge.configureProvider(appName, 'playIntegrity', null);
  bridge.setTokenAutoRefreshEnabled(appName, true);
  return { getToken: async (force: boolean) => (await bridge.getToken(appName, force)).token };
}

export type AppCheckDetail =
  | 'provider-not-ready' | 'provider-setup' | 'api-key-blocked'
  | 'api-disabled' | 'attestation-rejected' | 'permission-denied'
  | 'rate-limited' | 'network' | 'play-integrity-error' | 'empty-token' | 'token-exchange';

export function classifyAppCheckError(error: unknown, stage: 'setup' | 'token'): AppCheckDetail {
  // Match fixed patterns locally; never return or log the raw text.
  const e = error as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code.toLowerCase() : '';
  const message = typeof e?.message === 'string' ? e.message.toLowerCase() : '';
  const value = code + ' ' + message;
  if (/provider.not.ready|provider is not ready/.test(value)) return 'provider-not-ready';
  if (/api_key_service_blocked|api_key_invalid|api key not valid|api key.*blocked|requests to this api.*blocked/.test(value)) return 'api-key-blocked';
  if (/service_disabled|api.*not (?:been )?enabled|api.*disabled|has not been used in project/.test(value)) return 'api-disabled';
  if (/app attestation failed|attestation.*(?:failed|rejected)|app not registered|app.*not found/.test(value)) return 'attestation-rejected';
  if (/too many (?:requests|attempts)|resource_exhausted|\b429\b|throttl/.test(value)) return 'rate-limited';
  if (/permission_denied|forbidden|\b403\b|\b401\b/.test(value)) return 'permission-denied';
  if (/network|unable to resolve host|sockettimeout|connection.*(?:failed|refused)|timed? ?out/.test(value)) return 'network';
  if (/integrity api error|integrityserviceexception|integrity service|play store not found|play services not found/.test(value)) return 'play-integrity-error';
  return stage === 'setup' ? 'provider-setup' : 'token-exchange';
}
