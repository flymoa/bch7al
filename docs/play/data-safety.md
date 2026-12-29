# Data safety worksheet for the Android Play build

Use this worksheet when completing Play Console. Verify against the signed AAB and current SDK disclosures. It describes the public on-device build, excluding private Firebase and Gemini testing.

| Data or feature | Expected behavior and declaration review |
| --- | --- |
| Receipt images and recognized text | Processed on the device. No photo or OCR result upload by the reader. Camera access and Android photo selection are user initiated. |
| Purchase history, budgets and shopping lists | Stored locally. CSV exports are explicitly initiated by the user. Review the exemption for user-directed transfers to destinations selected by the user. |
| Search | A user-initiated external Google search can contain a product name, store and barcode. Review the external browser flow and applicable user-directed transfer rules. |
| ML Kit installation identifier | Review “Device or other IDs” for collection by the bundled recognizer, for diagnostics and usage analytics. |
| ML Kit diagnostics and usage | Review “App info and performance” and “App activity”. Google describes device and application information, versions, latency, image format, resolution, input and output sizes, feature events and errors. |
| Accounts, advertising and tracking | The Play profile has no sign-in, Firebase account creation, scan credit tracking or advertising integration. Verify final SDK initialization and permissions. |

Google describes HTTPS encryption and no onward third-party transfer for metrics covered by its ML Kit disclosures. Confirm the service-provider classification against the current Play definitions. Determine whether collection begins at SDK initialization or only after optional scanning before choosing required or optional collection. Do not claim that the entire app collects no data. Verify retention and deletion answers, including any other SDKs identified in Play Console. Local deletion does not delete exported files.

Sources include [ML Kit terms](https://developers.google.com/ml-kit/terms), [Android ML Kit data disclosure](https://developers.google.com/ml-kit/android-data-disclosure) and [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469).
