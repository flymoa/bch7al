import { useState } from 'react';
import { Text } from 'react-native';
import { Button, t } from '@/components/ui';
import type { Diagnostic } from '@/security/firebase-core';

const labels = {
  ok: 'OK — jeton obtenu',
  unsupported: 'Plateforme non prise en charge',
  unavailable: 'Firebase indisponible ou non configuré',
  auth: 'Échec authentification / réseau',
  'app-check': 'Échec Play Integrity / réseau',
  timeout: 'Délai dépassé — réessayer',
};

export function FirebaseSecurityDiagnostic() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Diagnostic | null>(null);

  const run = async (force: boolean) => {
    if (!__DEV__ || busy) return;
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

  if (!__DEV__) return null;
  return <>
    <Text style={t.meta}>Test local uniquement. Aucun ticket ni jeton affiché.</Text>
    <Button label={busy ? 'Vérification…' : 'Tester Firebase'} onPress={() => run(false)} disabled={busy} />
    <Button label="Forcer le renouvellement" kind="outline" onPress={() => run(true)} disabled={busy} />
    {status ? <Text style={t.body} accessibilityLiveRegion="polite">
      Auth : {labels[status.auth]}{'\n'}App Check : {labels[status.appCheck]}
    </Text> : null}
  </>;
}
