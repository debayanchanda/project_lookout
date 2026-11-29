# Lookout: start here (mobile builder)

You're building the Android/iOS app in parallel with the web Hub. Read in this order (about 30 min):

**All “Spec §…” references below mean the [detailed v2 design](superpowers/specs/2026-11-29-family-safety-monitor-design.md), not either root-level historical spec.** Read its [§29 review](superpowers/specs/2026-11-29-family-safety-monitor-design.md#29-pre-build-review-and-firebase-setup-2026-11-29) before implementing. Current work is Firebase setup and review; the app, seed script and Functions listed below are planned deliverables, not existing commands.

## 1. Must read
| What | Where | Why |
|---|---|---|
| The contract | [`contract/CONTRACT.md`](../contract/CONTRACT.md) + [`contract/types.ts`](../contract/types.ts) | Exactly what you read/write in Firebase, push format, pairing, Ask, privacy. **Code against this.** |
| What we're building and why | Spec §1 (Intent) | Audience, why hybrid, goals, anti-goals |
| Architecture | Spec §3 (roles, topology) | Where the camera, Hub, cloud and your app sit |
| Which AI runs where | Spec §7 (model ladder) and §8.5 (escalation reasons) | Same vocabulary in your UI (route badges, reasons) |
| Your scope | Spec §16 (mobile) | Connected mode first; one real on-device call per platform is required |
| Alerts | Spec §10 (lifecycle, escalation, severity) | What the user sees and when |
| Privacy | Spec §14 + §16.4 | What may leave the house; alert images are opt-in |

## 2. Useful
- Spec §18.13–18.14: component names and **exact copy** (use the same wording in the app).
- Spec §19.3: alert edge cases; §16.3: push edge cases.
- Spec §11.5: Cloud Functions (pairing, push) you depend on.
- Spec §23: video script (your shots: push with image, on-device Ask on the phone).

## 2a. Your stack (decided: single Flutter codebase + native Firebase AI Logic bridges)

> **Detailed mobile spec & task plan:** [`superpowers/plans/2026-11-29-family-safety-monitor-mobile.md`](superpowers/plans/2026-11-29-family-safety-monitor-mobile.md)

**Why one codebase:** ~95 % of the app (UI, Auth, Firestore, Storage, FCM, Remote Config, App Check, Ask context builder) lives in **one shared Flutter/Dart app (`mobile/`)**, while the hybrid on-device/cloud AI call goes through a thin `MethodChannel("com.lookout.family/hybrid_ai")` into the official native Firebase AI Logic SDK on each OS. This satisfies `#BuildHybridAI 2026` rules on both iOS and Android without building two separate UIs.

**Shared Flutter layer (`mobile/lib/`):**
- Flutter 3.44+ / Dart 3.12+ with Swift Package Manager enabled (`flutter config --enable-swift-package-manager`).
- Packages: `firebase_core`, `firebase_auth`, `google_sign_in`, `cloud_firestore`, `firebase_messaging`, `firebase_storage`, `firebase_app_check`, `firebase_remote_config`, `cloud_functions`, `flutter_local_notifications`, `timezone`, `go_router`.

**iOS native bridge (`mobile/ios/Runner/HybridAIBridge.swift`) — iOS 26+, Apple Intelligence enabled:**
- SPM packages from `firebase-ios-sdk` (v12.13+ / v13+): `FirebaseAILogic`, `FirebaseAppCheck` (App Attest + `AppCheckDebugProviderFactory` in debug).
- Hybrid pattern (Firebase Apple SDK v13+ replaced the removed `GenerativeModelSession`/`HybridModel` types): uses Apple's native `FoundationModels` `LanguageModelSession` with **`SystemLanguageModel.default`** for on-device execution and **`FirebaseAI.firebaseAI(backend: .googleAI()).geminiLanguageModel(name: cloudModel)`** for cloud fallback. Both share the same `LanguageModel` protocol + `@Generable` structured output surface.
- Text-only on-device (~4,096 tokens; prompt budget `3,500` via `ai_onDeviceMaxTokensIos`).
- Push needs an APNs key uploaded to Firebase. A free Apple ID can run on your physical iPhone via Xcode but **can't use APNs push**; show alerts via the live Firestore listener while the app is open. Show alert images in-app (no Notification Service Extension in hackathon scope).

**Android native bridge (`mobile/android/app/src/main/kotlin/com/lookout/family/HybridAIBridge.kt`) — Gemini Nano 4–capable devices:**
- Gradle deps: Firebase BoM (`com.google.firebase:firebase-bom:34.10.0+`), `com.google.firebase:firebase-ai`, `com.google.firebase:firebase-ai-ondevice` (beta), `firebase-appcheck-playintegrity` (+ debug provider).
- Hybrid: `Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(modelName = cloudModel, onDeviceConfig = OnDeviceConfig(mode = InferenceMode.PREFER_ON_DEVICE))` (or `ONLY_ON_DEVICE` for the proof shot). Gemini Nano downloads via AICore/ML Kit on first use — trigger early and show status.
- Single-turn, text (+ single Bitmap if needed) on-device; prompt budget `3,000` via `ai_onDeviceMaxTokensAndroid`.
- Receives **data-only** high-priority FCM messages so `onMessageReceived` runs in the background (supporting BigPicture alert image + silent `alert_update` replacement).

**Scope (one shared app for both OSes):** sign-in + join home → live alert list + push + acknowledge → **Ask answered on-device** with source badge. Then in-app alert images, privacy switch, activity timeline, Hub status.

**First thing to do:** scaffold `mobile/`, drop in `GoogleService-Info.plist` / `google-services.json`, register the App Check debug token in Firebase Console, and run a 10-line on-device smoke test through `HybridAIBridge` with 5 made-up notes confirming `source == "on_device"`. That's the hackathon requirement for each claimed platform.

## 3. Skip (web-only internals)
Spec §4–6 (web code, vision, detectors), §8.1–8.4 and §8.9–8.10 (web router internals), §17 (web demo), §22 (web plan).

## 4. First hour together
1. Use the project and registered apps in §6. Blaze is already enabled. Native App Check/signing/APNs integration is deferred until mobile credentials are ready.
2. Read the contract together; agree or change anything **now** (bump to v1.1 if changed).
3. Decide who writes `onAlertWrite` (push Function).
4. Web builder runs `npm run seed -- --home dev --uid <your uid>` (Sunday night) so you can build against real-looking data.

## 5. Rules of the road
- Contract changes: tell the other person first; additive only (`contract/CONTRACT.md` is currently **v1.1**).
- On-device/hybrid inference **must** go through the native Firebase AI Logic bridges (`mobile/ios/Runner/HybridAIBridge.swift` using `FirebaseAILogic` `geminiLanguageModel` + `FoundationModels` `SystemLanguageModel.default`; `mobile/android/.../HybridAIBridge.kt` using `firebase-ai` + `firebase-ai-ondevice`). Never bypass Firebase AI Logic or rely solely on Dart's cloud-only `firebase_ai` plugin.
- Document both native bridge paths explicitly in `README.md` and the Devpost description so automated and human judges see Firebase AI Logic called at runtime on each platform.
- Only claim iOS or Android on Devpost if you show real on-device execution on physical hardware in the ≤ 3-minute video.
- No keys, debug tokens, `google-services.json`, `GoogleService-Info.plist`, or secrets in the repo.

## 6. Firebase setup and local development

### Shared project and apps

| Setting | Value |
|---|---|
| Project | `project-lookout-11c52` ([console](https://console.firebase.google.com/project/project-lookout-11c52/overview)) |
| Project number | `885045576809` |
| Firestore | `(default)`, Standard edition, `us-central1` |
| Future Functions region | `us-central1`; use Node 22 when implementing Functions |
| Web app ID | `1:885045576809:web:1f5814e632d48339558ef8` |
| Android app ID | `1:885045576809:android:8a7875eb082e251f558ef8` |
| Android package | `com.lookout.family` |
| iOS app ID | `1:885045576809:ios:9372778cec8ca0a0558ef8` |
| iOS bundle ID | `com.lookout.family` |
| Storage bucket | `project-lookout-11c52.firebasestorage.app`, `US-CENTRAL1` |
| Hosting site | `project-lookout-11c52`; SPA configuration prepared for future `dist/` output |

Google and Anonymous Auth are enabled. Authorized domains are `localhost`, `project-lookout-11c52.web.app`, and `project-lookout-11c52.firebaseapp.com`. Production custom domains must be added to Auth and reCAPTCHA when chosen. A shared Firebase project does not automatically sign a user into every device; each app signs in and uses server-provisioned home membership.

Web reCAPTCHA Enterprise is registered for both Hosting domains. Firestore, Storage and AI Logic enforce App Check. Initialize App Check **before** these SDKs. On localhost use the registered private debug token, not production reCAPTCHA. Native App Check registrations need the teammate's real signing/device information or a separately registered development debug token; no mobile production attestation is claimed ready yet.

### Configuration files

The current machine has `.env.local` with public web configuration, `.env.development.local` with the **private** web App Check debug token, and native SDK files under `.firebase/`. All are gitignored. Debug tokens bypass attestation and must never enter production bundles, screenshots, logs, or source control. Future web initialization must additionally gate the debug provider on `import.meta.env.DEV`.

On another authorized machine, sign into Firebase CLI and download fresh SDK configurations:

```sh
npx firebase-tools@15.37.0 login
npx firebase-tools@15.37.0 use project-lookout-11c52
npx firebase-tools@15.37.0 apps:sdkconfig WEB 1:885045576809:web:1f5814e632d48339558ef8 --project project-lookout-11c52
npx firebase-tools@15.37.0 apps:sdkconfig ANDROID 1:885045576809:android:8a7875eb082e251f558ef8 --out google-services.json --project project-lookout-11c52
npx firebase-tools@15.37.0 apps:sdkconfig IOS 1:885045576809:ios:9372778cec8ca0a0558ef8 --out GoogleService-Info.plist --project project-lookout-11c52
```

Place native config files in the native projects when those exist. After adding Android signing fingerprints, download `google-services.json` again to obtain updated OAuth configuration. No service-account private key is needed for client applications.

### What is provisioned, and what is not

| Component | Setup status |
|---|---|
| Authentication | Google + Anonymous enabled and configuration read back. Actual app sign-in remains an integration test. |
| Firestore rules | Deployed and byte-for-byte checked against `firestore.rules`; home membership required, role/field validation, server-owned bootstrap/membership. |
| Firestore indexes / pairing TTL | All four composite indexes verified `READY`; `pairingCodes.expiresAt` TTL verified `ACTIVE`. Claims still must check expiration synchronously because TTL deletion is asynchronous. |
| Storage rules | Deployed and checked against `storage.rules`. Authenticated home-member reads expire after 24 h. **Client writes remain denied** pending a validated private upload path. |
| Storage membership checks | The Firebase Storage service agent has the required `roles/firebaserules.firestoreServiceAgent` role; permission was read back and verified. Non-interactive rules deployment alone does not grant it. |
| Storage bucket controls | One-day lifecycle eligibility for `homes/`, soft delete disabled, object versioning disabled, public access prevention enforced. GET CORS limited to Hosting domains and localhost ports 5173/4173. `storage.bucket.json` records these separately applied settings. |
| Remote Config | Published version 1: 24 typed defaults, read back and compared to `remoteconfig.template.json`. |
| AI Logic | Gemini Developer API configured; App Check enforced. Live debug-token exchange and a synthetic text request to `gemini-3.8-flash` returned the expected `OK`. Native/browser on-device inference and production reCAPTCHA remain app integration tests. |
| Hosting | Site exists and `firebase.json` is prepared. No website has been deployed in this setup step. |
| Backend prerequisites | Cloud Functions, Cloud Run, Cloud Build, Artifact Registry, Eventarc, Scheduler, Pub/Sub, Secret Manager and FCM APIs enabled. No Functions, scheduler jobs, messages or email/Telegram integrations deployed. |
| Mobile integration | Apps registered. Android SHA-1/SHA-256, Apple Team/App Attest/APNs details deferred by the user. Push delivery and native Google sign-in remain unverified. |
| Budget / quotas | Client defaults published; these do not enforce spending. No custom billing alert or per-home server quota is configured. Set before a public demo. |

No production homes/users/test alerts were seeded during this setup. Home creation, contact/rule/settings writes, privacy application, pairing and notifications require implementation. Until then, a trusted admin can explicitly provision test membership; clients cannot self-enroll. Use emulators for development rather than weakening live rules.

### Remote Config wire names

The dotted names in the original spec/contract are logical identifiers. Firebase parameter names cannot contain dots. The physical mapping is **replace every `.` with `_`**, preserving casing:

| Logical key used in prose | Actual Firebase parameter | Default |
|---|---|---|
| `ai.cloudFastModel` | `ai_cloudFastModel` | `gemini-3.8-flash` |
| `ai.cloudStrongModel` | `ai_cloudStrongModel` | `gemini-4-hydrogen` |
| `ai.askHubTimeoutSec` | `ai_askHubTimeoutSec` | `8` |
| `ai.onDeviceMaxTokensAndroid` | `ai_onDeviceMaxTokensAndroid` | `3000` |
| `ai.onDeviceMaxTokensIos` | `ai_onDeviceMaxTokensIos` | `3500` |
| `app.minVersion` | `app_minVersion` | `0.1.0` |

The complete defaults are in [`remoteconfig.template.json`](../remoteconfig.template.json). Both builders should use these physical keys in Firebase SDK calls and bundle matching local fallbacks. This mapping does not change the Firestore contract.

### Validation and maintenance

The setup has **19 passing emulator tests**, covering unauthenticated/cross-home denial, role escalation, field validation on updates, acknowledgements, token registration, commands, orphaned subcollections, private image reads and denied client uploads. Tests use isolated `demo-lookout` emulators, never the live project. They do not prove complete product flows, concurrent ack behavior, real-device attestation, push delivery or 24-hour expiry timing. Firebase also compiled both rulesets successfully. Installed npm dependencies audited with zero reported vulnerabilities; the lockfile includes a patched gRPC override.

```sh
npm ci
npm run test:emulators
npx firebase-tools@15.37.0 deploy --only firestore,storage,remoteconfig --project project-lookout-11c52
```

Emulators require a supported Java runtime (Java 21+). On this Windows machine the Android Studio JBR at `C:/Program Files/Android/Android Studio/jbr` works; set `JAVA_HOME` and add its `bin` to `PATH` if Java is not found. `npm test` runs the emulator suite too; `npm run test:rules` alone requires already-running emulators.

`firebase deploy` does **not** apply `storage.bucket.json`, Auth provider settings, App Check providers/enforcement or API enablement. Those were configured separately and must be checked when provisioning another project. Keep debug credentials separate from shareable configuration.
