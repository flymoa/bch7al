# Private Firebase and Gemini testing

**The Play and preview profiles use local recognition.** They exclude native React Native Firebase autolinking and ignore google-services.json. The Android module bundles Google ML Kit Latin text recognition. See the [Play release checklist](PLAY-RELEASE.md) for the public release.

Only builds explicitly configured with `EXPO_PUBLIC_BCH7AL_SCANNER=private-gemini` use the Worker. Set that value during configuration, native build and bundling. Supply the matching Firebase client and pinned `EXPO_PUBLIC_BCH7AL_SCAN_URL`. Keep the Gemini key on the Worker. Use synthetic receipts only, with eligible adult testers in permitted regions. Do not send personal, sensitive or confidential information to free Gemini. Review [Google’s terms](https://ai.google.dev/gemini-api/terms) before testing.

After consent, private scanning and credit checks use anonymous Firebase Auth and App Check with Play Integrity. The app sends resized synthetic receipt photos through the pinned Cloudflare Worker. The test diagnostic explicitly requests tokens independently of receipt consent. The adapter uses a native App Check bridge pinned to RNFirebase 27.2.0. Verify compatibility on upgrades.

## Development and standalone APK testing

The following workflows produce test artifacts. Sideloaded builds can have different signatures and attestation results from Play installations.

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
- Repeat camera, gallery and retry checks with synthetic receipts after consent. Verify manual entry after declining.
- Normal production release build (without the test flag) must contain no visible diagnostic section.

## Historical sideload setup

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
