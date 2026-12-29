// Nouvelle course / Modifier: log fast in the shop (typed), or review a scanned ticket.
// After a scan: only « N articles lus · Ticket X DH », a dashed « à vérifier » note when the
// lines don't add up, a retry card when Gemini fails, and « Même produit que … ? » for
// receipt spellings close to a known product (the answer is remembered as an alias).
import { router, useLocalSearchParams } from 'expo-router';
import * as Linking from 'expo-linking';
import { productSearchUrl } from '@/product-search';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ScrollViewInstance, TextInputInstance } from 'react-native';
import { Alert } from '@/alert';
import { Icon } from '@/components/icon';
import { DateSheet } from '@/components/calendar';
import { Pop, useReducedMotion } from '@/components/motion';
import { showToast } from '@/components/toast';
import { Button, CheckChip, Field, Group, IconButton, Pill, PriceChip, Screen, Tile, TopBar, VerdictChip, s as ui, t } from '@/components/ui';
import { addAlias, findProduct, getPref, getTrip, listProducts, listReceiptAliases, listStores, saveTrip, setPref, type ProductRow } from '@/db';
import { addDays, cleanName, dh, hasArabicLetters, longDate, money, parseNumber, perUnit, plural, productConflict, productKey, qty as fmtQty, qtyLabel, todayIso, verdict } from '@/format';
import { receiptMemory } from '@/receipt-matching';
import { authorizeScan, disclosure } from '@/security/consent';
import { privateScan, secureScanConfigured } from '@/security/secure-scan';
import { takePendingPhoto, readPhoto, scanAvailable, scanReceipt, type Photo, type ScanResult } from '@/scan';
import { useSQLiteContext } from '@/sqlite';
import { bubble, colors, DEFAULT_STORES, floatShadow, price as pc, sheet, text, UNITS, useTheme } from '@/theme';
import { radius, size, space } from '@/tokens';

/** `last` = usual price of the product (or null: nothing to compare). */
type Line = {
  id: number; name: string; unit: string; qty: number; unitPrice: number; last: number | null; known: boolean;
  scanned?: boolean; unnamed?: boolean; otherUnit?: boolean; promo?: boolean;
  /** receipt spelling to remember as an alias once saved */
  raw?: string;
  /** Original printed label for the receipt review, independent of alias matching. */
  receiptName?: string;
  productCode?: string;
  matchedProduct?: { id: number; name: string };
  confirmedReceiptAlias?: string;
  normalizeFrom?: { id: number; name: string; confirmed?: boolean };
  nameConflict?: boolean;
  /** An exact name collision or unconfirmed translated match needs an explicit decision. */
  reviewRequired?: boolean;
  /** a known product this receipt spelling looks like */
  suggest?: { id: number; name: string; unit: string; avg: number | null };
};
type NewLine = Omit<Line, 'id'>;
type ScanState = { count: number; total: number | null; lines: number; missing: number; unnamed: number; warning?: string; photo?: Photo; failed?: boolean; reviewWarnings?: string[]; engine?: ScanResult['engine']; model?: string };
let nextLineId = 1;

const isMeasured = (unit: string) => unit === 'kg' || unit === 'L';
const stepFor = (unit: string) => (isMeasured(unit) ? 0.25 : 1);
const smallUnit = (unit: string) => (unit === 'L' ? 'mL' : 'g');

