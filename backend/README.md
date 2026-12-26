# Phase 0 — secure scanner foundation

Draft only. No Gemini calls are enabled. The existing app is React Native / Expo, not Flutter.
The current receipt prompt, schema, parser and model fallback originally lived in src/gemini.ts (now backend/src/gemini.ts as of Phase 0.5); preserve their behavior when migrating. Each upstream attempt (including retries) must have a separate global provider budget reservation.

## Local setup
From the repository root, use the checked-in lockfile with npm ci --legacy-peer-deps. From backend, run ../node_modules/.bin/wrangler dev --local.
GET /health returns scanning:false. POST /scan returns 503. Do not deploy until reviewed.
The existing production secret GEMINI_API_KEY must never enter source, logs or local files.
The config targets the existing bch7al-api Worker and uses a SQLite-backed Durable Object migration.
Global limits default to zero (fail closed). The quota RPCs are not exposed by any public route.
All reservations must use the same named Durable Object to enforce global limits atomically.
UTC daily/monthly counters enforce 5/20 logical scans per authenticated UID. Anonymous identities can be recreated.
Phase 0.2 Android sideload token acquisition was verified on a physical device after correcting the Firebase App Check signing fingerprint.
Outstanding: configure and live-validate the backend token gate and quota settings, integrate the admission/attempt/settlement gate with the unchanged extraction algorithm, establish a conservative server-side input-token bound, payload validation,
server-side extraction and safe errors, privacy review, Gemini free quota and billing verification,
Expo native integration, automated tests and real-device regression. No production readiness claim.

## Independent typecheck
From backend after installing Wrangler, run `npx wrangler types worker-configuration.d.ts` and `npx tsc --noEmit -p tsconfig.json`. Root Expo checks intentionally exclude backend. Do not deploy until both pass.

## Provider quota policy (historical proposal, not activated)
Dashboard free tier: 3.8 Flash 5 RPM / 20 RPD; 3.6 Flash 5 RPM / 20 RPD; 3.5 Flash Lite 15 RPM / 500 RPD; each 250000 TPM. Proposed initial caps: 4 RPM / 16 RPD for each Flash, 12 RPM / 400 RPD for Lite; 100 scans/day global pilot. Count every upstream attempt separately, use provider reset boundaries, keep global scan disabled until implementation and tests. Preserve existing model order until quality comparison.


## Phase 0.3 — Firebase request authorization (not deployed)
- The verifier in src/firebase-auth.ts accepts a Firebase ID token from Authorization: Bearer and a Firebase App Check JWT from X-Firebase-AppCheck. It validates RS256 signatures using the separate Google public JWK sets, checks expiry and issuer/audience, checks the Firebase Auth timestamps, and requires the exact Android app ID. Only the verified Auth subject is admitted as UID. The request cannot select its own key endpoint or quota identity.
- Set FIREBASE_PROJECT_NUMBER to the project number and FIREBASE_ANDROID_APP_ID to the Android Firebase app ID for com.bch7al.app from the validated Google Services configuration **before** future integration. The project ID is pinned to bch7al-security. Both variables deliberately default to empty, failing closed. These are identifiers, not credentials. Do not copy a private key or token.
- Key caches respect max-age (capped at six hours), use shared in-flight refreshes per isolate, and have a short refresh cooldown. Expired cached keys are never used during outages. Invalid credentials receive generic 401; missing configuration or unavailable key service receives generic 503. No raw token or detailed error is logged.
- withFirebaseAuthentication is the future admission gate. It is **not** wired to any public route yet. /scan stays unconditionally disabled regardless of SCAN_ENABLED. No receipt content is read, no quota is reserved, no Gemini request is made, and no Worker is deployed in this phase.
- JWT signature verification does not check Firebase session revocation, consume App Check tokens, or bind the two bearer tokens cryptographically to each other. Anonymous IDs can be recreated. Mitigate replay/abuse using admission limits, idempotency, concurrency and global provider budgets in later phases; consider stronger identity for public distribution. The debug signing certificate used for the diagnostic APK is not a production signing strategy.
- Tests: from the root run node --experimental-strip-types backend/tests/firebase-auth.test.ts (Node 22+). Uses newly generated RSA keys and synthetic JWTs only. The Phase 0.3 GitHub workflow also generates Worker types, typechecks, and probes the local disabled scan route. It never deploys.
- References: https://firebase.google.com/docs/auth/admin/verify-id-tokens and https://firebase.google.com/docs/app-check/custom-resource-backend/.

