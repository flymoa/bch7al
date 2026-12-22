// Réglages: backup first (data lives only on this phone), then budget, Gemini, appearance.
import Constants from 'expo-constants';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { useFocusEffect } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Alert } from '@/alert';
import { Mark } from '@/components/brand';
import { FirebaseSecurityDiagnostic, firebaseDiagnosticEnabled } from '@/components/firebase-security-diagnostic';
import { Icon, type IconName } from '@/components/icon';
import { Button, Field, Pill, Screen, TopBar, t } from '@/components/ui';
import { counts, exportCsv, getPref, importCsv, schemaInfo, setPref as savePref } from '@/db';
import { getScanCredits } from '@/security/secure-scan';
import { CreditsError, type CreditsFailure } from '@/security/credits-transport';
import { mergeCheckpointFile } from '@/merge-backup';
import { longDate, money, parseNumber, plural, todayIso } from '@/format';
import { useSQLiteContext } from '@/sqlite';
import { colors, sheet, text, useTheme } from '@/theme';
import { radius, size, space } from '@/tokens';

function Section({ icon, title, children }: { icon: IconName; title: string; children: ReactNode }) {
  return (
    <View style={st.card}>
      <View style={st.cardHead}>
        <Icon name={icon} color={colors.primary} />
        <Text style={st.title} accessibilityRole="header">{title}</Text>
      </View>
      {children}
    </View>
  );
}

function ScanBalance({ label, value, loading }: { label: string; value: number | null | undefined; loading: boolean }) {
  const display = value === undefined ? '—' : value === null ? '∞' : String(value);
  const description = value === undefined ? (loading ? 'chargement' : 'indisponible') : value === null ? 'sans limite personnelle' : `${value} scans restants`;
  return (
    <View style={st.balanceCard} accessible accessibilityLabel={`${label} : ${description}`}>
      <Text style={st.balanceLabel}>{label}</Text>
      <Text style={st.balanceNumber} adjustsFontSizeToFit numberOfLines={1}>{display}</Text>
      <Text style={st.balanceCaption}>{value === null ? 'sans limite personnelle' : 'scans restants'}</Text>
    </View>
  );
}

