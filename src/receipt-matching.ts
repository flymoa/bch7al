// Local receipt memory: canonical names and saved spellings share a product ID.
import { productConflict, productKey, similarity } from './format';

type Product = { id: number; name: string; unit: string };
export type ReceiptAlias = { key: string; product_id: number };
type ReceiptName = { name: string; rawName?: string; unit: string };
export type ReceiptMatch<T> = { exact: T | null; suggestion: T | null; reviewRequired: boolean };

/** Build once per receipt, not once per line. Canonical names win over legacy shadowed aliases. */
export function receiptMemory<T extends Product>(products: T[], aliases: ReceiptAlias[]) {
  const byId = new Map(products.map(p => [p.id, p]));
  const owners = new Map(products.map(p => [productKey(p.name), p]));
  const labels = products.map(p => ({ key: productKey(p.name), product: p }));
  for (const alias of aliases) {
    const p = byId.get(alias.product_id);
    if (!p || !alias.key || owners.has(alias.key)) continue;
    owners.set(alias.key, p);
    labels.push({ key: alias.key, product: p });
  }
  const eligible = (p: T, names: string[], unit: string) =>
    !/t[il1]mbre/i.test(p.name) && names.every(name => !productConflict({ name, unit }, p));

  return (line: ReceiptName): ReceiptMatch<T> => {
    const raw = productKey(line.rawName ?? line.name);
    const translated = productKey(line.name);
    const names = [...new Set([line.rawName, line.name].filter((n): n is string => !!n))];
    const rawOwner = owners.get(raw);
    const translatedOwner = owners.get(translated);
    const owner = rawOwner ?? translatedOwner;
    if (owner) {
      // A new translated label alone is not proof that a different printed label
      // is the same product. Conflicting exact matches are never silently linked.
      const safe = eligible(owner, names, line.unit);
      const ambiguous = (!!rawOwner && !!translatedOwner && rawOwner.id !== translatedOwner.id)
        || (!rawOwner && raw !== translated);
      if (safe && !ambiguous) return { exact: owner, suggestion: null, reviewRequired: false };
      return { exact: null, suggestion: safe ? owner : null, reviewRequired: true };
    }

    // Compare both languages with every saved spelling; rank by product, not alias.
    const scores = new Map<number, { product: T; score: number }>();
    for (const { key, product } of labels) {
      if (!eligible(product, names, line.unit)) continue;
      if (names.some(name => productConflict({ name, unit: line.unit }, { name: key, unit: product.unit }))) continue;
      const score = Math.max(...names.map(name => similarity(name, key)));
      if (score < 0.6) continue;
      if (score > (scores.get(product.id)?.score ?? 0)) scores.set(product.id, { product, score });
    }
    const ranked = [...scores.values()].sort((a, b) => b.score - a.score || a.product.id - b.product.id);
    // A tie is not evidence for either product. Keep the scanned label for review.
    const suggestion = ranked[0] && (!ranked[1] || ranked[0].score > ranked[1].score) ? ranked[0].product : null;
    return { exact: null, suggestion, reviewRequired: false };
  };
}