## Phase 0.4 — atomic scan and provider quotas (not deployed)
- A single SQLite-backed `ScanQuota` object named `global-v1` is required for every caller. Every admission and attempt is transactional; requesting a different object fails. The database stores hashed Firebase UIDs, random request and lease IDs, counters and times only; no receipt content or results. This does not change app SQLite.
- `beginScan(verifiedUid, requestId)` admits one active scan per UID, enforces a configurable global concurrent limit and rolling admission rate, and gives the server a 120-second lease. Client request IDs must be UUIDv4 and reused for retries of the same submission. Duplicate IDs never receive a second lease while retained (at least 48 hours; maintenance may retain longer). Abandoned leases expire automatically. No user scan charged just for admission.
- `reserveProviderAttempt(verifiedUid, requestId, lease, ordinal, model, inputTokenUpperBound)` atomically checks UTC daily/monthly logical user (5/20) and global scan caps, and per-model rolling 60-second RPM/TPM and Pacific-calendar RPD. The first permitted provider attempt charges exactly one logical scan; subsequent format retries/fallbacks consume provider allowances only. Denied permits do not charge. A timed-out/failed authorized attempt is not refunded because Google may have processed it. Ordinals start at 1, advance only on accepted permits, never repeat, and cap at 9 (three formats × three existing models). Input token bounds must be computed by the trusted server, never taken from the client; the actual conservative bounding strategy remains a Phase 0.5 gate.
- Only one permit may be outstanding per lease. Issue the upstream call once before the returned 5-second permit deadline (otherwise abandon without refund); a 30-second minimum remaining lease is required before authorizing a call. Enforce the existing 25s per-call and 65s total deadlines, and use `settleProviderAttempt` in a finally block before requesting the next ordinal. Do not call the provider following a duplicate/ambiguous reservation outcome. `finishScan` cannot terminate an outstanding attempt and does not refund quota. A crashed caller cannot keep a lease indefinitely; a new request may begin after expiry. No receipt result replay/cache is implemented; duplicate submission needs safe user feedback rather than invisible resending.
- Cleanup uses bounded indexed deletion in a recurring alarm while data exists. Old UTC period counters, Pacific provider-day counters, rolling events and expired request metadata are removed. Per-user quotas are per authenticated UID, not proof of a unique human. Anonymous recreation remains possible; edge protections against unauthorized traffic and global limits are required before launch.
- All new global settings remain zero/empty by default (`GLOBAL_CONCURRENT_LIMIT`, `GLOBAL_ADMISSIONS_PER_MINUTE`, `PROVIDER_LIMITS_JSON`); the existing global daily/monthly limits remain zero. Provider JSON must contain exactly the three existing model IDs with positive integer `rpm`, `rpd` and `tpm` caps. Check actual project quotas and free tier/billing before choosing values. Gemini limits are project-wide, so other clients on the same provider project can still consume quota. No promise of zero 429s or zero cost without provider billing safeguards.
- Current `/scan` always returns 503 regardless of config. No application source, prompt, model selection, parser, camera, database, or image preprocessing changed. No new dependencies installed in the project, no upstream request and no deployment. Tests run SQLite with synthetic limits, then actual local Durable Object RPCs with a test-only in-memory Worker entry point. The production Worker still exposes no quota RPC over HTTP.
- Official provider reset semantics: https://ai.google.dev/gemini-api/docs/rate-limits. Cloudflare SQLite transactions: https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/.