export default function Settings() {
  const { pref, setPref, scheme } = useTheme();
  const db = useSQLiteContext();
  const [stats, setStats] = useState({ trips: 0, products: 0, items: 0 });
  const [busy, setBusy] = useState(false);
  const [restoreProgress, setRestoreProgress] = useState<string | null>(null);
  const [budget, setBudget] = useState('');
  const [budgetSaved, setBudgetSaved] = useState<string | null>(null);
  const [budgetError, setBudgetError] = useState('');
  const [diagnosticOpen, setDiagnosticOpen] = useState(false);
  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const [hasMergeBackup, setHasMergeBackup] = useState(false);
  const [schema, setSchema] = useState<{ version: number; ok: boolean } | null>(null);
  const [credits, setCredits] = useState<{ daily: number | null; monthly: number | null } | null>(null);
  const [creditsError, setCreditsError] = useState<CreditsFailure | null>(null);
  const [creditsLoading, setCreditsLoading] = useState(true);
  const [creditsAttempt, setCreditsAttempt] = useState(0);

  const readBudget = useCallback(() => getPref(db, 'budget').then((v) => {
    const txt = v ? money(Number(v)).replace(',00', '') : '';
    setBudget(txt);
    setBudgetSaved(txt);
    setBudgetError('');
  }).catch(() => {
    setBudgetSaved(null);
    setBudgetError("Impossible de charger le budget. Réessaie.");
  }), [db]);
  useEffect(() => { void readBudget(); }, [readBudget]);

  const saveBudget = async () => {
    if (busy || budgetSaved === null) return;
    const clean = budget.trim();
    const v = clean ? parseNumber(clean) : null;
    if (v !== null && (!Number.isFinite(v) || v <= 0)) {
      setBudgetError('Écris un montant positif, par exemple 2000, ou laisse vide.');
      return;
    }
    setBusy(true);
    setBudgetError('');
    try {
      await savePref(db, 'budget', v === null ? '' : String(v));
      const txt = v === null ? '' : money(v).replace(',00', '');
      setBudget(txt);
      setBudgetSaved(txt);
    } catch {
      setBudgetError("Le budget n'a pas pu être enregistré. Réessaie.");
    } finally {
      setBusy(false);
    }
  };

  const refresh = useCallback(async () => {
    setStats(await counts(db));
    setLastBackup(await getPref(db, 'lastBackup'));
    setSchema(await schemaInfo(db).catch(() => null));
    try { setHasMergeBackup(mergeCheckpointFile().exists); } catch { setHasMergeBackup(false); }
  }, [db]);
  useFocusEffect(
    useCallback(() => {
      // Re-run the request when the user asks to retry.
      void creditsAttempt;
      refresh();
      let active = true;
      setCredits(null);
      setCreditsError(null);
      setCreditsLoading(true);
      void getScanCredits().then(value => { if (active) setCredits(value); })
        .catch(error => { if (active) setCreditsError(error instanceof CreditsError ? error.reason : 'service'); })
        .finally(() => { if (active) setCreditsLoading(false); });
      return () => { active = false; };
    }, [refresh, creditsAttempt]),
  );

  const doExport = async () => {
    if (stats.items === 0) return Alert.alert('Rien à sauvegarder', "Tu n'as pas encore enregistré de course.");
    setBusy(true);
    try {
      const { csv } = await exportCsv(db);
      const file = new File(Paths.cache, `bch7al-${todayIso()}.csv`);
      file.create({ overwrite: true });
      // The BOM makes Excel read accents correctly.
      file.write('﻿' + csv);
      if (!(await Sharing.isAvailableAsync())) throw new Error("Le partage de fichiers n'est pas disponible sur cet appareil.");
      await Sharing.shareAsync(file.uri, { mimeType: 'text/csv', dialogTitle: 'Sauvegarder mes courses' });
      await savePref(db, 'lastBackup', todayIso());
      setLastBackup(todayIso());
    } catch (e) {
      Alert.alert('La sauvegarde a échoué', String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };

  const exportMergeBackup = async () => {
    setBusy(true);
    try {
      const file = mergeCheckpointFile();
      if (!file.exists) throw new Error('Aucune sauvegarde avant fusion.');
      if (!(await Sharing.isAvailableAsync())) throw new Error('Partage indisponible.');
      await Sharing.shareAsync(file.uri, { mimeType: 'text/csv', dialogTitle: 'Sauvegarde avant la dernière fusion' });
    } catch (e) { Alert.alert('Sauvegarde indisponible', String((e as Error).message ?? e)); }
    finally { setBusy(false); }
  };

  const doImport = async () => {
    try {
      const picked = await DocumentPicker.getDocumentAsync({ type: ['text/csv', 'text/comma-separated-values', 'text/plain', '*/*'], copyToCacheDirectory: true });
      if (picked.canceled) return;
      const text = await new File(picked.assets[0].uri).text();
      Alert.alert(
        'Remplacer toutes les données ?',
        `Les ${plural(stats.trips, 'course enregistrée', 'courses enregistrées')} dans l'application seront remplacées par le contenu de « ${picked.assets[0].name} ».`,
        [
          { text: 'Annuler', style: 'cancel' },
          {
            text: 'Remplacer',
            style: 'destructive',
            onPress: async () => {
              setBusy(true);
              try {
                setRestoreProgress('Préparation de la sauvegarde…');
                const res = await importCsv(db, text, (done, total) => setRestoreProgress(done === total ? 'Vérification finale…' : `Restauration : ${done.toLocaleString('fr-FR')} / ${total.toLocaleString('fr-FR')}`));
                await refresh();
                await readBudget();
                Alert.alert('Sauvegarde restaurée', `${plural(res.trips, 'course', 'courses')} et ${plural(res.items, 'article', 'articles')}.`);
              } catch (e) {
                Alert.alert('Fichier illisible', `Rien n'a été modifié. ${String((e as Error).message ?? e)}`);
              } finally {
                setRestoreProgress(null);
                setBusy(false);
              }
            },
          },
        ],
      );
    } catch (e) {
      Alert.alert("L'ouverture du fichier a échoué", String((e as Error).message ?? e));
    }
  };

  return (
    <Screen>
      <TopBar title="Réglages" />
      <ScrollView contentContainerStyle={st.content} keyboardShouldPersistTaps="handled">
        <Section icon={scheme === 'dark' ? 'moon' : 'sun'} title="Apparence">
          <View style={st.row}>
            <Pill label="Automatique" active={pref === 'system'} onPress={() => setPref('system')} />
            <Pill label="Clair" active={pref === 'light'} onPress={() => setPref('light')} />
            <Pill label="Sombre" active={pref === 'dark'} onPress={() => setPref('dark')} />
          </View>
          <Text style={t.meta}>Automatique suit le réglage de ton téléphone.</Text>
        </Section>

        <Section icon="money" title="Budget du mois">
          <Text style={t.body}>L'accueil montre combien il te reste. Laisse vide pour ne pas suivre de budget.</Text>
          <Text style={st.fieldLabel}>Montant mensuel (DH)</Text>
          <Field accessibilityLabel="Montant mensuel en dirhams" accessibilityHint={budgetError || undefined} value={budget} onChangeText={(value) => { setBudget(value); setBudgetError(''); }} placeholder="Ex. 2000" keyboardType="decimal-pad" editable={!busy && budgetSaved !== null} invalid={!!budgetError && budgetSaved !== null} onCard />
          {budgetError ? <Text style={st.error} accessibilityLiveRegion="polite">{budgetError}</Text> : null}
          {budgetSaved === null ? (
            budgetError ? <Button label="Réessayer" kind="outline" onPress={readBudget} disabled={busy} /> : <Text style={t.meta}>Chargement du budget…</Text>
          ) : budget.trim() === budgetSaved ? (
            <Text style={st.status} accessibilityLiveRegion="polite">{budgetSaved ? 'Budget enregistré' : 'Aucun budget défini'}</Text>
          ) : <Button label={budget.trim() ? 'Enregistrer le budget' : 'Retirer le budget'} onPress={saveBudget} disabled={busy} />}
        </Section>

        <Section icon="export" title="Mes données">
          <View style={st.counts}>
            {[
              [stats.trips, stats.trips > 1 ? 'courses' : 'course'],
              [stats.products, stats.products > 1 ? 'produits' : 'produit'],
              [stats.items, stats.items > 1 ? 'prix notés' : 'prix noté'],
            ].map(([n, l]) => (
              <View key={String(l)} style={st.count}>
                <Text style={st.countNum}>{n}</Text>
                <Text style={t.meta}>{l}</Text>
              </View>
            ))}
          </View>
          <Text style={t.body}>
            Ton historique est sur ce téléphone. Perdre le téléphone, c'est perdre l'historique : sauvegarde régulièrement vers Drive, ton e-mail ou WhatsApp. Le fichier s'ouvre aussi dans Excel.
          </Text>
          <Text style={st.status}>{lastBackup ? `Dernière sauvegarde : ${longDate(lastBackup)}` : 'Aucune sauvegarde pour le moment'}</Text>
          <Button label="Sauvegarder mes courses" icon="export" onPress={doExport} disabled={busy} />
          <Button label="Restaurer une sauvegarde" icon="import" kind="outline" onPress={doImport} disabled={busy} />
          {restoreProgress ? <Text style={t.meta} accessibilityLiveRegion="polite">{restoreProgress}</Text> : null}
          {hasMergeBackup ? <>
            <Button label="Exporter la sauvegarde avant fusion" icon="export" kind="outline" onPress={exportMergeBackup} disabled={busy} />
            <Text style={t.meta}>Dernier point de récupération local avant fusion. La restauration remplace les données actuelles ; sauvegarde-les d’abord.</Text>
          </> : null}
        </Section>

        <Section icon="scan" title="Lecture des tickets (Gemini)">
          <Text style={st.status}>Tes scans restants</Text>
          <View style={st.balanceRow}>
            <ScanBalance label="Aujourd’hui" value={credits?.daily} loading={creditsLoading} />
            <ScanBalance label="Ce mois" value={credits?.monthly} loading={creditsLoading} />
          </View>
          {creditsLoading ? <Text style={t.meta} accessibilityLiveRegion="polite">Actualisation du solde…</Text> :
            !credits ? <>
              <Text style={t.meta} accessibilityLiveRegion="polite">Solde indisponible pour le moment.</Text>
              {creditsError !== 'configuration' && creditsError !== 'unsupported' ? <Button label="Actualiser" kind="outline" onPress={() => setCreditsAttempt(n => n + 1)} /> : null}
            </> : null}
          <Text style={t.meta}>Les limites du service restent applicables. Les photos sont envoyées à Google pour la lecture ; avec la formule gratuite, Google peut les utiliser pour améliorer ses services.</Text>
        </Section>

        {firebaseDiagnosticEnabled ? (
          <Section icon="scan" title="Avancé">
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: diagnosticOpen }} onPress={() => setDiagnosticOpen(open => !open)} style={st.diagnostic}>
              <Text style={st.diagnosticLabel}>{diagnosticOpen ? 'Masquer' : 'Afficher'} le diagnostic Firebase</Text>
              <Icon name={diagnosticOpen ? 'up' : 'down'} size={size.iconDense} color={colors.primary} />
            </Pressable>
            {diagnosticOpen ? <FirebaseSecurityDiagnostic /> : null}
          </Section>
        ) : null}

        <View style={st.about}>
          <Mark size={28} />
          <Text style={t.meta}>bch7al? · version {Constants.expoConfig?.version ?? '4.0.4'}{schema ? ` · base v${schema.version}${schema.ok ? '' : ' (à réparer)'}` : ''}</Text>
        </View>
      </ScrollView>
    </Screen>
  );
}

