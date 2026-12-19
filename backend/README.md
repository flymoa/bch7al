# Phase 0 — secure scanner foundation

Draft only. No Gemini calls are enabled. The existing app is React Native / Expo, not Flutter.
The current receipt prompt, schema, parser and model fallback live in src/gemini.ts at the repository root; preserve their behavior when migrating. Each upstream attempt (including retries) must have a separate global provider budget reservation.

## Local setup
From the repository root, use the checked-in lockfile with npm ci --legacy-peer-deps. From backend, run ../node_modules/.bin/wrangler dev --local.
GET /health returns scanning:false. POST /scan returns 503. Do not deploy until reviewed.
The existing production secret GEMINI_API_KEY must never enter source, logs or local files.
The config targets the existing bch7al-api Worker and uses a SQLite-backed Durable Object migration.
Global limits default to zero (fail closed). The quota RPC is not exposed by any route.
All reservations must use the same named Durable Object to enforce global limits atomically.
UTC daily/monthly counters enforce 5/20 per authenticated UID. Anonymous identities can be recreated.
Phase 0.2 Android sideload token acquisition was verified on a physical device after correcting the Firebase App Check signing fingerprint.
Outstanding: configure and live-validate the backend token gate, concurrency lease and idempotency, counter cleanup, provider attempt limits, payload validation,
server-side extraction and safe errors, privacy review, Gemini free quota and billing verification,
Expo native integration, automated tests and real-device regression. No production readiness claim.

## Independent typecheck
From backend after installing Wrangler, run `npx wrangler types worker-configuration.d.ts` and `npx tsc --noEmit -p tsconfig.json`. Root Expo checks intentionally exclude backend. Do not deploy until both pass.

## Provider quota policy (proposed, not implemented)
Dashboard free tier: 3.8 Flash 5 RPM / 20 RPD; 3.6 Flash 5 RPM / 20 RPD; 3.5 Flash Lite 15 RPM / 500 RPD; each 250000 TPM. Proposed initial caps: 4 RPM / 16 RPD for each Flash, 12 RPM / 400 RPD for Lite; 100 scans/day global pilot. Count every upstream attempt separately, use provider reset boundaries, keep global scan disabled until implementation and tests. Preserve existing model order until quality comparison.


## Phase 0.3 — Firebase request authorization (not deployed)
- The verifier in src/firebase-auth.ts accepts a Firebase ID token from Authorization: Bearer and a Firebase App Check JWT from X-Firebase-AppCheck. It validates RS256 signatures using the separate Google public JWK sets, checks expiry and issuer/audience, checks the Firebase Auth timestamps, and requires the exact Android app ID. Only the verified Auth subject is admitted as UID. The request cannot select its own key endpoint or quota identity.
- Set FIREBASE_PROJECT_NUMBER to the project number and FIREBASE_ANDROID_APP_ID to the Android Firebase app ID for com.bch7al.app from the validated Google Services configuration **before** future integration. The project ID is pinned to bch7al-security. Both variables deliberately default to empty, failing closed. These are identifiers, not credentials. Do not copy a private key or token.
- Key caches respect max-age (capped at six hours), use shared in-flight refreshes per isolate, and have a short refresh cooldown. Expired cached keys are never used during outages. Invalid credentials receive generic 401; missing configuration or unavailable key service receives generic 503. No raw token or detailed error is logged.
- withFirebaseAuthentication is the future admission gate. It is **not** wired to any public route yet. /scan stays unconditionally disabled regardless of SCAN_ENABLED. No receipt content is read, no quota is reserved, no Gemini request is made, and no Worker is deployed in this phase.
- JWT signature verification does not check Firebase session revocation, consume App Check tokens, or bind the two bearer tokens cryptographically to each other. Anonymous IDs can be recreated. Mitigate replay/abuse using admission limits, idempotency, concurrency and global provider budgets in later phases; consider stronger identity for public distribution. The debug signing certificate used for the diagnostic APK is not a production signing strategy.
- Tests: from the root run node --experimental-strip-types backend/tests/firebase-auth.test.ts (Node 22+). Uses newly generated RSA keys and synthetic JWTs only. The Phase 0.3 GitHub workflow also generates Worker types, typechecks, and probes the local disabled scan route. It never deploys.
- References: https://firebase.google.com/docs/auth/admin/verify-id-tokens and https://firebase.google.com/docs/app-check/custom-resource-backend/.
