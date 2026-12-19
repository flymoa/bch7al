# Phase 0.2 — Firebase runtime (Android only)

Draft; not a production scan migration. The existing local receipt and Gemini
flows are untouched. Cloudflare /scan remains disabled. No provider key or token
is added to any source or backend. Do not merge or deploy as a secure scanner.

## Architecture

The security service is lazy: no Firebase dependency for app launch, manual
entry, SQLite or shopping. The future caller must request both tokens using
getFirebaseSecurityTokens(). For now only the internal test Settings diagnostic
requests them. Auth uses the persisted native session or silent anonymous sign-in.
Concurrent requests share outstanding work; SDKs handle token caching and
refresh, and callers can explicitly force refresh. Failed operations can be
retried. A 20-second caller deadline does not cancel a native request or start
a duplicate. If a native call never settles, restart the test app.

The Android provider is always Play Integrity, including debug builds. The
pinned RNFirebase 27.2.0 modular initializeAppCheck wrapper returns synchronously
and swallows asynchronous setup errors. The adapter instead awaits the
registered Android TurboModule's configureProvider promise, then enables token
refresh. Its narrow native contract is pinned to 27.2.0 and must be reviewed
on SDK updates. Initialization failures can retry; provider-not-ready resets
the initialization flight. No fallback provider. The internal diagnostic shows
fixed error categories (setup, attestation, API rejection, network, quota), never
raw SDK errors, tokens, UID, or certificate. Token acquisition is not server
verification. No request is sent to the Worker by this service.

The validated dependency manifest, lockfile and app.json from the owner are used;
the test script also runs the new pure/service tests. app.config.js omits
Firebase config plugins and the file reference if the local config is absent,
so a clean checkout can still build the legacy app without configured Firebase.
Such a build is NOT a security-enabled test build. The local config is ignored
by Git. Do not add a fake config or debug token. iOS/web return unsupported.

## Preferred verification — GitHub standalone test APK

The initial `assembleDebug` artifact needs Metro and is not standalone. A
blank launch screen can result when the JS development server is unavailable.
PR #21 now runs `assembleRelease` with the Expo template's debug signing key
for internal testing only, which embeds the JS bundle and assets. The workflow
checks the APK contains a non-empty bundle and matches the previously verified
signing certificate before uploading `phase02-runtime-standalone` (only if
`BCH7AL_FIREBASE_CONFIG` is configured). The APK is not production-signed.

The test-only `EXPO_PUBLIC_BCH7AL_RUNTIME_DIAGNOSTICS=true` build flag enables
the Settings diagnostic in this standalone artifact. Normal production builds
must leave it unset or false. This flag is public and is not a security control.
The provider is still real Play Integrity. No Metro, Gradle, or local install
is needed to run the standalone APK. Back up data, download the new artifact
from GitHub Actions, extract it, and install `bch7al-phase02-standalone-test.apk`
as an update without uninstalling. Stop if Android rejects the update.

## Optional local development build (Windows)

1. Back up your existing receipt database using Settings > Mes données >
   Sauvegarder mes courses. Keep the existing working APK, signing key and
   original project folder. Do not uninstall or clear app storage.
2. Open PR #21 on GitHub, download the new branch ZIP, and extract to a NEW
   folder. Copy your existing google-services.json next to package.json (not
   into src or backend). Verify it belongs to bch7al-security and
   com.bch7al.app. Do not commit/upload it.
3. Open PowerShell from the extracted project root (the folder containing
   package.json). Run each command and stop on errors:

   ```powershell
   npm ci --legacy-peer-deps
   npx expo-doctor
   npx tsc --noEmit
   npm run lint
   npm test
   npm run test:db-performance
   ```

   Expect 20/20 Doctor checks and passing typecheck, lint and all tests.
   Do not run npm audit fix --force. The previous audit findings remain a
   release review item; this change does not claim to fix them.

4. Check that Expo config resolves your Firebase plugins in the same folder:
   `npx expo config --type public`. Do not post the full config publicly.
   Then run `npx expo prebuild --platform android --no-install`.
5. In the same PowerShell, run `Set-Location .\android` followed by
   `.\gradlew.bat assembleDebug`. This builds without installing.
   The new APK is android/app/build/outputs/apk/debug/app-debug.apk.
   Compare the signer certificate with the existing APK using apksigner
   verify --print-certs before installation. If it differs, STOP. Do not
   uninstall the existing app to make a new APK installable. Prefer a spare
   physical Android device. For a compatible update, use adb install -r with
   the explicit APK path only after the backup and signer verification.

6. From project root run `npx expo start` to serve the debug app bundle;
   choose the development build, not Expo Go. Connect a physical Android
   device that meets Play Integrity requirements. This local debug build also shows the diagnostic and uses real Play
   Integrity, not the debug provider.

## Device test checklist

- Online: open the app and prove existing local shopping works. In Réglages
  scroll to Diagnostic Firebase (développement), tap Tester Firebase. Expect
  both Auth and App Check to report OK. If App Check fails, use the displayed
  fixed detail to determine whether it is a native setup, attestation, API,
  quota or network failure; do not disable attestation.
- Tap Forcer le renouvellement: both stages should again show OK.
- Restart the app, re-test, and verify in the Firebase Authentication console
  that the SAME anonymous user is reused rather than creating another.
  Do not share the UID or any token in screenshots.
- Turn off Wi-Fi and mobile data, reopen the app and exercise manual receipt
  entry, list, product search, history and month statistics. Firebase must
  not gate launch or local work. Cached tokens may still work offline;
  a forced refresh may fail/timeout. Restore connectivity and retry.
- Repeat camera/gallery/retry/manual scan regression with the existing
  validated scanner, in the same way as before. This phase intentionally
  leaves the existing client-side Gemini integration and settings unchanged.
- Normal production release build (without the test flag) must contain no visible diagnostic section.

## Sideload production gate

Firebase's official Play Integrity setup requires correct SHA-256 for the
actual signing certificate and a linked Cloud project in Google Play Console.
For exclusively outside-Play distribution the documented settings are
PLAY_RECOGNIZED not required, LICENSED not required, Device integrity minimum.
Check the Firebase App Check API (firebaseappcheck.googleapis.com) is enabled
and in the restricted Firebase key's API allowlist. The project must match the
app registration and certificate. Registration alone does not prove that your APK can obtain a valid token.
If the genuine provider cannot attest the sideloaded APK, stop before migrating
scanning; do not switch to debug or lower device integrity to bypass rejection.

https://firebase.google.com/docs/app-check/android/play-integrity-provider
https://rnfirebase.io/app-check/usage
https://rnfirebase.io/auth/usage
https://docs.expo.dev/guides/using-firebase/

## Remaining blockers

Physical device token acquisition and session persistence; signing certificate
and sideload policy; full regression/CI; existing audit findings; server-side
JWT verification, global and upstream quotas, abuse-resistant identity,
idempotency, privacy, extraction migration and production tests. Anonymous
accounts can be recreated; 5/20 per UID is not a guarantee of 5/20 per person.
No production scanning is enabled.