const st = sheet(() => ({
  content: { paddingHorizontal: size.screen, paddingBottom: space.section, gap: space.md },
  card: { backgroundColor: colors.surfaceContainer, borderRadius: radius.card, padding: space.xl, gap: space.md },
  balanceRow: { flexDirection: 'row', gap: space.sm },
  balanceCard: { flex: 1, minWidth: 0, backgroundColor: colors.primaryContainer, borderRadius: radius.card, padding: space.md, gap: space.xs, alignItems: 'center' },
  balanceLabel: { ...text('label'), color: colors.onPrimaryContainer, textAlign: 'center' },
  balanceNumber: { ...text('headlineSm'), color: colors.onPrimaryContainer, textAlign: 'center' },
  balanceCaption: { ...text('bodySm'), color: colors.onPrimaryContainer, textAlign: 'center' },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingBottom: space.sm, borderBottomWidth: 1, borderBottomColor: colors.line },
  title: { ...text('title'), color: colors.ink, flexShrink: 1 },
  counts: { flexDirection: 'row', gap: space.sm },
  count: { flex: 1, minWidth: 0, paddingVertical: space.sm, alignItems: 'center' },
  countNum: { ...text('headlineSm'), color: colors.ink },
  status: { ...text('bodySm'), fontFamily: text('label').fontFamily, color: colors.ink },
  fieldLabel: { ...text('label'), color: colors.ink },
  error: { ...text('bodySm'), color: colors.error },
  diagnostic: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: size.touch },
  diagnosticLabel: { ...text('label'), color: colors.primary, flex: 1 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  about: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, paddingVertical: space.xxl },
}));

