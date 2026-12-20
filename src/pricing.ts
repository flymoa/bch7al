// Local price intelligence. These are conservative product rules, not market forecasts.
import { addDays, todayIso } from './format';

export const PRICE_FRESH_DAYS = 90;
export const MIN_REFERENCE_DAYS = 1;
export const REFERENCE_DAYS = 5;

export function priceAgeLabel(date: string, asOf = todayIso()): string {
  if (date >= addDays(asOf, -30)) return 'récent';
  if (date >= addDays(asOf, -90)) return 'à actualiser';
  if (date >= addDays(asOf, -180)) return 'ancien';
  return 'très ancien';
}

type Observation = { date: string; store: string; unit_price: number; qty: number; promo: number };
export type StorePrice = { store: string; price: number; date: string; n: number; latest: boolean; promo: boolean; eligible: boolean };

export function freshPriceDate(date: string, asOf: string): boolean {
  return date >= addDays(asOf, -PRICE_FRESH_DAYS) && date <= asOf;
}

/** One quantity-weighted regular price per purchase day; repeated receipt lines are not independent evidence. */
export function priceReference(history: readonly Observation[], asOf = todayIso(), beforeDay = false) {
  const days = new Map<string, { spend: number; qty: number }>();
  for (const h of history) {
    if (h.promo || h.unit_price <= 0 || h.qty <= 0 || !Number.isFinite(h.unit_price) || !Number.isFinite(h.qty) ||
        h.date > asOf || (beforeDay && h.date === asOf)) continue;
    const d = days.get(h.date) ?? { spend: 0, qty: 0 };
    d.spend += h.qty * h.unit_price;
    d.qty += h.qty;
    days.set(h.date, d);
  }
  const recent = [...days.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, REFERENCE_DAYS);
  const prices = recent.map(([, d]) => d.spend / d.qty).sort((a,b) => a-b);
  const mid = Math.floor(prices.length / 2);
  return { count: prices.length, usual: prices.length ? (prices[mid] + prices[Math.floor((prices.length - 1)/2)]) / 2 : null,
    latestDate: recent[0]?.[0] ?? null };
}

/** Most recent eligible regular observation per store; otherwise retain last paid price as history only.
 * Inputs are in chronological order (date, item id). No store availability is inferred.
 */
export function storePriceObservations(history: readonly Observation[], asOf = todayIso()): StorePrice[] {
  const stores = new Map<string, { last: Observation; regular?: Observation; n: number }>();
  let latest: Observation | undefined;
  for (const h of history) {
    if (h.date > asOf) continue;
    const entry = stores.get(h.store) ?? { last: h, n: 0 };
    entry.last = h;
    entry.n++;
    if (!h.promo && h.unit_price > 0 && Number.isFinite(h.unit_price)) entry.regular = h;
    stores.set(h.store, entry);
    latest = h;
  }
  return [...stores.values()].map(({ last, regular, n }) => {
    const selected = regular ?? last;
    return { store: selected.store, price: selected.unit_price, date: selected.date, n,
      latest: selected === latest, promo: !!selected.promo, eligible: !!regular };
  }).sort((a, b) => Number(b.eligible) - Number(a.eligible) ||
    (a.eligible && b.eligible ? a.price - b.price : 0) ||
    b.date.localeCompare(a.date) || a.store.localeCompare(b.store));
}