function ScanProgress({ visible, stage }: { visible: boolean; stage: 'preparation' | 'lecture' | 'verification' }) {
  const reduce = useReducedMotion();
  const movement = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!visible || reduce) { movement.stopAnimation(); movement.setValue(0); return; }
    const animation = Animated.loop(Animated.sequence([
      Animated.timing(movement, { toValue: 1, duration: 1400, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(movement, { toValue: 0, duration: 1400, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]));
    animation.start();
    return () => { animation.stop(); movement.setValue(0); };
  }, [visible, reduce, movement]);
  const steps = ['Préparation de la photo', 'Lecture du ticket', 'Vérification des articles'];
  const active = stage === 'preparation' ? 0 : stage === 'lecture' ? 1 : 2;
  return <Modal visible={visible} animationType="fade" onRequestClose={() => {}}>
    <View style={st.fullScan} accessibilityViewIsModal>
      <Animated.View style={{ transform: [{ translateY: movement.interpolate({ inputRange: [0, 1], outputRange: [0, -9] }) }] }}>
        <Image source={require('../../../assets/scan-illustration.png')} style={st.fullScanImage} resizeMode="contain" accessibilityIgnoresInvertColors />
      </Animated.View>
      <Text style={t.name}>Lecture de ton ticket</Text>
      <View accessibilityLiveRegion="polite" style={st.fullScanSteps}>
        {steps.map((label, index) => <Text key={label} style={[t.body, { color: index === active ? colors.primary : colors.muted }]}>{index < active ? '✓' : index === active ? '●' : '○'}  {label}{index === active ? '…' : ''}</Text>)}
      </View>
      <Text style={t.meta}>Cela peut prendre un moment. Tu pourras vérifier les articles ensuite.</Text>
    </View>
  </Modal>;
}

export default function TripForm() {
  const { scheme } = useTheme();
  const reduceMotion = useReducedMotion();
  const db = useSQLiteContext();
  const params = useLocalSearchParams<{ id?: string; scan?: string }>();
  const editId = params.id ? Number(params.id) : undefined;

  const [stores, setStores] = useState<string[]>(DEFAULT_STORES);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [store, setStore] = useState('');
  const [otherStore, setOtherStore] = useState(false);
  const [date, setDate] = useState(todayIso());
  const [items, setItems] = useState<Line[]>([]);
  const [lookup, setLookup] = useState<{ id: number; name: string } | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  /** Droit de timbre: a tax on cash payments, kept on the trip, never a product. */
  const [stampText, setStampText] = useState('');
  const [discountText, setDiscountText] = useState('');
  const [stampPrompt, setStampPrompt] = useState(false);
  const stampValue = parseNumber(stampText);
  const stamp = stampValue > 0 ? Math.round(stampValue * 100) / 100 : 0;
  const discountValue = parseNumber(discountText);
  const discount = discountValue > 0 ? Math.round(discountValue * 100) / 100 : 0;
  const stampRef = useRef<TextInputInstance>(null);
  const stampY = useRef(0);
  const [name, setName] = useState('');
  const [editingScan, setEditingScan] = useState<Line | null>(null);
  const [unit, setUnit] = useState<string>(UNITS[0]);
  const [unitPicked, setUnitPicked] = useState(false);
  const [price, setPrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [small, setSmall] = useState(false);
  const [priceMode, setPriceMode] = useState<'unit' | 'total'>('unit');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanStage, setScanStage] = useState<'preparation' | 'lecture' | 'verification' | null>(null);
  const [scan, setScan] = useState<ScanState | null>(null);
  const [scanRows, setScanRows] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const nameRef = useRef<TextInputInstance>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const formY = useRef(0);
  /** The last ticket photo, so « Réessayer » works whatever went wrong after the photo. */
  const lastPhoto = useRef<Photo | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [known, used, existing] = await Promise.all([listProducts(db, '', 'frequent'), listStores(db), editId ? getTrip(db, editId) : Promise.resolve(null)]);
      if (!alive) return;
      setProducts(known);
      setLoaded(true);
      const keys = new Set(used.map(productKey));
      setStores([...used, ...DEFAULT_STORES.filter((d) => !keys.has(productKey(d)))]);
      if (existing) {
        setStore(existing.trip.store);
        setDate(existing.trip.date);
        setStampText(existing.trip.stamp ? money(existing.trip.stamp) : '');
        setDiscountText(existing.trip.discount ? money(existing.trip.discount) : '');
        // Editing: comparing with "last time" would include this very trip, so it is not shown.
        setItems(existing.items.map((it) => ({ id: nextLineId++, name: it.name, unit: it.unit, qty: it.qty, unitPrice: it.unit_price, last: null, known: true, promo: !!it.promo })));
      } else {
        // No default store: the scan fills it, or it is picked by hand.
        setSetupOpen(!params.scan);
      }
    })();
    return () => { alive = false; };
  }, [db, editId, params.scan]);

  const byKey = useMemo(() => new Map(products.map((p) => [productKey(p.name), p])), [products]);
  const typedKey = productKey(name);
  const [typedMatches, setTypedMatches] = useState<{ key: string; exact: ProductRow | null; suggestions: ProductRow[] } | null>(null);
  useEffect(() => {
    if (!typedKey) return;
    let alive = true;
    const timer = setTimeout(() => {
      Promise.all([findProduct(db, name), listProducts(db, name, 'frequent', 12)])
        .then(([exact, suggestions]) => { if (alive) setTypedMatches({ key: typedKey, exact, suggestions }); })
        .catch(() => {});
    }, 150);
    return () => { alive = false; clearTimeout(timer); };
  }, [db, name, typedKey]);
  const resolved = typedMatches?.key === typedKey ? typedMatches : null;
  const match = byKey.get(typedKey) ?? resolved?.exact ?? undefined;
  const shownUnit = match && !unitPicked ? match.unit : unit;
  const sameUnit = !match || match.unit === shownUnit;
  const measured = isMeasured(shownUnit);

  const computed = (() => {
    const p = parseNumber(price);
    const typed = parseNumber(quantity);
    if (!(p >= 0) || !(typed > 0)) return null;
    const q = measured && small ? typed / 1000 : typed;
    const unitPrice = measured && priceMode === 'total' ? p / q : p;
    return { qty: Math.round(q * 1000) / 1000, unitPrice: Math.round(unitPrice * 10000) / 10000, paid: q * unitPrice };
  })();
  const hint = !editId && match && sameUnit && computed && price.trim() ? verdict(computed.unitPrice, match.avg_price) : null;

  const basketKeys = new Set(items.map((it) => productKey(it.name)));
  const suggestions = (resolved?.suggestions ?? products.filter(p => productKey(p.name).includes(typedKey)))
    .filter((p) => typedKey.length >= 2 && !basketKeys.has(productKey(p.name)) && p.last_price !== null && !/timbre/i.test(p.name))
    .slice(0, 6);

  /** Adds a line. Typed items merge with the same product; scanned ones stay separate so duplicates show. */
  const upsert = (line: NewLine, merge = true) => {
    const item: Line = { ...line, id: nextLineId++ };
    const key = productKey(item.name);
    setItems((cur) => {
      const i = merge ? cur.findIndex((x) => !x.scanned && !x.receiptName && productKey(x.name) === key && x.unit === item.unit && x.unitPrice === item.unitPrice && !!x.promo === !!item.promo) : -1;
      if (i < 0) return [...cur, item];
      const copy = [...cur];
      copy[i] = { ...copy[i], unitPrice: item.unitPrice, qty: copy[i].qty + item.qty };
      return copy;
    });
  };

  const resetForm = () => {
    setEditingScan(null); setName(''); setPrice(''); setQuantity('1'); setSmall(false); setPriceMode('unit'); setUnit(UNITS[0]); setUnitPicked(false); setError('');
  };

  const addTyped = () => {
    const clean = cleanName(name);
    if (!productKey(clean)) return setError("Écris le nom de l'article.");
    if (!computed) return setError(measured ? 'Écris le poids et le prix, par exemple 750 g et 6,50.' : 'Écris le prix, par exemple 12,50, et une quantité plus grande que zéro.');
    if (editingScan && productKey(editingScan.name) === productKey(clean) && editingScan.unit === shownUnit) {
      upsert({ ...editingScan, name: clean, qty: computed.qty, unitPrice: computed.unitPrice }, false);
    } else {
      upsert({ name: match ? match.name : clean, unit: shownUnit, qty: computed.qty, unitPrice: computed.unitPrice, last: editId || !sameUnit ? null : match?.avg_price ?? null, known: !!match, receiptName: editingScan?.receiptName, productCode: editingScan?.productCode, raw: editingScan?.unit === shownUnit ? editingScan.receiptName : undefined }, !editingScan);
    }
    resetForm();
    nameRef.current?.focus();
  };

  const addSuggestion = (p: ProductRow) => {
    upsert({ name: p.name, unit: p.unit, qty: 1, unitPrice: p.last_price ?? 0, last: editId ? null : p.avg_price, known: true });
    setEditingScan(null);
    setName('');
    setError('');
    nameRef.current?.focus();
  };

  const update = (id: number, patch: Partial<Line>) => setItems((cur) => cur.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const changeQty = (id: number, direction: 1 | -1) =>
    setItems((cur) => cur.flatMap((it) => {
      if (it.id !== id) return [it];
      const next = Math.round((it.qty + direction * stepFor(it.unit)) * 1000) / 1000;
      return next <= 0 ? [] : [{ ...it, qty: next }];
    }));
  const removeLine = (id: number) => { setItems((cur) => cur.filter((x) => x.id !== id)); setLookup(cur => cur?.id === id ? null : cur); };

  /** Moves a basket line back into the form so its price, quantity or unit can be corrected. */
  const editLine = (it: Line) => {
    scrollRef.current?.scrollTo({ y: Math.max(0, formY.current - space.md), animated: true });
    nameRef.current?.focus();
    setEditingScan(it.scanned || it.receiptName ? it : null);
    setName(it.unnamed ? '' : it.name);
    setUnit(it.unit);
    setUnitPicked(true);
    setPriceMode('unit');
    setPrice(String(Math.round(it.unitPrice * 100) / 100).replace('.', ','));
    if (isMeasured(it.unit) && it.qty < 1) { setSmall(true); setQuantity(String(Math.round(it.qty * 1000))); }
    else { setSmall(false); setQuantity(fmtQty(it.qty)); }
    removeLine(it.id);
  };

  const acceptSuggest = (it: Line) => {
    if (!it.suggest) return;
    const conflict = productConflict(it, it.suggest) ?? (it.receiptName ? productConflict({ name: it.receiptName, unit: it.unit }, it.suggest) : null);
    if (conflict) { Alert.alert('Produits différents', conflict); return; }
    const same = it.suggest.unit === it.unit;
    update(it.id, {
      name: it.suggest.name, known: true, last: editId || !same ? null : it.suggest.avg,
      matchedProduct: same ? { id: it.suggest.id, name: it.suggest.name } : undefined,
      confirmedReceiptAlias: it.receiptName,
      // Also remember a reviewed French spelling when it is not already owned.
      // Do not learn the contradictory translation in an exact-name collision.
      raw: it.reviewRequired ? undefined : it.name,
      suggest: undefined, reviewRequired: false, nameConflict: false,
    });
  };

  // Explicit, user-initiated search. No Gemini request and no receipt photo is sent.
  const openLookup = async (it: Line) => {
    setLookup({ id: it.id, name: it.name });
    try {
      await Linking.openURL(productSearchUrl(it.receiptName ?? it.name, store, it.productCode));
    } catch {
      Alert.alert('Recherche indisponible', 'Impossible d’ouvrir le navigateur. Tu peux toujours corriger le nom ci-dessous.');
    }
  };
  const confirmLookup = async (it: Line, proposed: string) => {
    const clean = cleanName(proposed);
    if (!productKey(clean) || /t[il1]mbre/i.test(clean)) {
      Alert.alert('Nom invalide', 'Saisis le nom commercial du produit.'); return;
    }
    setLookupBusy(true);
    try {
      const target = await findProduct(db, clean);
      // A known line retains its identity; an unknown line may be linked to a known
      // product only by this explicit user confirmation and with matching units.
      const origin = it.normalizeFrom ?? it.matchedProduct;
      const original = origin ? await findProduct(db, origin.name) : null;
      if (origin && (!original || original.id !== origin.id || original.unit !== it.unit)) {
        Alert.alert('Produit modifié', 'Vérifie ce produit avant de changer son nom.'); return;
      }
      if (target && (target.unit !== it.unit || (original && target.id !== original.id))) {
        Alert.alert('Nom déjà utilisé', 'Un autre produit utilise ce nom. Les historiques ne seront pas fusionnés.'); return;
      }
      const aliasOwner = it.receiptName ? await findProduct(db, it.receiptName) : null;
      if (aliasOwner && aliasOwner.id !== (original ?? target)?.id) {
        Alert.alert('Libellé déjà utilisé', 'Ce libellé du ticket correspond déjà à un autre produit. Aucun historique ne sera modifié.'); return;
      }
      const conflict = productConflict(original ?? it, { name: clean, unit: it.unit })
        ?? (it.receiptName ? productConflict({ name: it.receiptName, unit: it.unit }, { name: clean, unit: it.unit }) : null);
      if (conflict) { Alert.alert('Produits différents', conflict); return; }
      const displayName = original ? clean : (target?.name ?? clean);
      update(it.id, {
        name: displayName, unnamed: false, known: !!(original || target),
        last: editId ? null : (original ?? target)?.avg_price ?? null,
        normalizeFrom: original ? { id: original.id, name: original.name, confirmed: true } : undefined,
        matchedProduct: original ?? target ?? undefined,
        confirmedReceiptAlias: it.receiptName,
        raw: undefined, nameConflict: false, suggest: undefined, reviewRequired: false,
      });
      setLookup(null);
    } catch {
      Alert.alert('Nom non enregistré', 'Réessaie avant d’enregistrer la course.');
    } finally { setLookupBusy(false); }
  };

  const total = items.reduce((sum, it) => sum + it.qty * it.unitPrice, 0) + stamp - discount;

  /** Fills the basket from a scan result (replacing an earlier scan's lines on retry). */
  const applyScan = async (res: ScanResult) => {
    setScanRows(res.rows);
    if (res.items.length === 0) {
      setScan({ count: 0, total: res.total, lines: 0, missing: 0, unnamed: 0, warning: res.warning, photo: res.photo, failed: true, engine: res.engine, model: res.model });
      return;
    }
    if (res.store) {
      const known = stores.find((x) => productKey(x) === productKey(res.store!));
      setOtherStore(!known);
      setStore(known ?? res.store);
      setSetupOpen(false);
    } else setSetupOpen(true);
    if (res.date && res.date <= todayIso()) setDate(res.date);
    // Read the complete local catalog (not the first 500 frequent products)
    // and aliases once, so Arabic/French recognition never depends on pagination.
    const [catalog, aliases] = await Promise.all([
      listProducts(db, '', 'name', -1), listReceiptAliases(db),
    ]);
    const recognize = receiptMemory(catalog, aliases);
    const lines: NewLine[] = [];
    for (const it of res.items) {
      const recognition = it.unnamed ? { exact: null, suggestion: null, reviewRequired: false } : recognize(it);
      const existing = recognition.exact;
      const matchedRaw = !!it.rawName && !!existing;
      let lineName = existing ? existing.name : it.name;
      // A known Arabic spelling must not override a valid French translation.
      // Keep the identity for price comparison and rename only after the user saves.
      let normalizeFrom: Line['normalizeFrom'];
      let nameConflict = false;
      if (existing && matchedRaw && hasArabicLetters(existing.name)
          && !hasArabicLetters(it.name) && productKey(it.name) && !productConflict(existing, it)) {
        normalizeFrom = { id: existing.id, name: existing.name };
        lineName = it.name;
        const target = byKey.get(productKey(lineName)) ?? await findProduct(db, lineName).catch(() => null);
        nameConflict = !!target && target.id !== existing.id;
      }
      const close = recognition.suggestion;
      lines.push({
        name: lineName, unit: it.unit, qty: it.qty, unitPrice: it.unitPrice,
        last: editId ? null : existing?.avg_price ?? null, known: !!existing, scanned: true, unnamed: it.unnamed,
        raw: !recognition.reviewRequired && it.rawName && productKey(it.rawName) !== productKey(lineName) ? it.rawName : undefined,
        receiptName: it.unnamed ? undefined : (it.rawName ?? it.name),
        productCode: it.productCode,
        matchedProduct: existing && existing.unit === it.unit ? { id: existing.id, name: existing.name } : undefined,
        normalizeFrom, nameConflict, reviewRequired: recognition.reviewRequired,
        suggest: close ? { id: close.id, name: close.name, unit: close.unit, avg: close.avg_price } : undefined,
      });
    }
    setItems((cur) => [...cur.filter((x) => !x.scanned), ...lines.map((l) => ({ ...l, id: nextLineId++ }))]);
    setStampText(res.stamp ? money(res.stamp) : '');
    setDiscountText(res.discount ? money(res.discount) : '');
    // Not read on the ticket: never guessed, the user is asked.
    if (!res.stamp && res.items.length > 0) {
      setStampPrompt(true);
    }
    const products_ = res.items;
    const units = products_.reduce((n, i) => n + (i.unit === 'pièce' && Number.isInteger(i.qty) ? i.qty : 1), 0);
    setScan({
      count: products_.length,
      total: res.total,
      lines: res.items.reduce((a, i) => a + i.qty * i.unitPrice, 0) + (res.stamp ?? 0) - (res.discount ?? 0),
      missing: res.expected !== null && res.expected > units ? res.expected - units : 0,
      unnamed: res.items.filter((i) => i.unnamed).length,
      warning: res.warning,
      engine: res.engine,
      model: res.model,
      reviewWarnings: res.reviewWarnings,
      photo: res.photo,
    });
  };

  const runScan = async (source: 'camera' | 'gallery' | 'photo' | 'retry') => {
    setError('');
    setLookup(null);
    setScanning(true);
    setScanStage(null);
    try {
      if ((privateScan && !secureScanConfigured) || !scanAvailable) {
        takePendingPhoto();
        setSetupOpen(true);
        setError('Lecture en ligne indisponible. Ajoute tes articles à la main.');
        return;
      }
      const allowed = !privateScan || await authorizeScan(db, () => new Promise<boolean>(resolve => {
        Alert.alert('Autoriser la lecture en ligne ?', disclosure, [
          { text: 'Saisie manuelle', style: 'cancel', onPress: () => resolve(false) },
          { text: 'J’accepte', onPress: () => resolve(true) },
        ], { cancelable: true, onDismiss: () => resolve(false) });
      }));
      if (!allowed) {
        takePendingPhoto();
        lastPhoto.current = undefined;
        setScan(null);
        setSetupOpen(true);
        return;
      }
      const model = privateScan ? await getPref(db, 'geminiModel') : null;
      const res = source === 'retry' ? (lastPhoto.current ? await readPhoto(db, lastPhoto.current, model, setScanStage) : null) : await scanReceipt(db, source, model, setScanStage);
      if (!res) return;
      setScanStage('verification');
      if (res.photo) lastPhoto.current = res.photo;
      if (res.model && res.model !== model) await setPref(db, 'geminiModel', res.model);
      await applyScan(res);
    } catch (e) {
      setScan({ count: 0, total: null, lines: 0, missing: 0, unnamed: 0, warning: String((e as Error).message ?? e), failed: true, photo: lastPhoto.current });
    } finally {
      setScanning(false);
    }
  };

  // Opened from the + menu or the camera: go straight to reading the ticket.
  const autoScan = useRef(false);
  useEffect(() => {
    if (!loaded || autoScan.current || editId || (params.scan !== 'camera' && params.scan !== 'gallery' && params.scan !== 'photo')) return;
    autoScan.current = true;
    runScan(params.scan);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const verdicts = items.map((it) => verdict(it.unitPrice, it.last));
  const n = (k: 'good' | 'normal' | 'high') => verdicts.filter((v) => v?.kind === k).length;

  const save = async () => {
    if (!cleanName(store)) { setSetupOpen(true); return setError('Choisis le magasin.'); }
    if (items.length === 0) return setError('Ajoute au moins un article.');
    if (items.some((it) => it.suggest)) return setError('Confirme ou refuse les produits suggérés avant d’enregistrer.');
    if (items.some((it) => it.reviewRequired)) return setError('Vérifie le nom des articles signalés (bouton Modifier).');
    if (items.some((it) => it.unnamed)) return setError('Écris le nom des articles marqués « Nom à écrire » (bouton Modifier).');
    if (stampText.trim() && !(stampValue >= 0)) return setError('Le droit de timbre doit être un montant, ex. 0,25.');
    if ((discountText.trim() && !(discountValue >= 0)) || total < 0) return setError('Vérifie le montant de la remise.');
    if (productKey(name) || price.trim()) return setError("Un article est en cours de saisie. Touche + pour l'ajouter, ou efface-le.");
    setSaving(true);
    try {
      await setPref(db, 'lastStore', cleanName(store));
      await saveTrip(db, { id: editId, store, date, stamp, discount, items: items.map((it) => ({ name: it.name, unit: it.unit, qty: it.qty, unitPrice: it.unitPrice, promo: it.promo, normalizeFrom: it.normalizeFrom, confirmedReceiptAlias: it.confirmedReceiptAlias })) });
      for (const it of items) {
        if (!it.raw || it.normalizeFrom) continue; // the transactional rename already preserves the original alias
        // Remembering a spelling is a bonus: the trip is already saved if this fails.
        try {
          const p = await findProduct(db, it.name);
          // A scan must not overwrite an existing alias or cross product units.
          const knownRaw = await findProduct(db, it.raw);
          if (p && p.unit === it.unit && !knownRaw) await addAlias(db, it.raw, p.id);
        } catch {}
      }
      showToast(editId ? 'Course modifiée' : `Bsse7a ! Course enregistrée · ${dh(total)}`);
      if (router.canGoBack()) router.back();
      else router.replace('/trips');
    } catch (e) {
      setSaving(false);
      Alert.alert("L'enregistrement a échoué", String((e as Error).message ?? e));
    }
  };

  const today = todayIso();
  const gap = scan && scan.total !== null && !scan.failed ? Math.abs(scan.total - scan.lines) : 0;
  const untranslated = items.filter((it) => it.scanned && hasArabicLetters(it.name)).length;

  return (
    <Screen>
      <TopBar
        title={editId ? 'Modifier la course' : 'Nouvelle course'}
        right={editId ? undefined : (
          <View style={st.headActions}>
            <IconButton icon="camera" label="Scanner le ticket" tone="surface" disabled={scanning} onPress={() => (scanAvailable ? router.replace('/camera') : runScan('camera'))} />
            <IconButton icon="gallery" label="Ticket depuis la galerie" tone="surface" disabled={scanning} onPress={() => runScan('gallery')} />
          </View>
        )}
      />
      <KeyboardAvoidingView style={ui.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView ref={scrollRef} contentContainerStyle={st.content} keyboardShouldPersistTaps="handled">
          <Pressable accessibilityRole="button" accessibilityLabel="Changer le magasin ou la date" accessibilityState={{ expanded: setupOpen }} onPress={() => setSetupOpen((o) => !o)} style={({ pressed }) => [st.summary, pressed && ui.pressed]}>
            <Tile kind="store" text={store || 'magasin'} />
            <View style={ui.flex}>
              <Text style={t.name} numberOfLines={1}>{cleanName(store) || 'Choisis le magasin'}</Text>
              <Text style={t.meta}>{date === today ? "Aujourd'hui" : longDate(date)}</Text>
            </View>
            <Icon name={setupOpen ? 'up' : 'down'} size={size.iconDense} color={colors.muted} />
          </Pressable>

          {setupOpen ? (
            <View style={st.setup}>
              <View style={st.dateRow}>
                <IconButton icon="back" label="Jour précédent" tone="surface" onPress={() => setDate(addDays(date, -1))} />
                <Pressable accessibilityRole="button" accessibilityLabel="Choisir la date dans le calendrier" onPress={() => setCalendarOpen(true)} style={({ pressed }) => [st.dateBox, pressed && ui.pressed]}>
                  <Text style={t.name}>{date === today ? "Aujourd'hui" : longDate(date)}</Text>
                  <View style={st.dateHint}>
                    <Icon name="month" size={size.iconInline} color={colors.primary} />
                    <Text style={[t.meta, { color: colors.primary }]}>{date === today ? longDate(date) : 'Changer la date'}</Text>
                  </View>
                </Pressable>
                <IconButton icon="next" label="Jour suivant" tone="surface" disabled={date >= today} onPress={() => setDate(addDays(date, 1))} />
              </View>
              <Text style={t.label}>OÙ AS-TU FAIT TES COURSES ?</Text>
              <View style={st.wrap}>
                {stores.map((x) => (
                  <Pill key={x} label={x} active={!otherStore && productKey(store) === productKey(x)} onPress={() => { setOtherStore(false); setStore(x); setError(''); setSetupOpen(false); }} />
                ))}
                <Pill label="Autre" icon="plus" active={otherStore} onPress={() => { setOtherStore(true); setStore(''); }} />
              </View>
              {otherStore ? <Field accessibilityLabel="Nom du magasin" value={store} onChangeText={setStore} placeholder="Nom du magasin" autoFocus returnKeyType="done" onSubmitEditing={() => setSetupOpen(false)} /> : null}
            </View>
          ) : null}

          {scan && !scanning ? (
            scan.failed ? (
              <View style={st.failCard} accessibilityLiveRegion="polite">
                <Image source={require('../../../assets/scan-illustration.png')} style={st.scanIllustration} resizeMode="contain" accessibilityIgnoresInvertColors />
                <View style={st.failHead}>
                  <Icon name="offline" color={colors.ink} />
                  <Text style={[t.name, ui.flex]}>Ticket non lu</Text>
                </View>
                <Text style={t.body}>{scan.warning ?? "Aucun article reconnu. Reprends la photo bien à plat, avec de la lumière."}</Text>
                <View style={st.failActions}>
                  {scan.photo ? <Button compact kind="primary" icon="retry" label="Réessayer" onPress={() => runScan('retry')} /> : null}
                  <Button compact kind="outline" icon="camera" label="Reprendre la photo" onPress={() => (scanAvailable ? router.replace('/camera') : runScan('camera'))} />
                  <Button compact kind="quiet" icon="manual" label="Saisir à la main" onPress={() => { setScan(null); nameRef.current?.focus(); }} />
                </View>
              </View>
            ) : (
              <View style={st.scanCard}>
                <View style={st.scanHead}>
                  <Icon name="receipt" color={colors.onPrimaryContainer} />
                  <Text style={st.scanText}>{plural(scan.count, 'article lu', 'articles lus')}{scan.total !== null ? ` · Ticket ${dh(scan.total)}` : ''}</Text>
                  {scanRows.length ? <IconButton icon="text" label="Voir le texte lu" onPress={() => Alert.alert('Texte lu sur le ticket', scanRows.join('\n'))} /> : null}
                </View>
                {scan.reviewWarnings?.map((warning, index) => <CheckChip key={index} label={warning} />)}
                {gap > 0.5 ? <CheckChip label={`Les lignes font ${dh(scan.lines)} : vérifie s'il en manque`} /> : null}
                {scan.missing > 0 ? <CheckChip label={`Le ticket compte ${scan.missing} article${scan.missing > 1 ? 's' : ''} de plus`} /> : null}
                {scan.unnamed > 0 ? <CheckChip label={`${scan.unnamed} nom${scan.unnamed > 1 ? 's' : ''} à écrire`} /> : null}
                {untranslated > 0 ? <CheckChip label={`${untranslated} traduction${untranslated > 1 ? 's' : ''} à vérifier`} /> : null}
                {scan.warning ? (
                  <View style={st.fallback}>
                    <Text style={[t.meta, ui.flex]}>{scan.warning}</Text>
                    {scan.photo ? <Button compact kind="quiet" icon="retry" label="Réessayer" onPress={() => runScan('retry')} /> : null}
                  </View>
                ) : null}
              </View>
            )
          ) : null}

          <View onLayout={(e) => { formY.current = e.nativeEvent.layout.y; }} style={st.form}>
            <Text style={t.label}>ARTICLE</Text>
            <Field ref={nameRef} autoFocus={!editId && !params.scan} accessibilityLabel="Nom de l'article" value={name} onChangeText={(v) => { setName(v); setError(''); }} placeholder="Ex. Farine 5kg" autoCapitalize="sentences" returnKeyType="next" />
            {suggestions.length > 0 ? (
              <View style={st.wrap}>
                {suggestions.map((p) => (
                  <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={`Ajouter ${p.name} à ${money(p.last_price ?? 0)} dirhams`} onPress={() => addSuggestion(p)} style={({ pressed }) => [st.suggest, pressed && ui.pressed]}>
                    <Text style={st.suggestText} numberOfLines={1}>{p.name}</Text>
                    <Text style={st.suggestPrice}>{money(p.last_price ?? 0)}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}

            <Text style={t.label}>{match && !sameUnit ? `VENDU PAR (AVANT : ${match.unit.toUpperCase()})` : 'VENDU PAR'}</Text>
            <View style={st.wrap}>
              {UNITS.map((u) => <Pill key={u} label={u} active={shownUnit === u} onPress={() => { setUnit(u); setUnitPicked(true); setError(''); }} />)}
            </View>

            {measured ? (
              <>
                <Text style={t.label}>{shownUnit === 'kg' ? 'POIDS ACHETÉ' : 'VOLUME ACHETÉ'}</Text>
                <View style={st.inline}>
                  <Field accessibilityLabel={`Quantité en ${small ? smallUnit(shownUnit) : shownUnit}`} value={quantity} onChangeText={(v) => { setQuantity(v); setError(''); }} keyboardType="decimal-pad" selectTextOnFocus style={[ui.flex, st.num]} />
                  <Pill label={smallUnit(shownUnit)} active={small} onPress={() => setSmall(true)} />
                  <Pill label={shownUnit} active={!small} onPress={() => setSmall(false)} />
                </View>
                <View style={st.wrap}>
                  <Pill label={`Prix du ${shownUnit === 'kg' ? 'kilo' : 'litre'}`} active={priceMode === 'unit'} onPress={() => setPriceMode('unit')} />
                  <Pill label="Ce que j'ai payé" active={priceMode === 'total'} onPress={() => setPriceMode('total')} />
                </View>
              </>
            ) : null}

            <View style={st.numbers}>
              <View style={ui.flex}>
                <Text style={t.label}>{measured && priceMode === 'total' ? 'PRIX PAYÉ (DH)' : `PRIX POUR 1 ${shownUnit.toUpperCase()}`}</Text>
                <Field accessibilityLabel="Prix en dirhams" value={price} onChangeText={(v) => { setPrice(v); setError(''); }} placeholder="0,00" keyboardType="decimal-pad" style={st.num} />
              </View>
              {measured ? null : (
                <View style={st.qtyBox}>
                  <Text style={t.label}>QTÉ</Text>
                  <Field accessibilityLabel="Quantité" value={quantity} onChangeText={setQuantity} keyboardType="decimal-pad" selectTextOnFocus style={st.num} />
                </View>
              )}
              <IconButton icon="plus" label="Ajouter l'article" tone="primary" onPress={addTyped} />
            </View>
            {hint ? (
              <View accessibilityLiveRegion="polite" style={st.hintRow}>
                <VerdictChip v={hint} />
                <Text style={t.meta}>d'habitude {money(match?.avg_price ?? 0)} DH{perUnit(shownUnit)}</Text>
              </View>
            ) : null}
            {measured && computed && price.trim() ? (
              <Text style={t.meta} accessibilityLiveRegion="polite">
                {qtyLabel(computed.qty, shownUnit)} · {priceMode === 'total' ? `soit ${money(computed.unitPrice)} DH le ${shownUnit === 'kg' ? 'kilo' : 'litre'}` : `tu paies ${money(computed.paid)} DH`}
              </Text>
            ) : null}
            {error ? <Text style={st.error} accessibilityLiveRegion="polite">{error}</Text> : null}
          </View>

          <View style={st.basketHead}>
            <Text style={st.basketTitle}>Panier</Text>
            <Text style={t.meta}>{plural(items.length, 'article', 'articles')}</Text>
          </View>
          {verdicts.some(Boolean) ? (
            <View style={st.wrap}>
              {n('high') ? <PriceChip dir="up" label={`${n('high')} ghali`} /> : null}
              {n('normal') ? <PriceChip dir="same" label={`${n('normal')} normal`} /> : null}
              {n('good') ? <PriceChip dir="down" label={`${n('good')} rkhis`} /> : null}
            </View>
          ) : null}
          {items.length === 0 ? (
            <View style={st.emptyBasket}>
              <Text style={t.body}>Ton panier est vide. Ajoute un article ou scanne un ticket.</Text>
            </View>
          ) : (
            <Group>
              {[...items].reverse().map((it, k) => {
                const v = verdict(it.unitPrice, it.last);
                const dup = !it.unnamed && items.filter((x) => !x.unnamed && productKey(x.name) === productKey(it.name)).length > 1;
                const notes = [
                  it.scanned && !it.unnamed ? (it.known ? 'produit reconnu' : 'lu sur le ticket') : null,
                  it.otherUnit ? `au ${it.unit}, noté à part` : null,
                  v === null && !(it.known || it.scanned) ? 'nouveau produit' : null,
                ].filter(Boolean);
                return (
                  <Pop key={it.id}>
                    <View style={st.line}>
                      {k > 0 ? <View style={st.hair} /> : null}
                      <View style={st.lineTop}>
                        <Tile text={it.name} />
                        <View style={ui.flex}>
                          <Text style={t.name}>{it.name}</Text>
                          {it.receiptName ? <Text style={t.meta}>{it.receiptName}</Text> : null}
                          <Text style={t.meta}>{qtyLabel(it.qty, it.unit)} × {money(it.unitPrice)} DH{perUnit(it.unit)}{notes.length ? ` · ${notes.join(' · ')}` : ''}</Text>
                        </View>
                        <View style={st.lineEnd}>
                          <Text style={t.price}>{money(it.qty * it.unitPrice)}</Text>
                          {v ? <VerdictChip v={v} /> : null}
                        </View>
                      </View>
                      {it.normalizeFrom && it.normalizeFrom.name !== it.receiptName ? <Text style={t.meta}>Nom précédent : {it.normalizeFrom.name}</Text> : null}
                      {dup || it.unnamed || (it.scanned && hasArabicLetters(it.name)) || it.nameConflict || (it.reviewRequired && !it.suggest) ? (
                        <View style={st.wrap}>
                          {dup ? <CheckChip label="Doublon ?" /> : null}
                          {it.unnamed ? <CheckChip label="Nom à écrire" /> : null}
                          {it.scanned && hasArabicLetters(it.name) ? <CheckChip label="Traduction à vérifier" /> : null}
                          {it.nameConflict ? <CheckChip label="Nom déjà utilisé : historique conservé à part" /> : null}
                           {it.reviewRequired && !it.suggest ? <CheckChip label="Nom à vérifier avant d’enregistrer" /> : null}
                        </View>
                      ) : null}
                      {it.suggest ? (
                        <View style={st.same}>
                          <Icon name="link" size={size.iconDense} color={colors.onPrimaryContainer} />
                          <Text style={st.sameText} numberOfLines={2}>Même produit que <Text style={st.sameName}>{it.suggest.name}</Text> ?</Text>
                          <Button compact kind="primary" label="Oui" onPress={() => acceptSuggest(it)} />
                          <Button compact kind="quiet" label="Non" onPress={() => update(it.id, { suggest: undefined, raw: it.reviewRequired ? undefined : it.raw })} />
                        </View>
                      ) : null}
                      {(
                        <View style={st.lineActions}>
                          <View style={st.stepper}>
                            <Pressable accessibilityRole="button" accessibilityLabel={`Retirer ${fmtQty(stepFor(it.unit))} ${it.unit}`} onPress={() => changeQty(it.id, -1)} style={st.step}><Icon name="minus" size={size.iconDense} /></Pressable>
                            <Text style={st.stepValue}>{qtyLabel(it.qty, it.unit)}</Text>
                            <Pressable accessibilityRole="button" accessibilityLabel={`Ajouter ${fmtQty(stepFor(it.unit))} ${it.unit}`} onPress={() => changeQty(it.id, 1)} style={st.step}><Icon name="plus" size={size.iconDense} /></Pressable>
                          </View>
                          <Pill label="Promo" icon="promo" active={!!it.promo} onPress={() => update(it.id, { promo: !it.promo })} />
                          <View style={st.lineTools}>
                            {it.receiptName ? <IconButton icon="search" label={`Rechercher le nom commercial de ${it.name}`} onPress={() => openLookup(it)} disabled={scanning || saving || lookupBusy} /> : null}
                            <IconButton icon="edit" label={`Modifier ${it.name}`} onPress={() => editLine(it)} />
                            <IconButton icon="delete" label={`Supprimer ${it.name}`} tone="danger" onPress={() => removeLine(it.id)} />
                          </View>
                        </View>
                      )}
                      {lookup?.id === it.id ? (
                        <View style={st.lookup}>
                          <Text style={t.meta}>Vérifie le produit dans le navigateur, puis confirme son nom commercial. Le prix et la quantité restent inchangés.</Text>
                          <Field accessibilityLabel="Nom commercial confirmé" value={lookup.name} onChangeText={name => setLookup(cur => cur?.id === it.id ? { ...cur, name } : cur)} placeholder="Nom commercial exact" />
                          <View style={st.wrap}>
                            <Button compact kind="primary" label="Confirmer" disabled={lookupBusy || saving || scanning} onPress={() => confirmLookup(it, lookup.name)} />
                            <Button compact kind="quiet" label="Annuler" disabled={lookupBusy} onPress={() => setLookup(null)} />
                          </View>
                        </View>
                      ) : null}
                    </View>
                  </Pop>
                );
              })}
            </Group>
          )}
          <View style={st.stampRow} onLayout={(e) => { stampY.current = e.nativeEvent.layout.y; }}>
            <Icon name="receipt" size={size.iconDense} color={colors.muted} />
            <View style={ui.flex}>
              <Text style={t.name}>Droit de timbre</Text>
              <Text style={t.meta}>Taxe du paiement en espèces · pas un produit</Text>
            </View>
            <Field
              ref={stampRef}
              accessibilityLabel="Droit de timbre en dirhams"
              value={stampText}
              onChangeText={(v) => { setStampText(v); setError(''); }}
              placeholder="0,00"
              keyboardType="decimal-pad"
              selectTextOnFocus
              style={st.stampField}
            />
            {stampText ? <IconButton icon="delete" label="Retirer le droit de timbre (payé par carte)" tone="danger" onPress={() => setStampText('')} /> : null}
          </View>
          <View style={st.stampRow}>
            <View style={ui.flex}><Text style={t.name}>Remise</Text><Text style={t.meta}>Montant déduit du total</Text></View>
            <Field accessibilityLabel="Remise en dirhams" value={discountText} onChangeText={(v) => { setDiscountText(v); setError(''); }} placeholder="0,00" keyboardType="decimal-pad" style={st.stampField} />
          </View>
        </ScrollView>

        <View style={st.footer}>
          <View style={st.totalRow}>
            <Text style={t.meta}>{cleanName(store) ? `Total chez ${cleanName(store)}` : 'Total'}</Text>
            <Text style={st.total}>{money(total)}<Text style={t.unit}>{' '}DH</Text></Text>
          </View>
          <Button label={saving ? 'Enregistrement…' : editId ? 'Enregistrer les changements' : 'Enregistrer la course'} icon="check" onPress={save} disabled={saving || scanning || lookupBusy} />
        </View>
      </KeyboardAvoidingView>
      <DateSheet visible={calendarOpen} value={date} onClose={() => setCalendarOpen(false)} onPick={setDate} />
      <Modal visible={stampPrompt && !scanning} transparent animationType={reduceMotion ? 'none' : 'fade'} onRequestClose={() => setStampPrompt(false)}>
        <ScrollView style={st.stampOverlay} contentContainerStyle={st.stampOverlayContent}>
          <View style={st.stampPopup} accessibilityViewIsModal>
            <Image source={require('../../../assets/stamp-question.png')} style={st.stampImage} resizeMode="contain" accessibilityIgnoresInvertColors />
            <View style={[st.stampDialog, scheme === 'light' && st.stampDialogWarm]}>
              <Text accessibilityRole="header" style={st.stampTitle}>Un timbre sur ton ticket ?</Text>
              <Text style={st.stampDescription}>Si un droit de timbre est indiqué, ajoute son montant.</Text>
              <Button compact label="Ajouter le timbre" onPress={() => { setStampPrompt(false); setTimeout(() => { scrollRef.current?.scrollTo({ y: Math.max(0, stampY.current - space.lg), animated: true }); stampRef.current?.focus(); }, 350); }} />
              <Button compact label="Continuer sans timbre" kind="outline" onPress={() => setStampPrompt(false)} />
            </View>
          </View>
        </ScrollView>
      </Modal>
      <ScanProgress visible={scanning && scanStage !== null} stage={scanStage ?? 'preparation'} />
    </Screen>
  );
}

const st = sheet(() => ({
  emptyBasket: { paddingVertical: space.md, paddingHorizontal: space.lg, backgroundColor: colors.surfaceContainer, borderRadius: radius.card },
  content: { paddingHorizontal: size.screen, paddingBottom: space.section, gap: space.md },
  headActions: { flexDirection: 'row', gap: space.sm },
  stampField: { width: 92, textAlign: 'right' },
  stampRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.row, paddingHorizontal: space.lg, borderRadius: radius.card, borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.line },
  summary: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: size.row, paddingHorizontal: space.lg, ...bubble('lg'), backgroundColor: colors.surfaceContainer },
  setup: { gap: space.md, paddingBottom: space.sm },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  dateBox: { flex: 1, alignItems: 'center', minHeight: size.touch, justifyContent: 'center', borderRadius: radius.card },
  dateHint: { flexDirection: 'row', alignItems: 'center', gap: space.xs },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  scanCard: { backgroundColor: colors.primaryContainer, ...bubble('lg'), padding: space.lg, gap: space.sm },
  fullScan: { flex: 1, backgroundColor: colors.surfaceContainer, padding: space.xl, gap: space.lg, alignItems: 'center', justifyContent: 'center' },
  fullScanImage: { width: 240, height: 240 },
  stampOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)' },
  stampOverlayContent: { flexGrow: 1, justifyContent: 'center', padding: space.xl },
  stampPopup: { width: '100%', maxWidth: 360, alignSelf: 'center' },
  stampDialog: { backgroundColor: colors.surface, borderRadius: 28, padding: space.xl, paddingTop: 62, gap: space.md },
  stampDialogWarm: { backgroundColor: '#FFF9F0' },
  stampImage: { width: 180, height: 180, alignSelf: 'center', marginBottom: -62, zIndex: 1 },
  stampTitle: { ...text('title'), color: colors.ink, textAlign: 'center', fontSize: 21, lineHeight: 27 },
  stampDescription: { ...text('body'), color: colors.ink, textAlign: 'center' },
  fullScanSteps: { alignSelf: 'stretch', gap: space.md, paddingHorizontal: space.lg },
  scanIllustration: { width: 132, height: 132, alignSelf: 'center' },
  scanHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  scanText: { flex: 1, ...text('title'), color: colors.onPrimaryContainer },
  fallback: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  failCard: { ...bubble('lg'), padding: space.lg, gap: space.md, borderWidth: 1.5, borderStyle: 'dashed', borderColor: pc.warnBorder },
  failHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  failActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  form: { gap: space.md, backgroundColor: colors.surfaceLow, borderRadius: radius.card, padding: space.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  suggest: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 40, paddingHorizontal: space.md, borderRadius: radius.pill, backgroundColor: colors.primaryContainer, maxWidth: '100%' },
  suggestText: { ...text('labelSm'), color: colors.onPrimaryContainer, flexShrink: 1 },
  suggestPrice: { ...text('priceDelta'), color: colors.onPrimaryContainer },
  inline: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  numbers: { flexDirection: 'row', alignItems: 'flex-end', gap: space.sm },
  qtyBox: { width: 84 },
  num: { ...text('priceRow'), fontSize: 20, lineHeight: 28 },
  hintRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  error: { ...text('bodySm'), fontFamily: text('label').fontFamily, color: colors.error },
  basketHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', paddingTop: space.lg, paddingHorizontal: space.xs },
  basketTitle: { ...text('headlineSm'), color: colors.ink },
  line: { paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm },
  hair: { position: 'absolute', top: 0, left: space.lg, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: colors.line },
  lineTop: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  lineEnd: { alignItems: 'flex-end', gap: space.xs },
  same: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: colors.primaryContainer, ...bubble('sm'), paddingLeft: space.md, paddingRight: space.xs, paddingVertical: space.xs },
  sameText: { flex: 1, ...text('bodySm'), color: colors.onPrimaryContainer },
  sameName: { fontFamily: text('title').fontFamily },
  // One line that fits a phone card: starts under the tile (not the name) so the edit and delete
  // buttons stay on screen; wraps only as a last resort at very large font sizes.
  lineActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.sm, rowGap: space.xs },
  lineTools: { flexDirection: 'row', alignItems: 'center', marginLeft: 'auto' },
  lookup: { gap: space.sm },
  stepper: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface, borderRadius: radius.pill },
  step: { width: 36, height: 40, alignItems: 'center', justifyContent: 'center' },
  stepValue: { ...text('priceDelta'), color: colors.ink, minWidth: 36, textAlign: 'center' },
  footer: { paddingHorizontal: size.screen, paddingTop: space.md, paddingBottom: space.md, gap: space.sm, backgroundColor: colors.surface, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, ...floatShadow('sheet') },
  totalRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  total: { ...text('headlineSm'), fontFamily: text('display').fontFamily, color: colors.ink, fontVariant: ['tabular-nums'] },
}));

