// Liste (tab): what to buy next, what each article costs where, and the store that suits
// the whole list best according to the prices already noted.
import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Icon } from '@/components/icon';
import { Pop } from '@/components/motion';
import { showToast } from '@/components/toast';
import { Button, Field, Group, HeroPattern, IconButton, Screen, ScreenTitle, s as ui, t } from '@/components/ui';
import { addListItem, clearListDone, listPlan, listProducts, removeListItem, setListDone, type ListLine, type ListPlan, type ProductRow } from '@/db';
import { money, plural, productKey } from '@/format';
import { priceAgeLabel } from '@/pricing';
import { useSQLiteContext } from '@/sqlite';
import { colors, sheet, text, useTheme } from '@/theme';
import { radius, size, space } from '@/tokens';

export default function ShoppingList() {
  useTheme();
  const db = useSQLiteContext();
  const [plan, setPlan] = useState<ListPlan>({ lines: [], stores: [], todo: 0, known: 0 });
  const [productResults, setProductResults] = useState<{ key: string; rows: ProductRow[] } | null>(null);
  const [name, setName] = useState('');
  const [sel, setSel] = useState<string | null>(null);

  const refresh = useCallback(async () => setPlan(await listPlan(db)), [db]);
  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      listProducts(db, name, 'frequent', 30).then(rows => { if (alive) setProductResults({ key: productKey(name), rows }); }).catch(() => {});
    }, 150);
    return () => { alive = false; clearTimeout(timer); };
  }, [db, name]);

  const add = async (value: string) => {
    if (!productKey(value)) return;
    if (!(await addListItem(db, value))) showToast('Déjà dans ta liste');
    setName('');
    refresh();
  };
  const toggle = async (line: ListLine) => {
    await setListDone(db, line.id, !line.done);
    if (!line.done && plan.todo === 1) showToast('Tbarkellah, liste terminée !');
    refresh();
  };

  const typed = productKey(name);
  const inList = new Set(plan.lines.map((l) => productKey(l.name)));
  const suggestions = (productResults?.key === typed ? productResults.rows : [])
    .filter((p) => !inList.has(productKey(p.name)) && !/timbre/i.test(p.name))
    .slice(0, typed.length >= 2 ? 6 : 4);
  const done = plan.lines.filter((l) => l.done).length;
  const stores = plan.stores.slice(0, 3);
  const shown = stores.find((x) => x.store === sel) ?? stores[0];
  const first = stores[0];
  const full = plan.stores.filter((x) => x.covered === plan.todo);
  const dearest = full.length > 1 ? full[full.length - 1] : null;

  return (
    <Screen tab="list" listSize={plan.todo}>
      <KeyboardAvoidingView style={ui.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScreenTitle title="Ta liste" meta={plan.lines.length ? `${plural(plan.lines.length, 'article', 'articles')}${done ? ` · ${done} pris` : ''}` : undefined} />
        <ScrollView contentContainerStyle={st.content} keyboardShouldPersistTaps="handled">
          <View style={st.addRow}>
            <View style={ui.flex}>
              <View pointerEvents="none" style={st.searchIcon}><Icon name="search" size={size.iconDense} color={colors.faint} /></View>
              <Field accessibilityLabel="Article à ajouter" value={name} onChangeText={setName} onSubmitEditing={() => add(name)} placeholder="Zid chi haja…" autoCapitalize="sentences" returnKeyType="done" submitBehavior="submit" style={st.search} />
            </View>
            <IconButton icon="plus" label="Ajouter à la liste" tone="primary" onPress={() => add(name)} />
          </View>
          {suggestions.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={st.wrap}>
              {suggestions.map((p) => (
                <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={`Ajouter ${p.name}`} onPress={() => add(p.name)} style={({ pressed }) => [st.suggest, pressed && ui.pressed]}>
                  <Icon name="plus" size={size.iconInline} color={colors.suggestionText} />
                  <Text style={st.suggestText}>{p.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          {plan.todo > 0 && first && shown ? (
            <Pop>
              <View style={[ui.summary, st.hero]}>
                <HeroPattern />
                <Text style={st.heroOver}>
                  {(shown === first ? (first.covered === plan.todo ? 'Prix connus pour toute la liste' : 'Le plus de prix connus') : 'Si tu vas chez').toUpperCase()}
                </Text>
                <Text style={st.heroStore} numberOfLines={1}>{shown.store}</Text>
                <View style={st.heroRow}>
                  <Text style={st.heroTotal} adjustsFontSizeToFit numberOfLines={1}>{money(shown.total)}</Text>
                  <Text style={st.heroUnit}>DH</Text>
                </View>
                <Text style={st.heroLine}>
                  {shown.covered === plan.todo
                    ? shown === first && dearest && dearest.total - first.total > 0.005
                      ? `Écart estimé : ${money(dearest.total - first.total)} DH vs ${dearest.store}.`
                      : 'Estimation pour tous tes articles.'
                    : `Prix connus pour ${shown.covered} de tes ${plan.todo} articles.`}
                </Text>
                {stores.length > 1 ? (
                  <View style={st.storeBtns}>
                    {stores.map((x) => {
                      const on = x.store === shown.store;
                      return (
                        <Pressable key={x.store} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`${x.store}, ${money(x.total)} DH`} onPress={() => setSel(x.store)} style={[st.storeBtn, on && st.storeBtnOn]}>
                          <Text style={[st.storeName, on && st.storeOn]}>{x.store}{x.covered < plan.todo ? ` · ${x.covered}/${plan.todo}` : ''}</Text>
                          <Text style={[st.storeTotal, on && st.storeOn]} numberOfLines={1} adjustsFontSizeToFit>{money(x.total)} DH</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
                <Text style={st.heroSmall}>{shown.recent} prix récents · {shown.covered - shown.recent} à actualiser ou anciens. Estimation hors promo, 1 unité par article.</Text>
              </View>
            </Pop>
          ) : null}

          {plan.lines.length === 0 ? (
            <View style={st.empty}>
              <Icon name="list" color={colors.primary} />
              <Text style={t.name}>Chno khassk ?</Text>
              <Text style={t.body}>Ajoute un article pour retrouver les prix que tu as notés en magasin.</Text>
            </View>
          ) : (
            <View style={st.items}>
              <Text style={ui.overline}>TES ARTICLES ({plan.lines.length})</Text>
              <Group style={st.group}>
                {plan.lines.map((l, i) => {
                  const here = shown ? l.prices[shown.store] : undefined;
                  const p = shown ? here : l.best?.price;
                  const at = shown ? (here !== undefined ? shown.store : undefined) : l.best?.store;
                  const cheapest = !!l.best && p === l.best.price && Object.keys(l.prices).length > 1;
                  return (
                    <View key={l.id} style={st.line}>
                      {i > 0 ? <View style={st.hair} /> : null}
                      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: !!l.done }} accessibilityLabel={l.name} onPress={() => toggle(l)} style={({ pressed }) => [st.lineMain, pressed && ui.pressed]}>
                        <View style={[st.box, !!l.done && st.boxOn]}>{l.done ? <Icon name="check" size={size.iconInline} color={colors.onPrimary} weight="bold" /> : null}</View>
                        <View style={ui.flex}>
                          <Text style={[t.name, !!l.done && st.struck]}>{l.name}</Text>
                          <Text style={[t.meta, !l.done && cheapest && st.best]} numberOfLines={1}>
                            {l.done ? 'pris' : at ? `${at} · ${priceAgeLabel(l.dates[at])}${cheapest ? ' · moins cher noté' : ''}` : 'pas de prix hors promo connu ici'}
                          </Text>
                        </View>
                        {p !== undefined ? <Text style={[t.price, !!l.done && st.dim]}>{money(p)} DH</Text> : null}
                      </Pressable>
                      <IconButton icon="close" label={`Retirer ${l.name}`} onPress={async () => { await removeListItem(db, l.id); refresh(); }} />
                    </View>
                  );
                })}
              </Group>
            </View>
          )}
          {done > 0 ? <Button kind="outline" icon="delete" label={done > 1 ? 'Retirer les articles cochés' : "Retirer l'article coché"} onPress={async () => { await clearListDone(db); refresh(); }} /> : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const st = sheet(() => ({
  content: { paddingHorizontal: size.screen, paddingBottom: space.section, gap: space.md },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  search: { paddingLeft: space.x3, borderWidth: 1, borderColor: colors.line, minHeight: size.touch },
  searchIcon: { position: 'absolute', left: space.md, top: (size.touch - size.iconDense) / 2, zIndex: 1 },
  items: { gap: space.sm },
  group: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  wrap: { gap: space.sm },
  suggest: { flexDirection: 'row', alignItems: 'center', gap: space.xs, minHeight: space.x3, paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: colors.suggestion },
  suggestText: { ...text('labelSm'), color: colors.suggestionText, flexShrink: 1 },
  empty: { backgroundColor: colors.surfaceLow, borderRadius: radius.card, padding: space.lg, gap: space.sm },
  hero: { gap: space.xs },
  heroOver: { ...text('overline'), color: colors.onHeroMuted },
  heroStore: { ...text('titleLg'), color: colors.onHero },
  heroRow: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  heroTotal: { ...text('headline'), color: colors.onHero, flexShrink: 1 },
  heroUnit: { ...text('title'), color: colors.onHeroMuted },
  heroLine: { ...text('bodySm'), color: colors.onHero },
  heroSmall: { ...text('caption'), color: colors.onHeroMuted, marginTop: space.sm },
  storeBtns: { gap: space.xs, marginTop: space.sm },
  storeBtn: { minHeight: space.x3, borderRadius: radius.sm, backgroundColor: colors.heroRaised, paddingHorizontal: space.md, paddingVertical: space.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  storeBtnOn: { backgroundColor: colors.selectedStore },
  storeName: { ...text('label'), color: colors.onHeroMuted, flex: 1 },
  storeTotal: { ...text('priceRow'), color: colors.onHero },
  storeOn: { color: colors.selectedStoreText },
  line: { flexDirection: 'row', alignItems: 'center', paddingRight: space.xs },
  hair: { position: 'absolute', top: 0, left: space.md, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: colors.line },
  lineMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: size.rowDense, paddingVertical: space.sm, paddingLeft: space.md },
  box: { width: size.icon, height: size.icon, borderRadius: radius.sm, borderWidth: 2, borderColor: colors.outline, alignItems: 'center', justifyContent: 'center' },
  boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  struck: { textDecorationLine: 'line-through', color: colors.muted },
  best: { color: colors.sky, fontFamily: text('label').fontFamily },
  dim: { color: colors.muted },
}));
