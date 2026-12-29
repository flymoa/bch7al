import { getPref, setPref, type Db } from '../db';

// Increment when the disclosure or processing purposes change.
export const consentVersion = '2';
const key = 'onlineScanConsent';
export const disclosure = 'Pour lire tes achats, bch7al? envoie la photo du ticket via Cloudflare à Google Gemini. Firebase utilise un identifiant anonyme et vérifie l’application pour protéger le service et compter tes scans. Le service gratuit utilise les images pour améliorer ses produits. Des personnes peuvent les examiner. Test réservé aux adultes avec des tickets fictifs sans données personnelles, sensibles ou confidentielles. Tu peux retirer ton accord dans Réglages.';

export async function hasConsent(db: Db) {
  return (await getPref(db, key)) === consentVersion;
}

export function saveConsent(db: Db, allowed: boolean) {
  return setPref(db, key, allowed ? consentVersion : '');
}

export async function authorizeScan(db: Db, ask: () => Promise<boolean>) {
  if (await hasConsent(db)) return true;
  if (!await ask()) return false;
  await saveConsent(db, true);
  return true;
}

export async function requireConsent(db: Db) {
  if (!await hasConsent(db)) throw new Error('Lecture en ligne désactivée.');
}
