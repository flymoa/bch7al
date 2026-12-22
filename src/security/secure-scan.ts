import { getFirebaseSecurityTokens } from './firebase';
import { createCreditsTransport } from './credits-transport';
import { createScanTransport, scanEndpoint } from './scan-transport';

// Public endpoint identifier only. No key or token is embedded by Expo.
const configured = process.env.EXPO_PUBLIC_BCH7AL_SCAN_URL;
export const secureScanConfigured = !!scanEndpoint(configured);
export const secureScan = createScanTransport(configured, getFirebaseSecurityTokens);
export const getScanCredits = createCreditsTransport(configured, getFirebaseSecurityTokens);
