import { useState } from 'react';
import { Text } from 'react-native';
import { Button, t } from '@/components/ui';
import type { AppCheckDetail } from '@/security/app-check-runtime';
import type { Diagnostic } from '@/security/firebase-core';

// Explicitly enabled only in the Phase 0.2 internal standalone test build.
// This is a public build switch, not a secret or an authorization control.
export const firebaseDiagnosticEnabled = __DEV__ || process.env.EXPO_PUBLIC_BCH7AL_RUNTIME_DIAGNOSTICS === 'true';

const labels = {
  ok: 'OK — jeton obtenu',
  unsupported: 'Plateforme non prise en charge',
  unavailable: 'Firebase indisponible ou non configuré',
  auth: 'Échec authentification / réseau',
  'app-check': 'Échec Play Integrity / réseau',
  timeout: 'Délai dépassé — réessayer',
};

const details: Record<AppCheckDetail, string> = {
  'provider-not-ready': 'Fournisseur natif non prêt',
  'provider-setup': 'Configuration native impossible',
  'api-key-blocked': 'Clé Firebase refusée par API',
  'api-disabled': 'API Google désactivée / non autorisée',
  'attestation-rejected': 'Attestation refusée par Google',
  'permission-denied': 'Accès API refusé',
  'rate-limited': 'Quota ou délai de nouvelle tentative',
  network: 'Connexion réseau impossible',
  'play-integrity-error': 'Erreur du service Play Integrity',
  'empty-token': 'Aucun jeton retourné',
  'token-exchange': 'Échec de réception du jeton',
};

export function FirebaseSecurityDiagnostic() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Diagnostic | null>(null);

  const run = async (force: boolean) => {
    if (!firebaseDiagnosticEnabled || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const { diagnoseFirebaseSecurity } = await import('@/security/firebase');
      setStatus(await diagnoseFirebaseSecurity(force));
    } catch {
      setStatus({ auth: 'unavailable', appCheck: 'unavailable' });
    } finally {
      setBusy(false);
    }
  };

  if (!firebaseDiagnosticEnabled) return null;
  return <>
    <Text style={t.meta}>Test local uniquement. Aucun ticket ni jeton affiché.</Text>
    <Button label={busy ? 'Vérification…' : 'Tester Firebase'} onPress={() => run(false)} disabled={busy} />
    <Button label="Forcer le renouvellement" kind="outline" onPress={() => run(true)} disabled={busy} />
    {status ? <Text style={t.body} accessibilityLiveRegion="polite">
      Auth : {labels[status.auth]}{'\n'}App Check : {labels[status.appCheck]}
      {status.appCheckDetail ? `\nDétail : ${details[status.appCheckDetail]} (${status.appCheckDetail})` : ''}
    </Text> : null}
  </>;
}
