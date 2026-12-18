// Local price intelligence. These are conservative product rules, not market forecasts.
import { addDays, todayIso } from './format';

export const PRICE_FRESH_DAYS = 90;
export const MIN_REFERENCE_DAYS = 2;
export const REFERENCE_DAYS = 3;

type Observation = { date: string; store: string; unit_price: number; qty: number; promo: number };
export type StorePrice = { store: string; price: number; date: string; n: number; latest: boolean; promo: boolean; eligible: boolean };

export function freshPriceDate(date: string, asOf: string): boolean {
  return date >= addDays(asOf, -PRICE_FRESH_DAYS) && date <= asOf;
}

/** One quantity-weighted regular price per purchase day; repeated receipt lines are not independent evidence. */
export function priceReference(history: readonly Observation[], asOf = todayIso(), beforeDay = false) {
  const cutoff = addDays(asOf, -PRICE_FRESH_DAYS);
  const days = new Map<string, { spend: number; qty: number }>();
  for (const h of history) {
    if (h.promo || h.unit_price <= 0 || h.qty <= 0 || !Number.isFinite(h.unit_price) || !Number.isFinite(h.qty) ||
        h.date < cutoff || h.date > asOf || (beforeDay && h.date === asOf)) continue;
    const d = days.get(h.date) ?? { spend: 0, qty: 0 };
    d.spend += h.qty * h.unit_price;
    d.qty += h.qty;
    days.set(h.date, d);
  }
  const recent = [...days.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, REFERENCE_DAYS);
  return { count: recent.length, usual: recent.length >= MIN_REFERENCE_DAYS
    ? recent.reduce((sum, [, d]) => sum + d.spend / d.qty, 0) / recent.length : null };
}

/** Most recent eligible regular observation per store; otherwise retain last paid price as history only.
 * Inputs are in chronological order (date, item id). No store availability is inferred.
 */
export function storePriceObservations(history: readonly Observation[], asOf = todayIso()): StorePrice[] {
  const cutoff = addDays(asOf, -PRICE_FRESH_DAYS);
  const stores = new Map<string, { last: Observation; regular?: Observation; n: number }>();
  let latest: Observation | undefined;
  for (const h of history) {
    if (h.date > asOf) continue;
    const entry = stores.get(h.store) ?? { last: h, n: 0 };
    entry.last = h;
    entry.n++;
    if (!h.promo && h.unit_price > 0 && Number.isFinite(h.unit_price) && h.date >= cutoff) entry.regular = h;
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
