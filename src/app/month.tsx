import { ProductThumbnail } from '@/components/product-thumbnail';
// Mois (tab) — actual expenditure, comparable regular-price movement and estimated price effect.
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { FadeIn } from '@/components/motion';
import { Bars, ChangeChip, Empty, Group, HeroPattern, IconButton, PriceChip, Row, Screen, ScreenTitle, SectionHeader, Tile, openNewTrip, s as ui, t } from '@/components/ui';
import { listMonths, monthRecap, monthStats, weekSpend, type MonthRecap, type MonthStats } from '@/db';
import { currentMonth, money, moneyShort, monthLabel, pct, pctChange, plural, qtyLabel } from '@/format';
import { useSQLiteContext } from '@/sqlite';
import { colors, price as pc, sheet, text, useTheme } from '@/theme';
import { radius, size, space } from '@/tokens';

const WEEK_MAX = 72;

export default function Month() {
  useTheme();
  const db = useSQLiteContext();
  const params = useLocalSearchParams<{ month?: string }>();
  const [months, setMonths] = useState<string[] | null>(null);
  const [month, setMonth] = useState(params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : currentMonth());
  const [stats, setStats] = useState<MonthStats | null>(null);
  const [recap, setRecap] = useState<MonthRecap | null>(null);
  const [weeks, setWeeks] = useState<number[]>([0, 0, 0, 0]);
  const [loadError, setLoadError] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      (async () => {
        const all = await listMonths(db);
        const shown = all.includes(month) || all.length === 0 ? month : all[0];
        const res = await monthStats(db, shown);
        if (!alive) return;
        const [rec, w] = await Promise.all([monthRecap(db, shown, res), weekSpend(db, shown)]);
        if (!alive) return;
        setLoadError(false);
        setMonths(all);
        setMonth(shown);
        setStats(res);
        setRecap(rec);
        setWeeks(w);
      })().catch(() => { if (alive) setLoadError(true); });
      return () => { alive = false; };
    }, [db, month]),
  );

  if (months && months.length === 0) {
    return (
      <Screen tab="month">
        <ScreenTitle title="Ton mois" />
        <View style={st.pad}>
          <Empty icon="month" darija="Mazal ma kayn walou" title="Pas encore de chiffres" text="Ton mois apparaît dès ta première course : total, ce qui a monté, et où ton argent est parti." action={{ label: 'Nouvelle course', icon: 'plus', onPress: () => openNewTrip('manual') }} />
        </View>
      </Screen>
    );
  }
  if (!stats || !recap || !months || stats.month !== month) return <Screen tab="month"><ScreenTitle title="Ton mois" /><View style={st.pad}><ActivityIndicator color={colors.primary} /><Text style={t.meta}>{loadError ? 'Impossible de charger les données.' : 'Chargement de tes statistiques…'}</Text></View></Screen>;

  const i = months.indexOf(month);
  const older = months[i + 1];
  const newer = i > 0 ? months[i - 1] : undefined;
  const vsPrev = pctChange(stats.prevTotal, stats.total);
  const prevName = monthLabel(older ?? month).replace(/ \d{4}$/, '').toLowerCase();


  return (
    <Screen tab="month">
      <ScreenTitle
        title="Ton mois"
        meta={monthLabel(month)}
        right={
          <View style={st.switch}>
            <IconButton icon="back" label="Mois précédent" tone="surface" disabled={!older} onPress={() => older && setMonth(older)} />
            <IconButton icon="next" label="Mois suivant" tone="surface" disabled={!newer} onPress={() => newer && setMonth(newer)} />
          </View>
        }
      />
      <ScrollView contentContainerStyle={st.content}>
        <FadeIn>
          <View style={[ui.summary, st.hero]}>
            <HeroPattern />
            <View style={st.heroRow}>
              <Text style={st.heroTotal} adjustsFontSizeToFit numberOfLines={1}>{money(stats.total)}</Text>
              <Text style={st.heroUnit}>DH</Text>
            </View>
            <View style={st.heroMeta}>
              <Text style={st.heroText}>{plural(stats.trips, 'course', 'courses')} · {plural(recap.items, 'article', 'articles')}</Text>
              {vsPrev !== null && stats.prevTotal > 0 ? <PriceChip onHero dir={Math.abs(vsPrev) < 0.5 ? 'same' : vsPrev > 0 ? 'up' : 'down'} label={`${vsPrev >= 0 ? '+' : '−'}${pct(vsPrev)} vs ${prevName}`} /> : null}
            </View>
            {stats.compared > 0 && Math.abs(stats.priceEffect) >= 0.01 ? (
              <View style={st.split}>
                <Text style={st.splitTitle}>Effet estimé des prix hors promo</Text>
                <SplitLine label="Produits comparables" value={stats.priceEffect} />
              </View>
            ) : null}
          </View>
        </FadeIn>

        {recap.drop || recap.rise ? (
          <View style={st.tiles}>
            {recap.rise ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Ce qui a monté : ${recap.rise.name}`} onPress={() => router.push(`/product/${recap.rise!.id}`)} style={({ pressed }) => [st.tile, { backgroundColor: colors.riseCard }, pressed && ui.pressedSoft]}>
                <View style={st.tileContent}>
                  <Text style={[st.tileOver, { color: colors.riseAccent }]}>CE QUI A MONTÉ</Text>
                  <Text style={[st.tileName, { color: colors.onHero }]}>{recap.rise.name}</Text>
                  <Text style={[st.tileMeta, { color: colors.onHero }]}>{money(recap.rise.before)} → {money(recap.rise.now)} DH</Text>
                </View>
                <Text style={[st.tileNum, { color: colors.onHero, backgroundColor: colors.riseBadge }]}>▲ +{pct(recap.rise.change)}</Text>
              </Pressable>
            ) : null}
            {recap.drop ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Bonne surprise : ${recap.drop.name}`} onPress={() => router.push(`/product/${recap.drop!.id}`)} style={({ pressed }) => [st.tile, { backgroundColor: colors.dropCard }, pressed && ui.pressedSoft]}>
                <View style={st.tileContent}>
                  <Text style={[st.tileOver, { color: pc.downFg }]}>BONNE SURPRISE</Text>
                  <Text style={[st.tileName, { color: pc.downFg }]}>{recap.drop.name}</Text>
                  <Text style={[st.tileMeta, { color: pc.downFg }]}>{money(recap.drop.before)} → {money(recap.drop.now)} DH</Text>
                </View>
                <Text style={[st.tileNum, { color: pc.downFg, backgroundColor: colors.dropBadge }]}>▼ −{pct(recap.drop.change)}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        <SectionHeader compact title="Évolution de tes prix" />
        {stats.inflation === null ? (
          <Text style={[t.body, st.sub]}>Pas assez de prix hors promo antérieurs pour comparer ce mois.</Text>
        ) : (
          <>
            <View style={st.infl}>
              <Text style={st.inflNum}>{stats.inflation >= 0 ? '+' : '−'}{pct(stats.inflation)}</Text>
              <Text style={[t.body, ui.flex]}>Variation estimée du panier comparable hors promo, sur {plural(stats.compared, 'produit', 'produits')}.</Text>
            </View>
            {stats.moves.length > 0 ? (
              <Group>
                {stats.moves.slice(0, 4).map((m, k) => (
                  <Row key={m.id} first={k === 0} multiline label={m.name} onPress={() => router.push(`/product/${m.id}`)} leading={<ProductThumbnail name={m.name} />} title={m.name} meta={`avant ${money(m.before)} DH`} price={money(m.now)} unit="DH" chip={<ChangeChip from={m.before} to={m.now} />} />
                ))}
              </Group>
            ) : null}
          </>
        )}

        <SectionHeader compact title="Par magasin" />
        <View style={st.card}>
          <Bars rows={stats.byStore.map((x) => ({ key: x.store, label: x.store, value: x.total, meta: plural(x.trips, 'course', 'courses') }))} />
          {recap.bestStore ? (
            <Text style={t.body}><Text style={st.strong}>{recap.bestStore.store}</Text>  : écart estimé de {money(recap.bestStore.saved)} DH par rapport aux prix hors promo observés ailleurs ce mois-ci.</Text>
          ) : null}
        </View>

        <SectionHeader compact title="Dépenses par semaine" />
        <WeeklySpend weeks={weeks} />

        <SectionHeader compact title="Là où part ton argent" />
        <Group>
          {stats.topProducts.map((p, k) => (
            <Row key={p.id} first={k === 0} multiline label={p.name} onPress={() => router.push(`/product/${p.id}`)} leading={<ProductThumbnail name={p.name} />} title={p.name} meta={`${qtyLabel(p.qty, p.unit)}${p.unit === 'kg' || p.unit === 'L' ? '' : ` ${p.unit}${p.qty > 1 ? 's' : ''}`}`} price={money(p.total)} unit="DH" />
          ))}
        </Group>

        <Group style={st.gap}>
          <Row first label="Toutes les courses" onPress={() => router.push('/trips')} leading={<Tile text="" icon="receipt" />} title="Toutes les courses" meta="par mois, à modifier ou supprimer" />
        </Group>
      </ScrollView>
    </Screen>
  );
}

function WeeklySpend({ weeks }: { weeks: number[] }) {
  const peak = Math.max(...weeks, 1);
  const width = 320;
  const step = width / weeks.length;
  const points = weeks.map((v, i) => ({ x: step * (i + 0.5), y: space.sm + WEEK_MAX * (1 - v / peak) }));
  const line = points.map(({ x, y }, i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const bottom = WEEK_MAX + space.lg;
  return (
    <View style={st.weekCard} accessible accessibilityLabel={weeks.map((w, k) => `Semaine ${k + 1} : ${money(w)} DH`).join(', ')}>
      <Svg width="100%" height={bottom} viewBox={`0 0 ${width} ${bottom}`} preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="spending" x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0%" stopColor={pc.chartAccent} stopOpacity={0.22} />
            <Stop offset="100%" stopColor={pc.chartAccent} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Path d={`${line} L${width - step / 2} ${bottom} L${step / 2} ${bottom} Z`} fill="url(#spending)" />
        <Path d={line} fill="none" stroke={pc.chartAccent} strokeWidth={2} />
        {points.map(({ x, y }) => <Circle key={x} cx={x} cy={y} r={4} fill={colors.surface} stroke={pc.chartAccent} strokeWidth={2} />)}
      </Svg>
      <View style={st.weeks}>
        {weeks.map((w, k) => (
          <View key={k} style={st.week}>
            <Text style={t.meta}>Sem. {k + 1}</Text>
            <Text adjustsFontSizeToFit numberOfLines={1} style={st.weekValue}>{w > 0 ? moneyShort(Math.round(w)) : '–'}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function SplitLine({ label, value }: { label: string; value: number }) {
  const dir = Math.abs(value) < 0.5 ? 'same' : value > 0 ? 'up' : 'down';
  return (
    <View style={st.splitLine}>
      <PriceChip onHero dir={dir} label={`${value >= 0 ? '+' : '−'}${moneyShort(Math.round(Math.abs(value)))} DH`} />
      <Text style={st.heroText}>{label}</Text>
    </View>
  );
}

const st = sheet(() => ({
  pad: { paddingHorizontal: size.screen },
  content: { paddingHorizontal: size.screen, paddingBottom: space.section, gap: space.md },
  switch: { flexDirection: 'row', gap: space.sm },
  hero: { padding: space.xl, gap: space.sm },
  heroRow: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  heroTotal: { flexShrink: 1, ...text('display'), color: colors.onHero },
  heroUnit: { ...text('title'), color: colors.onHeroMuted },
  heroMeta: { alignItems: 'flex-start', gap: space.sm },
  heroText: { ...text('bodySm'), color: colors.onHeroMuted, flexShrink: 1 },
  split: { gap: space.sm, marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: colors.heroRaised },
  splitTitle: { ...text('titleSm'), color: colors.onHero },
  splitLine: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  tiles: { gap: space.sm },
  tile: { borderRadius: radius.md, padding: space.md, gap: space.sm, flexDirection: 'row', alignItems: 'center' },
  tileContent: { flex: 1, minWidth: 0, gap: space.xxs },
  tileOver: { ...text('overline') },
  tileName: { ...text('title') },
  tileNum: { ...text('titleSm'), paddingVertical: space.xxs, paddingHorizontal: space.sm, borderRadius: radius.pill },
  tileMeta: { ...text('caption') },
  sub: { paddingHorizontal: space.xs },
  infl: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  inflNum: { ...text('headline'), color: colors.ink },
  card: { backgroundColor: colors.surfaceContainer, borderRadius: radius.card, padding: space.lg, gap: space.lg },
  strong: { fontFamily: text('title').fontFamily, color: colors.ink },
  weekCard: { paddingVertical: space.md, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  weeks: { flexDirection: 'row' },
  week: { flex: 1, alignItems: 'center', gap: space.xs },
  weekValue: { ...text('priceUnit'), color: colors.ink },
  gap: { marginTop: space.section },
}));
