# Google Play readiness for bch7al?

Historical baseline for the original online build. See [current release status](PLAY-RELEASE.md) for the on-device Play version.

**Hold production submission.** Reviewed commit `44080b9`, package `com.bch7al.app`, Expo version name 4.0.5. This assessment assumes receipt scanning is part of the launch. No production service, signing key, Play Console account or user receipt was used.

## Release blockers

1. **The production build can silently lose scanning.** The checkout has no google-services.json. When it is absent, app.config.js drops the Firebase plugins and file reference. The APK workflow supplies Firebase and the pinned URL, but eas.json does not establish either input. Remote EAS settings remain unverified. In src/scan.ts lines 8 and 41 the app advertises scanning even when every read will fail. For a scan-enabled release, fail the production build unless the Android Firebase file matches the package and bch7al-security project, the endpoint passes src/security/scan-transport.ts validation and runtime diagnostics are off. Supply the file securely before Expo resolves the config. Keep provider secrets on the Worker. For a manual-only launch, hide scan actions and credits and remove scan claims.
2. **The photo disclosure is inaccurate and easy to miss.** src/app/camera.tsx lines 48–50 says users supply their own API key. The actual flow sends a resized image through the Cloudflare Worker to Gemini. Gallery selection and repeat scans can bypass that permission screen. Settings mentions Google but no in-app privacy policy link was found. Put an accurate French explanation and affirmative choice before the first upload from either path, with a manual alternative. Confirm the actual provider plan, permitted data use and retention before accepting real receipts. Update README.md, package.json and docs/FIREBASE-RUNTIME.md to match.
3. **No verified Play artifact.** .github/workflows/android-apk.yml runs assembleRelease. The generated Gradle release configuration uses debug signing by default. Keep that APK for testing. Build an upload-signed production AAB with EAS, verify the remote version code against Play history and use Play App Signing. Register the Play app signing certificate SHA-256 with Firebase and verify App Check on a Play-installed build. A differently signed Play install may require removing the old APK. Export and verify a backup before any uninstall.

## Privacy and permissions

- Publish a public privacy policy, link it in Settings and Play Console, and reconcile Data safety with actual SDK and provider behavior. Cover photo contents including possible personal or payment details, Firebase anonymous identifiers, integrity checks, processing purposes, recipients, retention, deletion and contact details. Confirm whether Play account deletion rules apply to the anonymous identity flow.
- Opening Settings requests credits even before a scan (src/app/settings.tsx lines 88–95). With a configured URL this can trigger anonymous authentication and attestation. Review when these should begin. The Worker tracks usage by UID and sets a 48-hour replay record lifetime with periodic cleanup (backend/src/quota.ts). That interval says nothing about provider logs or image retention.
- User-initiated product search sends product details to a browser. CSV exports and the pre-merge recovery file contain purchase history. The generated manifest enables Android backup, while src/app/index.tsx says purchases only exist on the phone. Review backup exclusions for SQLite and the recovery CSV, or qualify that claim.
- Isolated Android prebuild declared RECORD_AUDIO and SYSTEM_ALERT_WINDOW. No receipt feature justifies either. The installed image-picker plugin adds audio by default even with camera audio disabled. Set its microphonePermission to false and remove unnecessary overlay access. Review legacy storage permissions capped at API 32. Verify the final merged AAB permissions and camera, picker and backup behavior on old and current Android versions. Manifest declarations alone do not show actual microphone use.

## Verification record

| Check | Outcome |
| --- | --- |
| App and backend TypeScript, Expo lint | Passed using installed dependencies and existing generated Worker types |
| npm test | All six suites passed, including simulated provider failures |
| Additional tests | Secure scan, pilot, Firebase authentication, credits, quota, concurrent Durable Object requests, disabled route and release gate passed locally |
| Database performance and design document check | Passed up to 100,000 synthetic purchases on host. Device performance remains unknown |
| npm ci dry runs in isolation | Default and legacy peer resolution passed with different package counts. Align EAS with CI and verify a clean native build |
| Android prebuild and production JS export | Passed without Firebase configuration. Hermes bundle about 3.7 MB |
| Expo Doctor | 17/20 passed. Schema and React Native Directory checks hit network errors. Six patch mismatches confirmed by expo install --check |
| npm audit --omit=dev | 10 high and 5 moderate dependency findings. Android runtime exposure has not been established |

Review Expo 58.1.5, linking 58.0.18, router 58.1.2, sharing 58.0.25, splash-screen 58.0.16 and sqlite 58.0.20 against the lockfile. Triage grpc-js via Firebase, css-what and domutils, minimatch and node-forge. Avoid automatic forced fixes that downgrade Firebase or react-native-svg. Check whether unused ML Kit text recognition can be removed. Re-run the checks after updates. Align package.json (4.0.4) with app.json (4.0.5) for release tracking.

## Acceptance checks before rollout

- Inspect the signed AAB with bundletool and Play Console. Verify package, version, target API against the current Play requirement, supported ABIs, 16 KB page size compatibility of native libraries and final permissions. The installed React Native catalog defaults to target 36. No Android SDK or device was available to confirm the artifact.
- Run internal testing on a fresh install and a compatible upgrade. Check offline launch and manual saves, French and Arabic receipt text, camera denial, gallery cancellation, upload cancellation, quota exhaustion, retry without duplicate charges, process restart, CSV restore and merge recovery. Use synthetic receipts. Verify an ordinary non-owner can scan and see correct credits. Local disabled-mode tests do not verify deployed Worker flags or provider availability.
- Review Play pre-launch reports, crash and ANR results, listing screenshots, reviewer access instructions, content rating, audience, ads declaration and any account-specific closed testing requirement. Resolve blockers before staged rollout.

[Play user data policy](https://support.google.com/googleplay/android-developer/answer/10144311) · [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469) · [Target API](https://support.google.com/googleplay/android-developer/answer/11926878) · [16 KB page sizes](https://developer.android.com/guide/practices/page-sizes) · [Play App Signing](https://developer.android.com/studio/publish/app-signing)
