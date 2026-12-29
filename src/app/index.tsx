// Accueil: the « bch7al … ? » question first, then the month in one night-ink block,
// the last trips, and what moved. One primary action (the + in the bar).
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Pressable, ScrollView, Text, View } from 'react-native';
import { ProductThumbnail } from '@/components/product-thumbnail';
import { Mark } from '@/components/brand';
import { Icon } from '@/components/icon';
import { FadeIn, useReducedMotion } from '@/components/motion';
import { ChangeChip, Empty, Group, HeroPattern, IconButton, Notice, PriceChip, Row, Screen, SectionHeader, Tile, openNewTrip, s as ui, t } from '@/components/ui';
import { getPref, listCount, listTrips, monthStats, monthSummary, previousMonth, type MonthStats, type TripRow } from '@/db';
import { addDays, currentMonth, longDate, money, moneyShort, monthLabel, pct, pctChange, plural, todayIso } from '@/format';
import { useSQLiteContext } from '@/sqlite';
import { colors, currentScheme, sheet, text, useTheme } from '@/theme';
import { brand, radius, referenceAccent, referencePalette, size, space } from '@/tokens';

function AnimatedTotal({ value }: { value: number }) {
  const reduce = useReducedMotion();
  const animated = useRef(new Animated.Value(0)).current;
  const [display, setDisplay] = useState(reduce ? value : 0);
  useEffect(() => {
    const listener = animated.addListener(({ value: current }) => setDisplay(current));
    if (reduce) {
      animated.setValue(value);
    } else {
      animated.setValue(0);
      Animated.timing(animated, { toValue: value, duration: 650, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
    }
    return () => { animated.stopAnimation(); animated.removeListener(listener); };
  }, [animated, reduce, value]);
  return <Text style={st.heroTotal} accessibilityElementsHidden importantForAccessibility="no">{moneyShort(display)}</Text>;
}

export default function Home() {
  useTheme();
  const db = useSQLiteContext();
  const [stats, setStats] = useState<MonthStats | null>(null);
  const [trips, setTrips] = useState<TripRow[] | null>(null);
  const [budget, setBudget] = useState<number | null>(null);
  const [toBuy, setToBuy] = useState(0);
  const [needBackup, setNeedBackup] = useState(false);
  const [recap, setRecap] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      (async () => {
        const last = previousMonth(currentMonth());
        const [st, lastTrips, b, n, saved, before] = await Promise.all([
          monthStats(db, currentMonth()),
          listTrips(db, undefined, 3),
          getPref(db, 'budget'),
          listCount(db),
          getPref(db, 'lastBackup'),
          new Date().getDate() <= 7 ? monthSummary(db, last) : Promise.resolve({ trips: 0 }),
        ]);
        if (!alive) return;
        setLoadError(false);
        setStats(st);
        setTrips(lastTrips);
        setBudget(b && Number(b) > 0 ? Number(b) : null);
        setToBuy(n);
        // Data lives only on the phone: nudge after 30 days without a backup (or 3 trips and none).
        setNeedBackup(saved ? addDays(saved, 30) < todayIso() : lastTrips.length >= 3);
        setRecap(new Date().getDate() <= 7 && before.trips > 0 ? last : null);
      })().catch(() => { if (alive) setLoadError(true); });
      return () => { alive = false; };
    }, [db]),
  );

  const month = currentMonth();
  const vsPrev = stats ? pctChange(stats.prevTotal, stats.total) : null;
  const moves = (stats?.moves ?? []).filter((m) => Math.abs(m.change) >= 0.05).slice(0, 3);
  const budgetPercent = budget && stats ? Math.round(stats.total / budget * 100) : 0;
  const empty = trips !== null && trips.length === 0;

  return (
    <Screen tab="home" listSize={toBuy}>
      <ScrollView contentContainerStyle={st.content}>
        <View style={st.head}>
          <Mark size={size.touch} fill={colors.action} stroke={brand.white} />
          <View style={ui.flex}>
            <Text style={st.brand} accessibilityLabel="bch7al">bch7al?</Text>
            <Text style={t.meta}>3ref taman, chri mzyan.</Text>
          </View>
          <IconButton icon="settings" label="Réglages" onPress={() => router.push('/settings')} />
        </View>

        <Pressable
          accessibilityRole="search"
          accessibilityLabel="bch7al ? Chercher le prix d'un produit"
          onPress={() => router.push('/ask')}
          style={({ pressed }) => [st.ask, pressed && ui.pressed]}
        >
          <Icon name="search" color={colors.muted} />
          <Text style={st.askHint} numberOfLines={1}>bch7al le lait, l'huile, le thé…</Text>
          <Text style={st.askQ}>?</Text>
        </Pressable>

        {empty ? (
          <FadeIn>
            <Empty
              icon="receipt"
              darija="Mazal ma tqdditi walou"
              title="Note ta première course"
              text="Scanne ton ticket ou note tes achats à la main. Ton historique de prix se construit tout seul, sur ce téléphone."
              action={{ label: 'Scanner mon premier ticket', icon: 'scan', onPress: () => openNewTrip('scan') }}
            />
          </FadeIn>
        ) : stats ? (
          <FadeIn>
            <View style={st.hero}>
              <HeroPattern />
              <Pressable accessibilityRole="button" accessibilityLabel={`${monthLabel(month)} : ${money(stats.total)} dirhams`} onPress={() => router.replace('/month')} style={({ pressed }) => [st.heroSummary, pressed && ui.pressedSoft]}>
                <View style={st.heroTop}>
                  <Text style={st.heroOver}>DÉPENSES · {monthLabel(month).toUpperCase()}</Text>
                  <Icon name="next" size={size.iconDense} color={colors.onHeroMuted} />
                </View>
                <View style={st.heroRow}>
                  <AnimatedTotal value={stats.total} />
                  <Text style={st.heroUnit}>DH</Text>
                </View>
                <View style={st.heroMeta}>
                  {vsPrev !== null && stats.prevTotal > 0 ? (
                    <PriceChip onHero dir={Math.abs(vsPrev) < 0.5 ? 'same' : vsPrev > 0 ? 'up' : 'down'} label={`${vsPrev >= 0 ? '+' : '−'}${pct(vsPrev)} vs ${monthLabel(previousMonth(month)).replace(/ \d{4}$/, '').toLowerCase()}`} />
                  ) : null}
                  <Text style={st.heroMetaText}>{plural(stats.trips, 'course', 'courses')} ce mois</Text>
                </View>
              </Pressable>
              {budget ? (
                <Pressable style={({ pressed }) => [st.budget, pressed && ui.pressedSoft]} accessibilityRole="button" accessibilityHint="Ouvre les réglages" onPress={() => router.push('/settings')}>
                  <View style={st.budgetHeading}>
                    <Text style={st.budgetLabel}>{stats.total > budget ? 'Budget dépassé de' : 'Budget restant ·'} {moneyShort(Math.abs(budget - stats.total))} DH</Text>
                    <Text style={st.budgetLabel}>{budgetPercent} %</Text>
                  </View>
                  <View style={st.budgetTrack}>
                    <View style={[st.budgetFill, { width: `${Math.min(100, (stats.total / budget) * 100)}%` }]} />
                  </View>
                  <View style={st.budgetHeading}>
                    <Text style={st.budgetLabel}>sur un budget de {moneyShort(budget)} DH</Text>
                    <Text style={st.budgetLabel}>Ajuster le budget →</Text>
                  </View>
                </Pressable>
              ) : null}
            </View>
          </FadeIn>
        ) : <View style={st.hero}>{!loadError ? <ActivityIndicator color={colors.onHero} /> : null}<Text style={st.heroMetaText}>{loadError ? 'Impossible de charger les données.' : 'Chargement de tes courses…'}</Text></View>}

        {toBuy > 0 ? <Notice subtle icon="list" text={`${plural(toBuy, 'article', 'articles')} sur ta liste de courses`} onPress={() => router.replace('/list')} /> : null}
        {needBackup ? <Notice subtle icon="export" text="Sauvegarde tes courses" onPress={() => router.push('/settings')} /> : null}
        {recap ? <Notice icon="month" text={`Ton mois de ${monthLabel(recap).replace(/ \d{4}$/, '').toLowerCase()} est prêt`} onPress={() => router.replace(`/month?month=${recap}`)} /> : null}

        {trips && trips.length > 0 ? (
          <FadeIn index={1}>
            <SectionHeader compact title="Dernières courses" action="Tout voir" onAction={() => router.push('/trips')} />
            <Group style={st.group}>
              {trips.map((trip) => (
                <Row
                  key={trip.id}
                  first
                  dense
                  label={`${trip.store}, ${longDate(trip.date)}, ${money(trip.total)} dirhams`}
                  onPress={() => router.push(`/trip/${trip.id}`)}
                  leading={<Tile kind="store" text={trip.store} />}
                  multiline
                  title={trip.store}
                  meta={`${longDate(trip.date)} · ${plural(trip.n, 'article', 'articles')}`}
                  price={money(trip.total)}
                  unit="DH"
                />
              ))}
            </Group>
          </FadeIn>
        ) : null}

        {moves.length > 0 ? (
          <FadeIn index={2}>
            <SectionHeader compact title="Ça a bougé ce mois" action="Voir les produits" onAction={() => router.replace('/products?sort=moves')} />
            <Group style={st.group}>
              {moves.map((m) => (
                <Row
                  key={m.id}
                  first
                  dense
                  label={m.name}
                  onPress={() => router.push(`/product/${m.id}`)}
                  leading={<ProductThumbnail name={m.name} />}
                  multiline
                  title={m.name}
                  meta={`avant ${money(m.before)} DH`}
                  price={money(m.now)}
                  unit="DH"
                  chip={<ChangeChip from={m.before} to={m.now} />}
                />
              ))}
            </Group>
          </FadeIn>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const st = sheet(() => ({
  content: { paddingHorizontal: size.screen, paddingTop: space.lg, paddingBottom: space.section, gap: space.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginBottom: space.xs },
  brand: { ...text('titleLg'), fontFamily: text('headline').fontFamily, color: colors.ink },
  ask: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 60, paddingLeft: space.lg, paddingRight: space.xl, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surfaceContainer },
  askHint: { flex: 1, ...text('body'), color: colors.faint },
  askQ: { ...text('headlineSm'), color: colors.primary },
  hero: { borderRadius: radius.card, overflow: 'hidden', borderWidth: 1, borderColor: currentScheme() === 'dark' ? colors.line : colors.hero, backgroundColor: colors.hero, padding: space.lg, gap: space.md, marginTop: space.xs },
  group: { borderWidth: 1, borderColor: colors.line },
  heroSummary: { gap: space.xs },
  heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  heroOver: { ...text('overline'), color: colors.onHeroMuted },
  heroRow: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  heroTotal: { ...text('priceHero'), color: colors.onHero },
  heroUnit: { ...text('title'), color: colors.onHeroMuted },
  heroMeta: { flexDirection: 'row', alignItems: 'center', gap: space.md, flexWrap: 'wrap' },
  heroMetaText: { ...text('bodySm'), color: colors.onHeroMuted },
  budget: { gap: space.xs, padding: space.md, borderRadius: radius.md, backgroundColor: referencePalette[currentScheme()].budgetSurface },
  budgetHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: space.sm },
  budgetLabel: { ...text('caption'), color: referencePalette[currentScheme()].budgetInk },
  budgetTrack: { height: space.sm, borderRadius: radius.pill, backgroundColor: referencePalette[currentScheme()].budgetTrack, overflow: 'hidden' },
  budgetFill: { height: space.sm, borderRadius: radius.pill, backgroundColor: referenceAccent.budgetFill },
}));
