import { ProductThumbnail } from '@/components/product-thumbnail';
// One product's price memory: last price and verdict, the step chart with the usual-price
// band, the price in each store, every purchase, and its other spellings (aliases).
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { Alert } from '@/alert';
import { FadeIn } from '@/components/motion';
import { showToast } from '@/components/toast';
import { Button, Empty, Field, Group, IconButton, Pill, PriceChip, Row, Screen, SectionHeader, StepChart, Tile, TopBar, VerdictChip, s as ui, t } from '@/components/ui';
import { addListItem, getProduct, listAliases, mergeCandidates, mergeProducts, productHistory, removeAlias, updateProduct, type HistoryRow, type ProductRow } from '@/db';
import { basePrice, money, perUnit, plural, productConflict, productKey, shortDate, verdict } from '@/format';
import { priceAgeLabel, priceReference, storePriceObservations } from '@/pricing';
import { useSQLiteContext } from '@/sqlite';
import { bubble, colors, price as pc, sheet, text, UNITS, useTheme } from '@/theme';
import { radius, size, space } from '@/tokens';
import { saveMergeCheckpoint } from '@/merge-backup';

const CHART_POINTS = 16;

export default function ProductDetail() {
  useTheme();
  const db = useSQLiteContext();
  const { id } = useLocalSearchParams<{ id: string }>();
  const productId = Number(id);
  const [product, setProduct] = useState<ProductRow | null | undefined>(undefined);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [unit, setUnit] = useState<string>(UNITS[0]);
  const [mode, setMode] = useState<'rename' | 'merge'>('rename');
  const [mergeName, setMergeName] = useState('');
  const [candidates, setCandidates] = useState<ProductRow[]>([]);
  const [candidateBusy, setCandidateBusy] = useState(false);
  const [candidateError, setCandidateError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [chartW, setChartW] = useState(0);

  const load = useCallback(async () => {
    try {
      const [p, h] = await Promise.all([getProduct(db, productId), productHistory(db, productId)]);
      setProduct(p);
      setHistory(h);
      setAliases(await listAliases(db, productId).catch(() => []));
    } catch {
      setProduct(null);
    }
  }, [db, productId]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  useEffect(() => {
    if (!editing || mode !== 'merge' || !product) return;
    let alive = true;
    const timer = setTimeout(() => {
      setCandidateBusy(true); setCandidateError(false);
      mergeCandidates(db, product, mergeName).then(rows => { if (alive) setCandidates(rows); })
        .catch(() => { if (alive) { setCandidates([]); setCandidateError(true); } })
        .finally(() => { if (alive) setCandidateBusy(false); });
    }, 120);
    return () => { alive = false; clearTimeout(timer); };
  }, [db, editing, mode, product, mergeName]);

  if (product === undefined) return <Screen><TopBar /></Screen>;
  if (product === null || history.length === 0) {
    return (
      <Screen>
        <TopBar title="Produit" />
        <View style={st.pad}><Empty icon="products" title="Produit introuvable" text="Il n'est plus dans aucune course." /></View>
      </Screen>
    );
  }

  const prices = history.map((h) => h.unit_price);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
  const last = history[history.length - 1];
  const referenceBefore = priceReference(history, last.date, true);
  const referenceNow = priceReference(history);
  const v = verdict(last.unit_price, referenceBefore.usual);
  const base = basePrice(last.unit_price, product.unit, product.name);
  const chart = history.slice(-CHART_POINTS);
  const stores = storePriceObservations(history);
  const eligible = stores.filter(h => h.eligible);

  const startEdit = () => { setName(product.name); setUnit(product.unit); setMode('rename'); setMergeName(''); setCandidates([]); setCandidateError(false); setEditing(true); };
  const saveEdit = async () => {
    if (!productKey(name)) return Alert.alert('Nom manquant', 'Écris le nom du produit.');
    setBusy(true);
    try {
      await updateProduct(db, product.id, name, unit);
      setEditing(false);
      await load();
    } catch (e) {
      Alert.alert('La modification a échoué', String((e as Error).message ?? e));
    } finally { setBusy(false); }
  };
  const previewMerge = async (candidate: ProductRow) => {
    setBusy(true);
    try {
      const target = await getProduct(db, candidate.id);
      if (!target || target.id === product.id) return Alert.alert('Produit introuvable', 'Choisis un autre produit existant.');
      const conflict = productConflict(product, target);
      if (conflict) return Alert.alert('Fusion impossible', conflict);
      Alert.alert('Confirmer la fusion',
        `${product.name} (${product.n} achats, ${product.unit}) → ${target.name} (${target.n} achats, ${target.unit}).\n\nVérifie la marque, le format et la variante. Les historiques seront regroupés sans changer les montants. Une sauvegarde CSV locale sera créée avant la fusion (elle remplacera le précédent point de récupération).`,
        [{ text: 'Annuler', style: 'cancel' }, { text: 'Fusionner', style: 'destructive', onPress: async () => {
          setBusy(true);
          try {
            await saveMergeCheckpoint(db);
            const id = await mergeProducts(db, product, target);
            setEditing(false);
            showToast('Produits regroupés : un seul historique');
            router.replace(`/product/${id}`);
          } catch (e) { Alert.alert('Fusion interrompue', String((e as Error).message ?? e)); }
          finally { setBusy(false); }
        } }]);
    } catch (e) { Alert.alert('Vérification impossible', String((e as Error).message ?? e)); }
    finally { setBusy(false); }
  };

  return (
    <Screen>
      <TopBar right={<IconButton icon={editing ? 'close' : 'edit'} label={editing ? 'Annuler' : 'Renommer ou regrouper'} disabled={busy} onPress={() => (editing ? setEditing(false) : startEdit())} />} />
      <ScrollView contentContainerStyle={st.content} keyboardShouldPersistTaps="handled">
        {editing ? (
          <View style={st.edit}>
            <View style={st.wrap}>
              <Pill label="Renommer" active={mode === 'rename'} onPress={() => { if (!busy) setMode('rename'); }} />
              <Pill label="Fusionner" active={mode === 'merge'} onPress={() => { if (!busy && mode !== 'merge') { setCandidates([]); setCandidateBusy(true); setMode('merge'); } }} />
            </View>
            {mode === 'rename' ? <>
              <Text style={t.label}>NOM DU PRODUIT</Text>
              <Field accessibilityLabel="Nom du produit" value={name} onChangeText={setName} autoFocus />
              <Text style={t.label}>UNITÉ D’ACHAT PROTÉGÉE</Text>
              <Text style={t.name}>{unit}</Text>
              <Text style={t.body}>Pour corriger une unité, modifie les achats concernés dans les courses. Renommer conserve l’historique et ne fusionne aucun produit.</Text>
              <Button label="Enregistrer" icon="check" onPress={saveEdit} disabled={busy} />
            </> : <>
              <Text style={t.label}>PRODUIT À CONSERVER</Text>
              <Field accessibilityLabel="Chercher le produit à conserver" value={mergeName} onChangeText={value => { if (value !== mergeName) { setMergeName(value); setCandidates([]); setCandidateBusy(true); } }} placeholder="Chercher un produit…" />
              <Text style={t.meta}>{mergeName.trim() ? 'RÉSULTATS COMPATIBLES' : 'PRODUITS SIMILAIRES'}</Text>
              {candidateBusy ? <ActivityIndicator color={colors.primary} /> : candidates.length ? (
                <Group>
                  {candidates.map((candidate,i) => (
                    <Pressable key={candidate.id} accessibilityRole="button" accessibilityLabel={`Fusionner avec ${candidate.name}`} disabled={busy} onPress={() => previewMerge(candidate)} style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, minHeight: size.touch, borderTopWidth: i ? 1 : 0, borderColor: colors.bg }}>
                      <View style={ui.flex}>
                        <Text style={t.body} numberOfLines={2}>{candidate.name}</Text>
                        <Text style={t.meta} numberOfLines={1}>{plural(candidate.n, 'achat', 'achats')} · {candidate.unit}</Text>
                      </View>
                      <Text style={t.meta}>Choisir</Text>
                    </Pressable>
                  ))}
                </Group>
              ) : <Text style={t.meta}>{candidateError ? 'Recherche indisponible. Réessaie.' : 'Aucun produit compatible trouvé. Essaie une partie du nom ou un alias.'}</Text>}
              <Text style={t.meta}>Vérifie qu’il s’agit du même produit avant de confirmer. Aucun regroupement automatique.</Text>
            </>}
          </View>
        ) : (
          <View style={st.head}>
            <View style={st.titleRow}>
              <ProductThumbnail name={product.name} />
              <View style={ui.flex}>
                <Text style={st.name} numberOfLines={2}>{product.name}</Text>
                <Text style={t.meta}>{plural(product.n, 'achat', 'achats')} · par {product.unit}</Text>
              </View>
            </View>
            <View style={st.priceRow}>
              <Text style={st.price} adjustsFontSizeToFit numberOfLines={1}>{money(last.unit_price)}</Text>
              <Text style={st.priceUnit}>DH{perUnit(product.unit)}</Text>
            </View>
            <View style={st.chips}>
              {v ? <VerdictChip v={v} /> : null}
              {last.promo ? <PriceChip dir="down" label="Promo" /> : null}
              {base && product.unit !== base.base ? <Text style={t.meta}>soit {money(base.price)} DH/{base.base}</Text> : null}
            </View>
            <Text style={t.meta}>Dernier achat le {shortDate(last.date)} chez {last.store}</Text>
            {referenceNow.usual !== null ? <Text style={t.meta}>{referenceNow.count === 1 ? 'Dernière référence' : 'Prix habituel'} : {money(referenceNow.usual)} DH{referenceNow.count < 3 ? ' · historique limité' : ''}{referenceNow.latestDate ? ` · dernier prix de référence ${priceAgeLabel(referenceNow.latestDate)}` : ''}</Text> : null}
          </View>
        )}

        <FadeIn index={1}>
          <View style={st.block} onLayout={(e) => setChartW(Math.round(e.nativeEvent.layout.width) - space.lg * 2)}>
            <Text style={st.blockTitle}>Son prix dans le temps</Text>
            {history.length < 2 ? (
              <Text style={t.body}>Ajoute un 2ᵉ achat pour voir l'évolution.</Text>
            ) : (
              <View>
                <View accessible accessibilityRole="image" accessibilityLabel={`Prix de ${money(chart[0].unit_price)} à ${money(last.unit_price)} dirhams, du ${shortDate(chart[0].date)} au ${shortDate(last.date)}, sur ${chart.length} achats`}>
                  <StepChart width={chartW} points={chart.map((h) => ({ v: h.unit_price, promo: !!h.promo }))} usual={referenceNow.usual} />
                </View>
                <View style={st.axis}>
                  <Text style={t.meta}>{shortDate(chart[0].date)}</Text>
                  <Text style={t.meta}>{shortDate(last.date)}</Text>
                </View>
                <Text style={[t.meta, st.chartLegend]}>{referenceNow.usual !== null ? 'Bande : prix de référence · Cercle vide : promo' : 'Cercle vide : promo'}</Text>
              </View>
            )}
            <View style={st.stats}>
              <View style={[st.stat, { backgroundColor: pc.downBg }]}>
                <Text style={[st.statLabel, { color: pc.downFg }]}>Plus bas</Text>
                <Text style={[st.statValue, { color: pc.downFg }]}>{money(low)}</Text>
              </View>
              <View style={[st.stat, { backgroundColor: pc.upBg }]}>
                <Text style={[st.statLabel, { color: pc.upFg }]}>Plus haut</Text>
                <Text style={[st.statValue, { color: pc.upFg }]}>{money(high)}</Text>
              </View>
              <View style={[st.stat, { backgroundColor: pc.sameBg }]}>
                <Text style={[st.statLabel, { color: pc.sameFg }]}>Moyenne</Text>
                <Text style={[st.statValue, { color: colors.ink }]}>{money(avg)}</Text>
              </View>
            </View>
          </View>
        </FadeIn>

        <View style={st.actions}>
          <Button kind="tonal" icon="list" label="À ma liste" compact style={ui.flex} onPress={async () => showToast((await addListItem(db, product.name)) ? 'Ajouté à ta liste' : 'Déjà dans ta liste')} />
          <Button kind="outline" icon="search" label="Prix en magasin" compact style={ui.flex} onPress={() => router.push(`/ask?id=${product.id}`)} />
        </View>

        <SectionHeader title="Prix notés par magasin" />
        <Group>
          {stores.map((h, i) => (
            <Row
              key={h.store}
              first={i === 0}
              label={`${h.store}, ${money(h.price)} dirhams`}
              leading={<Tile kind="store" text={h.store} />}
              title={h.store}
              meta={`${shortDate(h.date)}${h.promo ? " · promo" : ""}${!h.eligible ? " · historique" : ` · ${priceAgeLabel(h.date)}`}`}
              price={money(h.price)}
              chip={i === 0 && eligible.length > 1 && eligible[1].price > h.price ? <PriceChip dir="down" label="Moins cher noté" /> : null}
            />
          ))}
        </Group>

        {aliases.length > 0 ? (
          <>
            <SectionHeader title="Autres noms reconnus" />
            <Group>
              {aliases.map((a, i) => (
                <Row
                  key={a}
                  first={i === 0}
                  dense
                  title={<Text style={st.alias} numberOfLines={1}>{a.toUpperCase()}</Text>}
                  meta="lu sur un ticket"
                  right={<IconButton icon="close" label={`Oublier ${a}`} onPress={async () => { await removeAlias(db, a); load(); }} />}
                />
              ))}
            </Group>
          </>
        ) : null}

        <SectionHeader title="Tous les achats" />
        <Group>
          {[...history].reverse().slice(0, 40).map((h, i) => (
            <Row key={i} first={i === 0} dense title={h.store} meta={`${shortDate(h.date)}${h.promo ? ' · promo' : ''}`} price={money(h.unit_price)} />
          ))}
        </Group>
      </ScrollView>
    </Screen>
  );
}

const st = sheet(() => ({
  pad: { paddingHorizontal: size.screen },
  content: { paddingHorizontal: size.screen, paddingBottom: space.section, gap: space.md },
  head: { gap: space.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  name: { ...text('titleLg'), color: colors.ink },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm, marginTop: space.sm },
  price: { ...text('display'), color: colors.ink, flexShrink: 1 },
  priceUnit: { ...text('title'), color: colors.muted },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  edit: { gap: space.md },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  block: { backgroundColor: colors.surfaceContainer, borderRadius: radius.card, padding: space.lg, gap: space.md, marginTop: space.lg },
  blockTitle: { ...text('title'), color: colors.ink },
  axis: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: space.sm, marginTop: space.xs },
  chartLegend: { marginTop: space.sm },
  stats: { flexDirection: 'row', gap: space.sm },
  stat: { flex: 1, ...bubble('sm'), paddingVertical: space.md, paddingHorizontal: space.md, gap: space.xxs },
  statLabel: { ...text('labelSm') },
  statValue: { ...text('priceRow') },
  actions: { flexDirection: 'row', gap: space.sm },
  alias: { ...text('label'), color: colors.ink, letterSpacing: 0.4 },
}));
