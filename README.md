# bch7al? — carnet de courses

Personal Android app to record every grocery trip and build your own price history. All data stays on the phone (SQLite), no account, no internet needed.

## Screens (v4 « Majorelle Nuit »)
Four tabs and one big **+** (Scanner le ticket / Saisie rapide):
- **Accueil**: the « bch7al … ? » question, the month on a night block (total, vs last month, budget), last trips, what moved this month
- **Produits**: every product, search first; last price, price per kg / L from the pack size, sparkline, last move; filters Récents · Fréquents · En hausse · A–Z
- **Liste**: what to buy, and historical regular-price estimates, with full-basket comparisons only where all articles have known prices
- **Mois**: « Ton mois » — total, estimated price effect on comparable regular purchases, what rose / fell, your basket price variation, spend by store and by week
- **bch7al ?** (from the search): your best price and where, then type the shelf price → Ghali / Normal / Rkhis
- **Produit**: step chart with your usual-price band, price per store, every purchase, other names read on tickets (aliases), rename / merge
- **Nouvelle course**: store, date, items (pièce / kg / L / paquet), promo flag; after a scan only « N articles lus · Ticket X DH », dashed notes when something needs a look, « Réessayer » when Gemini fails, « Même produit que … ? » for receipt spellings
- **Réglages**: backup to a CSV file and restore (promo flags and aliases included), budget, Gemini key, appearance

Design system: `src/tokens.ts` is the single source of truth; `docs/DESIGN.md` is generated from it (`npm run design:doc`).

## Install on your phone (simplest: cloud build, no Android Studio)
1. Install Node.js 20+ on your computer.
2. In this folder: `npm install --legacy-peer-deps`
3. Create a free account on https://expo.dev, then `npx eas-cli@latest login`
4. `npx eas-cli@latest build -p android --profile preview`
5. When it finishes (about 10–15 min), open the link on your phone, download the **.apk** and install it (allow "install unknown apps" when asked).

## Develop
- `npx expo run:android` with a phone plugged in (USB debugging on) and Android Studio installed, or
- after one preview/dev build, `npx expo start` for live reload.

Checks: `npx tsc --noEmit`, `npx expo lint`, `npm test` (database, receipt, Gemini and v4 tests, Node 22+) and `npm run design:doc -- --check`.

## Back up regularly
Data lives only on the phone. Use **Réglages → Sauvegarder mes courses** every few weeks; uninstalling the app deletes its data.

## License

Proprietary — all rights reserved. See [NOTICE.md](NOTICE.md).

### Receipt recognition
Android scanning uses Gemini only. Configure an API key in Settings. On unavailable models or quota limits, the app tries another configured Flash model within a shared 65-second online request budget. No on-device OCR fallback; retry or manual entry remains available. Actual free-tier eligibility depends on the Google project. The web preview does not scan receipts.

Product identification is optional: tap the search icon on a scanned product, check the commercial name in Google Search, then confirm it in the receipt review. Only the selected product label, store and a valid searchable barcode (when present) are sent to the browser. No Google Search grounding or paid Gemini API calls are added. Confirmed labels and aliases are saved with the trip; conflicting existing identities are never merged automatically.

### Product reliability V1
Local SQLite schema and Gemini extraction stay unchanged. Search includes aliases. Rename does not merge; explicit merge checks known units, formats and variants, preserves quantities and prices, and updates shopping-list references. A rolling local CSV checkpoint is verified before a merge and can be exported from Settings. It is not a full SQLite snapshot and does not include credentials; restoring it replaces current purchase data. `npm run test:db-performance` benchmarks isolated synthetic data, not Android performance.

New CSV backups explicitly mark empty shopping lists and budgets; older unmarked exports remain supported. Recovery is via export of the latest pre-merge checkpoint and the existing CSV restore screen. This is a rolling checkpoint, not per-merge undo or device-loss protection.

### Large database follow-up
CSV restore batches 100 purchase rows per statement, caches product/store lookups within the existing transaction, and reports progress. The product tab pages 60 products at a time, with global sorting and count, and loads sparklines for the page. Merge suggestions are local, filtered for known incompatibilities, and select a product by ID; the explicit confirmation and recovery checkpoint remain mandatory. Monthly calculations reuse the already computed stats and aggregate comparison rows in SQL. Android speed must be measured on the same phone and fixture.

### Price intelligence V2
- Recommendations are observations from the phone's own purchase history, not live shelf prices or stock. Positive regular prices never expire; age is shown as recent (up to 30 days), to update (31–90), old (91–180), or very old (over 180). Promotional-only observations remain historical.
- Shelf and historical verdicts use the median of up to five distinct purchase days, with quantity-weighted regular prices per day and one day sufficient for a limited reference. For past receipts, only strictly earlier dates count; same-day ordering is not reliable. The existing verdict band is unchanged.
- Store comparisons are for the same saved product/format only. The list estimates one purchase unit per article; complete baskets are ranked by total, partial lists by coverage. Ambiguous package sizes are not normalized.
- Monthly regular-price movement uses quantity-weighted prices actually paid in the month versus the latest regular observation before the month. Price effect is actual comparable regular spend minus the same quantities at prior prices. The residual from total spend is not attributed to quantities. Estimated store savings use other stores' regular prices within that same month, not future months; neither statistic changes any receipt totals.
- These are deliberately conservative heuristics, not market data. No migration, network calls, Gemini consumption or new dependency.
