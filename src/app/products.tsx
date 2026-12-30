// Produits (tab): the whole price memory, search first. Each row: last price as the
// hero, the price per kg / L when the pack size is known, and the last observed move.
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, ScrollView, Text, View } from 'react-native';
import { ProductThumbnail } from '@/components/product-thumbnail';
import { Icon } from '@/components/icon';
import { ActionSheet, Button, ChangeChip, Empty, Field, Pill, Row, Screen, ScreenTitle, openNewTrip, t } from '@/components/ui';
import { countCatalog, listProducts, listStores, type ProductRow } from '@/db';
import { basePrice, money, perUnit as per, plural } from '@/format';
import { useSQLiteContext } from '@/sqlite';
import { colors, sheet, useTheme } from '@/theme';
import { radius, size, space } from '@/tokens';

type Sort = 'recent' | 'frequent' | 'name' | 'moves';
const SORTS: { key: Sort; label: string }[] = [
  { key: 'recent', label: 'Récents' },
  { key: 'frequent', label: 'Fréquents' },
  { key: 'moves', label: 'En hausse' },
  { key: 'name', label: 'A–Z' },
];

export default function Products() {
  const dark = useTheme().scheme === 'dark';
  const db = useSQLiteContext();
  const params = useLocalSearchParams<{ sort?: string }>();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>(params.sort === 'moves' ? 'moves' : 'recent');
  const [store, setStore] = useState('');
  const [stores, setStores] = useState<string[]>([]);
  const [storePicker, setStorePicker] = useState(false);
  const [promotions, setPromotions] = useState(false);
  const [rows, setRows] = useState<ProductRow[] | null>(null);
  const [failure, setFailure] = useState('');

  const PAGE = 60;
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedQuery, setLoadedQuery] = useState<{ search: string; sort: Sort; store: string; promotions: boolean } | null>(null);
  const cursor = useRef(0);
  const epoch = useRef(0);
  const pending = useRef(false);
  const fetchPage = useCallback(async (reset: boolean, generation: number) => {
    if (pending.current && !reset) return;
    pending.current = true;
    setLoading(true);
    const offset = reset ? 0 : cursor.current;
    try {
      const [res, count] = await Promise.all([
        listProducts(db, search, sort, PAGE, offset, { store, promotions }),
        reset ? countCatalog(db, search, sort, { store, promotions }) : Promise.resolve(null),
      ]);
      if (generation !== epoch.current) return;
      cursor.current = offset + res.length;
      if (count !== null) setTotal(count);
      setFailure('');
      const visible = res.filter(p => !/timbre/i.test(p.name));
      setRows(old => reset ? visible : [...(old ?? []), ...visible.filter(item => !(old ?? []).some(previous => previous.id === item.id))]);
      if (reset) setLoadedQuery({ search, sort, store, promotions });
    } catch (e) {
      if (generation === epoch.current) setFailure(String((e as Error).message ?? e));
    } finally {
      if (generation === epoch.current) { pending.current = false; setLoading(false); }
    }
  }, [db, search, sort, store, promotions]);
  useFocusEffect(useCallback(() => {
    const generation = ++epoch.current;
    pending.current = true;
    const timer = setTimeout(() => { void fetchPage(true, generation); }, search.trim() ? 120 : 0);
    return () => { clearTimeout(timer); ++epoch.current; pending.current = false; };
  }, [fetchPage, search]));
  useFocusEffect(useCallback(() => {
    let active = true;
    void listStores(db).then(result => { if (active) setStores(result); }).catch(() => {});
    return () => { active = false; };
  }, [db]));
  const current = loadedQuery?.search === search && loadedQuery?.sort === sort && loadedQuery.store === store && loadedQuery.promotions === promotions;
  const shown = current ? rows ?? [] : [];
  const nothingYet = current && total === 0 && search.trim() === '' && sort !== 'moves' && !store && !promotions && !failure;

  return (
    <Screen tab="products" edgeColor={dark ? colors.bg : colors.surface}>
      <ScreenTitle title="Produits" meta={failure ? 'Recherche indisponible' : current && total !== null ? plural(total, 'produit', 'produits') : 'Recherche…'} />
      {nothingYet ? (
        <View style={st.pad}>
          <Empty icon="products" darija="Walou hna" title="Aucun produit pour l'instant" text="Chaque article d'une course arrive ici, avec son prix dans chaque magasin." action={{ label: 'Nouvelle course', icon: 'plus', onPress: () => openNewTrip('manual') }} />
        </View>
      ) : (
        <>
          <View style={st.search}>
            <View pointerEvents="none" style={st.searchIcon}><Icon name="search" size={size.iconDense} color={colors.muted} /></View>
            <Field accessibilityLabel="Chercher un produit" value={search} onChangeText={setSearch} placeholder="Chercher un produit, une marque…" autoCorrect={false} returnKeyType="search" style={[st.searchField, dark && st.darkSearch]} />
          </View>
          <View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.sorts}>
              {SORTS.slice(0, 3).map((x) => <Pill key={x.key} label={x.label} active={sort === x.key} onPress={() => setSort(x.key)} icon={x.key === 'moves' ? 'priceUp' : undefined} />)}
              <Pill label={store || 'Par magasin'} active={!!store} onPress={() => setStorePicker(true)} />
              <Pill label="Promotions" active={promotions} onPress={() => setPromotions(!promotions)} />
              <Pill label={SORTS[3].label} active={sort === 'name'} onPress={() => setSort('name')} />
            </ScrollView>
          </View>
          <Text style={[t.meta, st.priceContext]}>{promotions ? 'Derniers achats en promotion' : 'Derniers prix notés · promotions incluses'}</Text>
          <FlatList
            data={shown}
            keyExtractor={(p) => String(p.id)}
            contentContainerStyle={st.list}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={14}
            onEndReachedThreshold={0.6}
            onEndReached={() => { if (current && !pending.current && total !== null && cursor.current < total) void fetchPage(false, epoch.current); }}
            ListFooterComponent={(loading || (!current && !failure)) ? <ActivityIndicator color={colors.primary} style={{ padding: space.md }} /> : failure ? <Button kind="outline" label="Réessayer" onPress={() => { void fetchPage(!current, epoch.current); }} /> : current && total !== null && cursor.current < total ? <Button kind="outline" label="Afficher plus" onPress={() => { void fetchPage(false, epoch.current); }} /> : undefined}
            ListEmptyComponent={current && !loading ? (
              <Text style={[t.body, st.none]}>{failure ? `Erreur de lecture : ${failure}` : search.trim() ? `Aucun produit ne correspond à « ${search.trim()} ».` : promotions || store ? 'Aucun produit avec ces filtres.' : "Aucun prix n’a monté à ton dernier achat. Mzyan." }</Text>
            ) : undefined}
            renderItem={({ item: p }) => {
              const base = p.last_price !== null && p.unit !== 'kg' && p.unit !== 'L' ? basePrice(p.last_price, p.unit, p.name) : null;
              const last = p.last_price === null ? 'Prix inconnu' : `${money(p.last_price)} DH${per(p.unit)}`;
              const previous = p.prev_price === null ? null : `Précédent : ${money(p.prev_price)} DH${per(p.unit)}`;
              const details = `${plural(p.n, 'achat', 'achats')}${base ? ` · ${money(base.price)} DH/${base.base}` : ''}`;
              return (
                <View style={st.cell}>
                  <Row
                    first
                    dense
                    leading={<ProductThumbnail name={p.name} />}

                    label={`${p.name}, dernier prix : ${last}, ${details}${previous ? `, ${previous}` : ''}`}
                    onPress={() => router.push(`/product/${p.id}`)}
                    title={<Text style={t.name}>{p.name}</Text>}
                    meta={
                      <View>
                        <Text style={t.meta}>{details}</Text>
                        {previous ? <Text style={t.meta}>{previous}</Text> : null}
                      </View>
                    }
                    price={p.last_price === null ? '—' : money(p.last_price)}
                    unit={p.last_price === null ? undefined : `DH${per(p.unit)}`}
                    chip={<ChangeChip from={p.prev_price} to={p.last_price} />}
                  />
                </View>
              );
            }}
          />
        </>
      )}
      <ActionSheet visible={storePicker} title="Par magasin" onClose={() => setStorePicker(false)} actions={[
        { icon: 'store', label: 'Tous les magasins', onPress: () => setStore('') },
        ...stores.map(label => ({ icon: 'store' as const, label, onPress: () => setStore(label) })),
      ]} />
    </Screen>
  );
}

const st = sheet(() => ({
  pad: { paddingHorizontal: size.screen },
  search: { marginHorizontal: size.screen, justifyContent: 'center' },
  searchIcon: { position: 'absolute', left: space.lg, zIndex: 1 },
  searchField: { paddingLeft: space.x3 + space.xs, borderRadius: radius.pill, borderWidth: 1, backgroundColor: colors.surface },
  sorts: { gap: space.sm, paddingHorizontal: size.screen, paddingVertical: space.md },
  priceContext: { paddingHorizontal: size.screen, paddingBottom: space.sm },
  list: { paddingHorizontal: size.screen, paddingBottom: space.section },
  darkSearch: { borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line },
  cell: { backgroundColor: colors.surfaceContainer, overflow: 'hidden', borderWidth: 1, borderColor: colors.line, borderRadius: radius.md, marginBottom: space.md },
  none: { textAlign: 'center', paddingVertical: space.x3 },
}));
