# Phase 0 — secure scanner foundation

Draft only. No Gemini calls are enabled. The existing app is React Native / Expo, not Flutter.
The current receipt prompt, schema, parser and model fallback live in src/gemini.ts at the repository root; preserve their behavior when migrating. Each upstream attempt (including retries) must have a separate global provider budget reservation.

## Local setup
From backend, run npm install --save-dev wrangler@4.176.0, then npx wrangler dev.
GET /health returns scanning:false. POST /scan returns 503. Do not deploy until reviewed.
The existing production secret GEMINI_API_KEY must never enter source, logs or local files.
The config targets the existing bch7al-api Worker and uses a SQLite-backed Durable Object migration.
Global limits default to zero (fail closed). The quota RPC is not exposed by any route.
All reservations must use the same named Durable Object to enforce global limits atomically.
UTC daily/monthly counters enforce 5/20 per authenticated UID. Anonymous identities can be recreated.
Outstanding: authenticated Firebase ID token and App Check verification, sideload integrity tests,
concurrency lease and idempotency, counter cleanup, provider attempt limits, payload validation,
server-side extraction and safe errors, privacy review, Gemini free quota and billing verification,
Expo native integration, automated tests and real-device regression. No production readiness claim.

## Independent typecheck
From backend after installing Wrangler, run `npx wrangler types worker-configuration.d.ts` and `npx tsc --noEmit -p tsconfig.json`. Root Expo checks intentionally exclude backend. Do not deploy until both pass.

## Provider quota policy (proposed, not implemented)
Dashboard free tier: 3.8 Flash 5 RPM / 20 RPD; 3.6 Flash 5 RPM / 20 RPD; 3.5 Flash Lite 15 RPM / 500 RPD; each 250000 TPM. Proposed initial caps: 4 RPM / 16 RPD for each Flash, 12 RPM / 400 RPD for Lite; 100 scans/day global pilot. Count every upstream attempt separately, use provider reset boundaries, keep global scan disabled until implementation and tests. Preserve existing model order until quality comparison.