## Phase 0.5 — secure extraction transport (not deployed)
- The original Gemini engine is now in `backend/src/gemini.ts`. The prompt, response schema, receipt parser, model preference and format-fallback logic are retained. The app no longer calls Google directly or requests a user API key. The scan settings retain their existing section and disclose limits and receipt processing. No SQLite schema or camera/gallery/preprocessing changes.
- `src/security/scan-transport.ts` accepts only a build-configured HTTPS bch7al-api workers.dev endpoint via `EXPO_PUBLIC_BCH7AL_SCAN_URL` (empty by default); Firebase tokens travel in headers, not the body. Only the JPEG and request ID plus optional approved model preference are submitted. Request ID reuse protects ambiguous network retries; no stored result replay. A definite duplicate may require explicit new scan. No tokens are logged.
- The Worker validates authentication before reading a bounded JSON upload (8 MiB wire, 6 MiB base64, 30s upload deadline); JPEG signature is a basic sanity check, not full decoding. The trusted server generates the unchanged provider payload and charges a separate atomic permit before each call. The key exists only in Worker secret `GEMINI_API_KEY`; unknown reservation or settlement results stop further calls. No receipt/image/result stored by application backend.
- `GEMINI_INPUT_TOKEN_UPPER_BOUND` defaults to zero. The reservation floor is UTF-8 text/schema bytes plus image allowance and overhead; this is an estimate, NOT proof of Google's actual input token usage. Before release confirm actual project/model quotas, conservative accounting against real provider usage, CPU/memory and payload limits on Cloudflare Free, retention/privacy implications of Google's free tier, and production app signing/Play Integrity. Configure provider billing safely; quotas alone cannot promise zero costs.
- `SCAN_RELEASE_READY` is hardcoded false, `SCAN_ENABLED` false, and all global limits zero/empty. No production activation or deployment is part of this phase. Never distribute this build as an enabled scanner. Existing APKs retain their old direct transport until the release is validated; after migration revoke/rotate previously exposed provider keys and plan removal of the obsolete local preference (not read by this version).
- Automated tests use only mock provider and synthetic identities/images, plus the existing local Durable Object tests. Run `npx tsx tests/secure-scan.test.ts` and `npx tsx tests/gemini.test.ts` at the repository root. A real end-to-end test is required only once a reviewed pilot is live.


## Phase 0.6 — verified account limits and pilot release gates (2026-12-19)
Account evidence supplied by owner: Bch7al Gemini project is free tier, no billing account; Workers current plan Free ($0), 100000 requests/day, 10 ms CPU/request, 50 subrequests/request. Gemini dashboard shows the following project limits (RPM / input TPM / RPD):
- gemini-3.8-flash: 5 / 250000 / 20
- gemini-3.6-flash: 5 / 250000 / 20
- gemini-3.5-flash-lite: 15 / 250000 / 500
The displayed utilization figures are peaks over 28 days, not remaining quota. Existing direct APK traffic shares the provider project budget.

Selected pilot policy (not activated): one allowlisted verified Firebase UID, 5 logical scans/day and 20/month globally, one concurrent scan, 4 admissions/minute. Proposed provider caps (RPM / TPM / RPD): 4 / 200000 / 16 for each Flash; 12 / 200000 / 400 for Lite. These are internal ceilings, not guaranteed provider availability. Keep the token reservation bound unset until validated against real provider usage; historical average tokens are not a safe upper bound.

Release order:
1. Implement and test a server-side pilot UID allowlist before body parsing or quota admission; missing allowlist must fail closed. Do not use a client-supplied UID. Preserve the hard release gate until review.
2. Verify actual Worker URL, deployment/migration state, and secret presence through authenticated Cloudflare access. Never print or request the secret in chat. Preserve existing Worker until rollback is prepared. No billing upgrade.
3. Pin the exact reviewed HTTPS endpoint in the runtime APK build; verify the embedded endpoint and signer, and retain the current APK/data. The current CI workflow does not set EXPO_PUBLIC_BCH7AL_SCAN_URL; a green native compile is not a usable secure scanner.
4. Review Gemini free-tier receipt data handling and disclose it before using personal receipts. Start with a synthetic receipt. Measure actual Worker CPU, provider usage, end-to-end latency and error outcomes. A local test does not establish compliance with the deployed 10 ms CPU limit.
5. Enable only the allowlisted pilot after the preceding gates, verify unauthorized rejection, successful scan and quota accounting, and retain an immediate disable/rollback path. No public release or key revocation until the pilot passes. Do not ask the owner to repeat account screenshots.


### Pilot implementation and deployment
The exact Worker hostname is pinned in the scan transport, and the native CI build embeds its HTTPS /scan URL and checks it is present. The runtime build is diagnostic-only (existing debug signer); do not distribute it. The public route remains closed by default. Only the single verified PILOT_UID may scan after both SCAN_ENABLED and PILOT_ENABLED are explicitly true and every bounded pilot setting is valid. No UID is committed. Pilot quotas are hard maximums (5/day, 20/month, one concurrent scan, 4 admissions/min); provider ceilings are enforced by the existing atomic quota policy. A 30000-token maximum reservation is a deliberately conservative pilot estimate, not a demonstrated bound; start with a synthetic receipt, inspect numeric usage and CPU, and disable on unexpected results. Logs omit token values, UID and photo contents. Health reports configuration readiness, not proof of real scanning.

