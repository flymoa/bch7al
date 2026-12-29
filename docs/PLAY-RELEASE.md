# bch7al? 4.0.5 · Google Play release checklist

Package `com.bch7al.app` · [original audit](GOOGLE-PLAY-AUDIT.md) · [review branch](https://github.com/flymoa/bch7al/tree/codex/google-play-readiness)

**Hold store submission until enrollment, hosting and signing are complete.** No purchase history migration is needed. A tester with an APK signed by another certificate must export and verify a backup before uninstalling.

## Release scope

The public Android build uses Google ML Kit’s bundled Latin text model. It works offline, returns text and line positions to the existing receipt parser, and preserves manual entry and correction. Enter Arabic-only items by hand. The public profile does not upload receipts to Gemini. Free Gemini [terms](https://ai.google.dev/gemini-api/terms) prohibit personal, sensitive and confidential input and allow human review. Keep that path in [private testing](FIREBASE-RUNTIME.md) with synthetic data.

## Implementation and checks

- [x] Expo 58 dependencies aligned and version numbers synchronized. Expo Doctor passed all 20 checks.
- [x] npm audit returned zero findings including development dependencies. The lockfile overrides gRPC for Firestore, css-select for SVG and minimatch for Expo fingerprinting. The latter two cross major versions. Check the affected APIs with `node tests/dependency-smoke.cjs` and reassess overrides whenever their parents change.
- [x] Type checking, lint, app tests and Android JS export. Production config rejects a remote scan URL, private scanner mode, active diagnostics and an incorrect policy URL.
- [x] Automatic Android backup disabled and cloud and device-transfer exclusions generated. Camera, internet and vibration remain in the prebuild manifest. Audio recording, overlays and legacy storage permissions are blocked. Verify the merged manifest for every final bundle.
- [x] [French store copy and reviewer instructions](play/listing.md), [icon](play/icon.png), [feature graphic](play/feature.png) and [French policy](play/privacy.html) prepared.
- [ ] Verify [Android bundle checks](https://github.com/flymoa/bch7al/actions/workflows/play-bundle.yml). CI publishes an unsigned production build and its SHA-256 for local signing.
- [ ] Review [emulator screenshots and offline receipt recognition](https://github.com/flymoa/bch7al/actions/workflows/play-screenshots.yml). Only its disposable checkout contains synthetic data. Verify the final listing screens match the Play-installed app.

## Before the first upload

1. **Register the owner.** The owner must [create the Play Console account](https://play.google.com/console/signup), choose the correct account type, accept the developer agreement, pay the registration fee and finish identity and device verification. Supply the public support email. The policy currently uses the public GitHub identity flymoa and a link to GitHub Issues for general questions. Replace or supplement this with a private support channel before launch.
2. **Publish the policy after review.** Merge the reviewed changes. In repository Settings → Pages, select GitHub Actions. From Actions, run “Publish privacy policy” on main. Only the standalone French page is staged. The destination is [https://flymoa.github.io/bch7al/](https://flymoa.github.io/bch7al/). Verify anonymous HTTPS access and the link in Réglages before submitting. For local validation run `node scripts/privacy-page.js` and inspect `dist/policy/index.html`.
3. **Complete Play declarations.** See [Data safety notes](play/data-safety.md). Confirm the audience, ads and content rating, app access, store country availability, shopping category and support contact. No advertising integration was found.
4. **Prepare signing.** Keep `com.bch7al.app` and the same upload key for later releases. Build with the owner's EAS account or download the verified unsigned production bundle from GitHub Actions. Verify the workflow's commit and SHA-256 before signing. Use the private upload keystore and the `bch7al-upload` alias. For local signing run `jarsigner -keystore /secure/path/upload-key.p12 -signedjar app.aab app-release.aab bch7al-upload` and enter the password when prompted. Store the keystore and password securely. Each AAB after the first must use a version code higher than the one already uploaded. For EAS set the remote version code and configure the same upload key before running `npx eas-cli@latest build --platform android --profile production`. Use Play App Signing.
5. **Validate the signed artifact.** Record commit, build ID, SHA-256, version name and code. Run `jarsigner -verify -verbose -certs app.aab` and compare `keytool -printcert -jarfile app.aab` with the upload certificate. Reject debug signing. Run `bundletool validate --bundle=app.aab`, `bundletool dump manifest --bundle=app.aab --module=base > /tmp/merged.xml`, `python3 scripts/check-android.py /tmp/merged.xml --merged` and `python3 scripts/check-bundle.py app.aab`. Verify the current Play target API requirement, final permissions, native ABI coverage and 16 KB packaging and runtime compatibility.
6. **Test via Play.** Upload to internal testing once authorized. Check fresh install, compatible upgrade, camera denial, cancellation, gallery import, retries, airplane mode, manual entry, French and Arabic text, monthly summaries, price comparisons, lists, restore and merge recovery. Include large text, dark mode, an older phone and a current 16 KB device. Check pre-launch reports, crashes and ANRs. Resolve regressions and complete any required closed test before seeking production approval.
