/** Extract optional retail code independently of display labels. */
export function receiptProductCode(explicit: unknown, label: unknown): string | undefined {
  if (typeof explicit === 'string' && /^\d{2,14}$/.test(explicit.trim())) return explicit.trim();
  if (typeof label !== 'string') return undefined;
  return label.trim().match(/^\(?[0-9]\)\s*(\d{2,14})(?=\s|$)/)?.[1]
    ?? label.trim().match(/^(\d{7,14})(?=\s|$)/)?.[1];
}

/** Only trustworthy standard barcode lengths/check digits are used in web queries.
 * In-store codes and variable-weight EAN prefixes are not globally searchable.
 */
export function searchableBarcode(code?: string): boolean {
  if (!code || !/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  if (code.length === 13 && /^2[0-9]/.test(code)) return false;
  const digits = [...code].map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((total, digit, i) => total + digit * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - sum % 10) % 10 === check;
}

export function productSearchUrl(label: string, store?: string, code?: string): string {
  const query = [label.trim(), searchableBarcode(code) ? code : undefined, store?.trim(), 'Maroc'].filter(Boolean).join(' ');
  return 'https://www.google.com/search?q=' + encodeURIComponent(query);
}