Deployment must first use the checked-in disabled configuration. From repository root use locked dependencies; from backend use ../node_modules/.bin/wrangler deploy (authenticated owner account). Confirm existing GEMINI_API_KEY secret remains present and SCAN_QUOTA binding is created. Confirm /health scanning:false and POST /scan returns 503. Do not activate until the actual Firebase project number/app ID and provided pilot UID are configured privately in Worker variables, with all agreed pilot caps and a synthetic-only validation plan. Emergency rollback: set PILOT_ENABLED=false or SCAN_ENABLED=false and confirm /health; retain the old deployment for recovery. No paid plan or billing changes.

### Optional owner logical-scan exemption

For the private pilot only, set the Worker variable `PILOT_OWNER_UNLIMITED=true` after a reviewed deployment. It exempts only the exact verified `PILOT_UID` from the logical per-user and global daily/monthly scan caps. The existing caps remain configured, counted and enforced when the flag is absent or false. Provider RPM/RPD/TPM, concurrent leases, admission rate, replay protection, input bounds, Firebase Auth and App Check remain mandatory. The scanner remains closed to every other UID unless multi-installation mode is explicitly enabled. No UID is embedded in source or the APK. An anonymous identity can change on reinstall or loss of app data; verify the new identity privately before replacing the configured UID. Unset the flag to restore logical caps, or disable the pilot to stop scanning. Upstream quotas still apply and are not unlimited.

### Multi-installation access

The production deployment config (`wrangler.deploy.jsonc`) enables multi-installation access and keeps the logical scan exemption for the verified UID already stored as `PILOT_UID` in Cloudflare. Emergency changes to either flag in the dashboard must also be reflected in that config before the next deployment, which applies the configured values again.

After review, `PUBLIC_SCANNING_ENABLED=true` admits every successfully verified Firebase Auth UID carrying a valid App Check token for the registered Android app. Keep the original `PILOT_UID` private and unchanged. With `PILOT_OWNER_UNLIMITED=true`, that UID alone is exempt from the logical daily/monthly limits. Every other UID is independently limited to 5 logical scans per UTC day and 20 per UTC calendar month. The old collective 5/20 pilot limits apply only when public mode is false; shared Gemini RPM/RPD/TPM, rate, concurrency, duplicate protection and token reservations still apply to everyone. Shared provider exhaustion can temporarily affect every installation, including the owner. Anonymous Firebase UIDs represent app installations, not permanent hardware identity; reinstalling or clearing data may create a new UID, so this is not a device-unique abuse guarantee. Do not auto-promote the first caller or grant owner status client-side. No billing changes. To roll back multi-installation mode, unset `PUBLIC_SCANNING_ENABLED` or set it false.


## Groq vision pilot (staged; no automatic provider switch)

The existing production deployment remains on its configured provider until the operator explicitly switches. To prepare a Groq pilot:

- Verify the Groq account is on the Free plan and the model `qwen/qwen3.8-27b` is actually available at the documented limits. Use a dedicated API key stored as the encrypted runtime secret `GROQ_API_KEY`; do not put it into build variables, app code, or Git.
- Enable inference zero data retention in the Groq organization Data Controls and independently verify that setting. `GROQ_ZDR_CONFIRMED=true` is an operator attestation, not an API-based verification.
- Build and install the updated Android client before the switch; older clients reject the new model identifier.
- First test an authenticated owner-only pilot with synthetic French and Arabic receipts. Under the existing Cloudflare Worker settings set `PUBLIC_SCANNING_ENABLED=false`, `SCAN_PROVIDER=groq` and `GROQ_ZDR_CONFIRMED=true` in the same configuration deploy; retain all Firebase and Durable Object bindings. Verify `/health`, credit behavior, and accuracy, including long receipts and rate limits. Never use real user receipts until privacy disclosures, terms, consent, and cross-border processing obligations have been reviewed.
- An explicit Groq mode never sends receipts to Gemini. If Groq is unavailable, scanning returns the existing service-unavailable or quota error; manual entry stays available. Do not silently roll back to unpaid Gemini for public users.
- The conservative shared Groq budget is 1 attempt per rolling minute and 24 attempts per rolling 24 hours (8,000 tokens reserved per attempt, 192,000 reserved per 24 hours); this includes the owner and confirmed provider failures. Actual account limits may be lower. Groq enforces its own provider limits. Existing per-user logical scan limits and credit refund behavior are unchanged.
- Do not enable billing or increase limits. A public launch also requires testing the preview model's receipt accuracy and updated privacy policy and in-app disclosure. No synthetic/mock test proves real OCR quality or Play Store approval.

Official references: https://console.groq.com/docs/vision, https://console.groq.com/docs/rate-limits, https://console.groq.com/docs/your-data.
