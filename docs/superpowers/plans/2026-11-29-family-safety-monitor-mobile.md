# Lookout Mobile (iOS & Android — Shared Flutter + Native AI Bridges) Spec & Implementation Plan

> **Status:** Ready to build (Nov 29, 2026)
> **Platform scope:** Single Flutter codebase (`mobile/`) targeting **both iOS and Android** (`com.lookout.family`)
> **Shared contract:** [`contract/CONTRACT.md`](../../../contract/CONTRACT.md) **v1.1** + [`contract/types.ts`](../../../contract/types.ts) **v1.1**
> **Parent product spec:** [`../specs/2026-11-29-family-safety-monitor-design.md`](../specs/2026-11-29-family-safety-monitor-design.md) (§1, §3, §7, §10, §14, §16, §18.13–18.14, §29)
> **Firebase setup reference:** [`../../TEAMMATE-START-HERE.md`](../../TEAMMATE-START-HERE.md#6-firebase-setup-and-local-development)
> **Target freeze:** Mon Nov 30, 2026, 22:00 IST (Hard deadline: Dec 1, 2026, 03:30 IST)

---

## 1. Architecture: One Flutter Codebase + Thin Native Firebase AI Logic Bridges

**Goal:** Ship a polished, connected caregiver companion app on **both iOS and Android** from one codebase while staying 100 % compliant with `#BuildHybridAI 2026` rules (official native Firebase AI Logic hybrid SDK imported and called at runtime on each platform).

```
┌────────────────────────────────────────────────────────────────────────────┐
│  Shared Flutter / Dart Layer (mobile/lib/)  — ~95 % of code                │
│  • UI: Sign-In, Pairing, Alerts, Alert Detail, Ack, Ask, Timeline, Privacy │
│  • Firebase plugins: Auth, Firestore, Storage, Messaging, RemoteConfig,    │
│    AppCheck, Cloud Functions                                               │
│  • Pure logic: Ask context builder, token estimator, 3-tier Ask router,    │
│    home-timezone formatter, alert/note models                              │
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ MethodChannel("com.lookout.family/hybrid_ai")
            ┌───────────────────┴───────────────────┐
            ▼                                       ▼
┌─────────────────────────────────┐   ┌──────────────────────────────────────┐
│ iOS Native Bridge (Swift, ~5 %) │   │ Android Native Bridge (Kotlin, ~5 %) │
│ mobile/ios/Runner/              │   │ mobile/android/.../                  │
│   HybridAIBridge.swift          │   │   HybridAIBridge.kt                  │
│ • iOS 26+ / Apple Intelligence  │   │ • Android w/ AICore Gemini Nano 4    │
│ • FirebaseAILogic (SPM) +       │   │ • firebase-ai + firebase-ai-ondevice │
│   Apple FoundationModels        │   │ • OnDeviceConfig(PREFER_ON_DEVICE /  │
│ • SystemLanguageModel.default   │   │   ONLY_ON_DEVICE / ONLY_IN_CLOUD)    │
│ • ai.geminiLanguageModel(name:) │   │ • App Check Play Integrity / Debug   │
│ • App Check App Attest / Debug  │   │ • LookoutMessagingService.kt (FCM)   │
└─────────────────────────────────┘   └──────────────────────────────────────┘
```

### Why This Split Is Mandatory & Optimal
1. **Hackathon rule compliance:** Dart's `firebase_ai` plugin does not expose hybrid on-device inference (Apple Foundation Models on iOS / Gemini Nano 4 via AICore on Android). Routing `Ask` through `HybridAIBridge.swift` and `HybridAIBridge.kt` calls the exact official Firebase AI Logic hybrid SDKs at runtime on both OSes.
2. **Speed on a hackathon clock:** UI, state management, Firestore transactions, Remote Config, Auth, Storage, and unit-tested Ask logic are written **once** in Dart.
3. **Auditability:** Both native bridge files live at obvious paths (`mobile/ios/Runner/HybridAIBridge.swift` and `mobile/android/app/src/main/kotlin/com/lookout/family/HybridAIBridge.kt`) and must be linked in `README.md` and the Devpost description for both human and automated code judges.

---

## 2. Global Constraints & Non-Negotiables

- **Shared Firebase project:** `project-lookout-11c52` (`885045576809`), Firestore region `us-central1`, bundle/package ID **`com.lookout.family`** on both platforms.
- **App Check FIRST:** Initialize Firebase App Check **before** any Firestore, Storage, Functions, or AI Logic call.
  - Debug builds: `AppCheckDebugProviderFactory` (iOS) / `DebugAppCheckProviderFactory` (Android) — register each physical test phone's printed debug token in Firebase Console. Never commit debug tokens.
  - Release builds: `AppAttestProviderFactory` (iOS) / `PlayIntegrityAppCheckProviderFactory` (Android).
- **Physical Remote Config keys (underscores, never dots):**
  - `ai_cloudFastModel` (default `"gemini-3.8-flash"`)
  - `ai_askHubTimeoutSec` (default `8`)
  - `ai_onDeviceMaxTokensAndroid` (default `3000`)
  - `ai_onDeviceMaxTokensIos` (default `3500`)
  - `app_minVersion` (default `"0.1.0"`)
- **Contract v1.1 wire discipline:**
  - Read/write only the collections permitted for mobile in `CONTRACT.md` §2 (`homes`, `members`, `alerts`, `notes`, `rollups`, `commands`, `answers`, `hubStatus`, read-only `rules`).
  - Write only `members/{ownUid}.fcmTokens`, transactional alert acknowledgement fields, and `commands` (`ask` / `privacy`).
  - Unknown fields are ignored; missing optional fields never crash.
  - Order lists by `serverAt` desc; display all timestamps in `homes.timezone` (IANA), appending `"home time"` when the phone's timezone differs.
- **Honest telemetry & labels:** Never call a cloud response "on-device", and never guess `confidence: "found"` on ungrounded fallback text.
- **Disclaimer:** Show verbatim in Sign-In / Settings footer: *"A family safety and awareness assistant. Not a medical device. It does not contact emergency services. If someone is in danger, call your local emergency number."*
- **No secrets in Git:** `GoogleService-Info.plist`, `google-services.json`, `.env.*`, signing keys, and App Check debug tokens stay gitignored.
- **Only claim platforms recorded in the video:** Do not select Android or iOS on Devpost unless physical-device on-device execution footage is in the ≤ 3-minute YouTube video.

---

## 3. Native Bridge Contract (`MethodChannel`)

Channel name: **`com.lookout.family/hybrid_ai`**

### 3.1 Methods

#### `checkAvailability() -> Map<String, Any>`
Returns device capability without running inference:
```json
{
  "platform": "ios | android",
  "onDeviceStatus": "ready | downloading | unavailable",
  "reason": "optional human-readable detail (e.g. Apple Intelligence disabled / AICore downloading)",
  "maxTokens": 3500
}
```

#### `generateAsk(args: Map<String, Any>) -> Map<String, Any>`
Request arguments:
```json
{
  "mode": "prefer_on_device | only_on_device | only_in_cloud",
  "systemInstruction": "You answer a family member's question...",
  "prompt": "Context + Question",
  "cloudModel": "gemini-3.8-flash",
  "timeoutMs": 15000
}
```
Response map (matches `HybridBridgeResult` in `contract/types.ts` v1.1):
```json
{
  "ok": true,
  "answer": "She had lunch at the kitchen table from 12:35 to 12:58.",
  "noteTimes": ["12:35", "12:58"],
  "confidence": "found",
  "source": "on_device",
  "latencyMs": 740,
  "modelName": "apple_foundation_model | gemini_nano | gemini-3.8-flash",
  "escalationReason": null,
  "error": null
}
```
On failure (`ok: false`), returns `"error": "unavailable | timeout | invalid | policy_blocked"` and `"escalationReason": "no_on_device | too_long | unclear"` so the Dart 3-tier Ask router can escalate cleanly without crashing.

### 3.2 iOS Native Implementation (`mobile/ios/Runner/HybridAIBridge.swift`)
- **Requirements:** iOS 26.0+ deployment target (or `@available(iOS 26.0, *)` guard with cloud-only fallback on older iOS), Flutter Swift Package Manager enabled (`flutter config --enable-swift-package-manager`), `firebase-ios-sdk` v12.13+ / v13+ with `FirebaseAILogic` + `FirebaseAppCheck`.
- **Current SDK API (Firebase Apple SDK v13+):**
  - *Note:* `GenerativeModelSession`, `HybridModel`, and `FirebaseAI.SystemLanguageModel` were removed in v13+. Use Apple's `FoundationModels.LanguageModelSession` with both models conforming to `LanguageModel`:
    - **On-device:** `SystemLanguageModel.default` (check `SystemLanguageModel.default.availability == .available`).
    - **Cloud (via Firebase AI Logic):** `FirebaseAI.firebaseAI(backend: .googleAI()).geminiLanguageModel(name: cloudModel)`.
- **Structured output:**
  - Define `@Generable struct AskModelOutput { var answer: String; var noteTimes: [String]; var confidence: String }`.
  - Verify `session.respond(to: prompt, generating: AskModelOutput.self)` in Task M1 smoke test.
  - **Conservative fallback (if `@Generable` fails or errors on a prompt):** call `session.respond(to: prompt)`, extract `\b\d{2}:\d{2}\b` times, and set `confidence = "found"` **only** if `noteTimes` is non-empty and the text does not contain refusal phrases (*"didn't see"*, *"don't know"*, *"no notes"*); otherwise set `confidence = "not_found"`.
- **Routing inside Swift bridge:**
  - `only_on_device`: require `SystemLanguageModel.default.availability == .available`; run on-device or return `ok: false, escalationReason: "no_on_device"`.
  - `prefer_on_device`: try `SystemLanguageModel.default` first; if unavailable or throws context-window/model error, fall back to `ai.geminiLanguageModel(name: cloudModel)` with `source: "in_cloud"` and matching `escalationReason`.
  - `only_in_cloud`: call `ai.geminiLanguageModel(name: cloudModel)` directly with `source: "in_cloud"`.

### 3.3 Android Native Implementation (`mobile/android/app/src/main/kotlin/com/lookout/family/HybridAIBridge.kt`)
- **Dependencies (`mobile/android/app/build.gradle.kts`):**
  - `implementation(platform("com.google.firebase:firebase-bom:34.10.0"))` (or latest compatible BoM)
  - `implementation("com.google.firebase:firebase-ai")`
  - `implementation("com.google.firebase:firebase-ai-ondevice:16.0.0-beta01")` (or latest release)
  - `implementation("com.google.firebase:firebase-appcheck-playintegrity")`
  - `debugImplementation("com.google.firebase:firebase-appcheck-debug")`
- **Hybrid SDK call:**
  - Map `mode` to `InferenceMode.PREFER_ON_DEVICE`, `InferenceMode.ONLY_ON_DEVICE`, or `InferenceMode.ONLY_IN_CLOUD`.
  - Instantiate:
    ```kotlin
    val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
      modelName = cloudModel,
      systemInstruction = content { text(systemInstruction) },
      onDeviceConfig = OnDeviceConfig(mode = inferenceMode)
    )
    ```
  - Read the actual inference source reported by the response/exception path (never assume on-device succeeded without confirming it ran locally; for explicit source attribution in `prefer_on_device`, try `ONLY_ON_DEVICE` first or inspect response source metadata so `source` is 100 % honest).
  - Parse/validate `{ answer, noteTimes, confidence }` via `@Generable` + KSP (or strict JSON parsing with one retry, falling back to `ok: false, error: "invalid"`).
- **Background Push (`LookoutMessagingService.kt`):**
  - Handles **data-only** high-priority FCM messages per `CONTRACT.md` §5.
  - Creates 3 channels on app start: `urgent_alerts` (`IMPORTANCE_HIGH`), `check_ins` (`IMPORTANCE_DEFAULT`), `info` (`IMPORTANCE_LOW`).
  - Uses `alertId.hashCode()` as notification ID so re-notifies replace in place.
  - On `kind == "alert_update"` (`acknowledged` / `resolved` / `auto_resolved`): silently updates or cancels the notification with no sound/vibration.
  - If `hasImage == "true"`: downloads `homes/{homeId}/alerts/{alertId}.jpg` via authenticated Firebase Storage and renders `NotificationCompat.BigPictureStyle` (gracefully falls back to text-only on 404 or timeout).

---

## 4. Flutter App Structure (`mobile/`)

```
mobile/
  pubspec.yaml
  lib/
    main.dart                       # App Check FIRST, Firebase init, TZ init, router
    config/
      remote_config.dart            # Physical underscored keys + local defaults
      constants.dart                # Copy strings (§18.14), disclaimer, channels
    models/
      home.dart                     # HomeDoc, Zone, HomeSettings
      member.dart                   # MemberDoc, UserDoc
      alert.dart                    # AlertDoc, RouteStep, Decision, Severity, Status
      timeline.dart                 # NoteDoc, RollupDoc, AnswerDoc, CommandDoc
      hub_status.dart               # HubStatusDoc (offline if lastBeatAt > 2 min)
      rule.dart                     # RuleDoc (read-only)
    services/
      auth_service.dart             # Google Sign-In, user doc read, sign-out cleanup
      pairing_service.dart          # claimPairingCode({code, deviceName}) + dev switcher
      firestore_repo.dart           # Typed streams + transactional acknowledgeAlert
      storage_service.dart          # Fetch alert JPEG (graceful 404 handling)
      push_service.dart             # FCM token arrayUnion/arrayRemove, foreground handlers
      hybrid_ai_bridge.dart         # MethodChannel("com.lookout.family/hybrid_ai") client
    ai/
      time_parse.dart               # "this morning", "last night", "yesterday", default today
      ask_context.dart              # CONTRACT §7.1 formatter + token budget + rollup fallback
      ask_router.dart               # 3-tier router: On-device -> Hub (if online, 8s) -> Cloud
    ui/
      theme.dart                    # Calm high-contrast theme, >=44px tap targets, WCAG AA
      shell/
        app_shell.dart              # Persistent HubStatus pill + Urgent Alert banner + 3 tabs
      screens/
        sign_in_screen.dart         # Continue with Google + disclaimer
        join_home_screen.dart       # 6-digit pairing code + QR (P1) + dev home picker
        alerts_screen.dart          # Open alerts first, severity badges, pull-to-refresh
        alert_detail_screen.dart    # Image, route trace, escalation log, Acknowledge button
        ack_sheet.dart              # Real / False alarm / Other + note + already-handled check
        ask_timeline_screen.dart    # Ask chips + input + source badge + live notes timeline
        privacy_settings_screen.dart# 15/30/60/End privacy switch, Hub & AI diagnostics, Rules
        smoke_test_screen.dart      # Dev-only go/no-go smoke test (on-device + cloud + offline)
      widgets/
        status_pill.dart            # Monitoring / Limited / Offline / Privacy until HH:MM
        route_badge.dart            # Answered on this phone / home computer / cloud
        reason_chip.dart            # 8 escalation reasons with plain-English tooltips
        disclaimer_footer.dart
  ios/
    Runner/
      AppDelegate.swift             # Registers HybridAIBridge + AppCheckDebugProviderFactory
      HybridAIBridge.swift          # FirebaseAILogic (geminiLanguageModel) + FoundationModels
  android/
    app/src/main/kotlin/com/lookout/family/
      MainActivity.kt               # Registers HybridAIBridge + App Check
      HybridAIBridge.kt             # firebase-ai + firebase-ai-ondevice (Gemini Nano 4)
      LookoutMessagingService.kt    # Data-only FCM channels, BigPicture, silent updates
  test/
    models_test.dart
    time_parse_test.dart
    ask_context_test.dart
    ask_router_test.dart
    ack_logic_test.dart
```

---

## 5. UX & Screen Spec (Mobile Caregiver App)

Design tokens & copy follow [design.md §18.13–18.15](file:///Users/debayanchanda/github/project_lookout/docs/superpowers/specs/2026-11-29-family-safety-monitor-design.md#L823-L845): calm palette, contrast ≥ 4.5:1, icons + text on every badge (never color alone), tap targets ≥ 44 px, home-time display with `"HH:MM home time"` when phone TZ differs.

1. **Sign-In (`/signin`):** App title ("Lookout"), pitch line, **[Continue with Google]**, Disclaimer footer.
2. **Join Home (`/join`):** Shown when `users/{uid}.homes` is empty. 6-digit code input + **[Join home]** (calls `claimPairingCode({ code, deviceName })`), optional **[Scan QR]** (P1), plus a debug-only **"Dev home"** shortcut when admin-provisioned. Error messages: *"Code expired. Ask for a new one"*, *"Code already used"*, *"Invalid code"*.
3. **Persistent App Shell:**
   - Top bar: Home nickname (`homes.name`) + `StatusPill` (`Monitoring` / `Coverage limited` / `Hub offline` / `Privacy until HH:MM`).
   - Sticky red banner across all tabs whenever any `status == "open"` urgent alert exists (tapping opens Alert Detail).
   - 3-tab bottom navigation: **Alerts** · **Ask & Day** · **Privacy & More**.
4. **Alerts Tab & Alert Detail:**
   - Open alerts pinned at top, then recent resolved/acknowledged (limit 50, ordered by `serverAt` desc).
   - Card shows: title (*"Possible fall in the kitchen"*), home time + *"sent late"* tag if applicable, `contextLine`, decision badge (*"Confirmed by on-device AI"*, *"Still on the floor after 2 minutes"*, etc.), quick **[Acknowledge]** button.
   - Detail screen shows: optional alert JPEG (from Storage if `hasImage == true`; graceful text-only fallback on 404), vertical **How it was decided** route trace (`RouteStep[]` + `ReasonChip`), escalation status, and **[Acknowledge]** → `AckSheet` (radio: **Real** / **False alarm** / **Other**, note ≤ 280 chars). If already acknowledged by another caregiver, shows *"Already handled by {ackByName} at {time}"* and appends to `alsoSeenBy`.
5. **Ask & Day Tab (Core Hybrid AI Showcase):**
   - Top quick chips: **"When did she last eat?"**, **"Anything unusual this morning?"**, **"Summarise her day"**, **"Why did you alert me?"** + free-text Ask bar.
   - Optional **"Proof Mode: On-device only"** toggle (passes `mode: "only_on_device"` — ideal for the Airplane Mode / Wi-Fi-off demo shot in the video!).
   - Answer card shows: response text, **Source Badge** (*"Answered on this phone · 0.7 s"* / *"Answered by the home computer · 1.9 s"* / *"Answered in the cloud · 1.2 s"*), clickable `HH:MM` time chips that scroll the timeline to that note, and escalation reason chip if it fell back.
   - Below Ask: live vertical **Activity Timeline** (`notes` listening to `untilAt` extensions, `rollups` for earlier hours, concern indicator, `"No one in view"` spans).
6. **Privacy & More Tab:**
   - **Privacy Mode card:** **[15 min] [30 min] [60 min]** / **[End now]** buttons writing `commands` `{ kind: "privacy" }`. Status reflects `homes.privacyUntil` only (never optimistic); shows *"Pending: home computer is offline"* when Hub is offline.
   - **Home Hub & AI Diagnostics card:** Hub `state`, `camera`, `fps`, `lastBeatAt`, plus **This Phone's On-Device AI status** (`Apple Foundation Model: Ready` / `Gemini Nano 4: Ready` / `Unavailable -> Cloud fallback`), and link to dev Smoke Test screen (debug builds only).
   - **Rules (read-only, P1):** List of active rules from `homes/{homeId}/rules`.
   - **Sign out** (removes current FCM token via `arrayRemove` before `FirebaseAuth.instance.signOut()`), Disclaimer footer, app version check against `app_minVersion`.

---

## 6. Sequenced Implementation Plan

### Prerequisites (Hour 0 — Unblock Before Coding)
- [ ] **Pre-1:** Pull `GoogleService-Info.plist` (`1:885045576809:ios:9372778cec8ca0a0558ef8`) and `google-services.json` (`1:885045576809:android:8a7875eb082e251f558ef8`) using Firebase CLI (keep gitignored).
- [ ] **Pre-2:** Confirm Apple Intelligence is toggled **On** and downloaded on the physical iPhone 16 (iOS 27.2.1).
- [ ] **Pre-3:** Register the iOS App Check debug token (printed on first launch) in Firebase Console; if building Android, register debug SHA-1 + Android App Check debug token and re-download `google-services.json`.
- [ ] **Pre-4:** Ensure an admin provisions a seeded dev home in `project-lookout-11c52` and adds your Google Auth `uid` to `homes/{devHomeId}/members/{uid}` (`role: "caregiver"`) and `users/{uid}.homes`.

---

### Phase P0 — Must Ship (Core Demo & Hackathon Requirement)

#### Task M0: Flutter Scaffold, Firebase Core, App Check & Remote Config
- **Files:** `mobile/pubspec.yaml`, `mobile/lib/main.dart`, `mobile/lib/config/remote_config.dart`, `mobile/lib/config/constants.dart`, iOS Runner & Android Gradle config (`com.lookout.family`).
- **Steps:**
  1. Run `flutter create --org com.lookout --project-name lookout_mobile --platforms=ios,android mobile` (adjust bundle ID/applicationId to exact `com.lookout.family` and iOS deployment target to `26.0` or `16.0` with `@available(iOS 26.0, *)`).
  2. Verify `flutter config --enable-swift-package-manager` is `true` (already enabled on this Mac).
  3. Add FlutterFire packages (`firebase_core`, `firebase_auth`, `google_sign_in`, `cloud_firestore`, `firebase_storage`, `firebase_messaging`, `firebase_app_check`, `firebase_remote_config`, `cloud_functions`, `flutter_local_notifications`, `timezone`, `go_router`).
  4. Initialize **App Check before any Firebase service** (debug provider in `kDebugMode`, App Attest / Play Integrity in release).
  5. Load physical underscored Remote Config keys (`ai_cloudFastModel`, `ai_askHubTimeoutSec`, `ai_onDeviceMaxTokensAndroid`, `ai_onDeviceMaxTokensIos`, `app_minVersion`) with matching defaults; never throw if fetch fails.
- **Verify:** App launches on physical iPhone 16, prints App Check debug token, and builds cleanly for Android (`flutter build apk --debug` when Android SDK is available).

#### Task M1 (Go/No-Go Gate): Native `HybridAIBridge` (iOS + Android) & Smoke Test
- **Files:**
  - `mobile/ios/Runner/HybridAIBridge.swift` + `mobile/ios/Runner/AppDelegate.swift`
  - `mobile/android/app/src/main/kotlin/com/lookout/family/HybridAIBridge.kt` + `MainActivity.kt`
  - `mobile/lib/services/hybrid_ai_bridge.dart`
  - `mobile/lib/ui/screens/smoke_test_screen.dart`
- **Steps:**
  1. Add `FirebaseAILogic` via Xcode SPM on iOS (`firebase-ios-sdk` v12.13+/v13+) and `firebase-ai` + `firebase-ai-ondevice` in `mobile/android/app/build.gradle.kts`.
  2. Implement `checkAvailability` and `generateAsk` in both `HybridAIBridge.swift` and `HybridAIBridge.kt` per §3.
  3. Build `SmokeTestScreen` with 4 buttons:
     - **Check Availability** (prints `onDeviceStatus`, `maxTokens`)
     - **Ask On-Device Only** (runs CONTRACT §7.2 prompt over 5 hardcoded sample notes with `mode: "only_on_device"` — test with **Airplane Mode ON**!)
     - **Ask Hybrid (`prefer_on_device`)**
     - **Ask Cloud Only (`only_in_cloud`)** (verifies App Check + `gemini-3.8-flash`)
  4. Run on physical iPhone 16 (and Android Nano device if available); confirm `source == "on_device"` works **offline** and `source == "in_cloud"` succeeds with App Check. Record latencies in `docs/smoke-results.md`.

#### Task M2: Shared Contract Models & Timezone Helpers (Unit-Tested)
- **Files:** `mobile/lib/models/*.dart`, `mobile/lib/ai/time_parse.dart`, `mobile/test/models_test.dart`, `mobile/test/time_parse_test.dart`.
- **Steps:**
  1. Implement immutable Dart models with `fromFirestore` / `toJson` matching `contract/types.ts` v1.1 (ignoring unknown fields, tolerating missing optionals).
  2. Implement home-timezone formatting (`formatHomeTime(epochMs, homeTz, deviceTz)` → `"14:02"` or `"14:02 home time"`).
  3. Implement `parseTimeRange(question, now, homeTz)` covering `"this morning"`, `"afternoon"`, `"evening"`, `"last night"`, `"yesterday"`, `"last hour"`, `"at 3pm"`, default today.
  4. Write unit tests (`flutter test`).

#### Task M3: Ask Context Builder & 3-Tier Hybrid Router (Unit-Tested)
- **Files:** `mobile/lib/ai/ask_context.dart`, `mobile/lib/ai/ask_router.dart`, `mobile/test/ask_context_test.dart`, `mobile/test/ask_router_test.dart`.
- **Steps:**
  1. Build prompt context in exact `CONTRACT.md` §7.1 format (`HH:MM–HH:MM | zone | activity | concern` + hourly rollups).
  2. Enforce platform token budget (`ai_onDeviceMaxTokensIos` = 3,500; `ai_onDeviceMaxTokensAndroid` = 3,000; `chars / 4`). Over budget → rollups only → still over → skip step 1 with `too_long`.
  3. Implement 3-tier `AskRouter`:
     - Tier 1: Call `HybridAIBridge.generateAsk(mode: "only_on_device")` if available and within budget (or honor Proof Mode `only_on_device`).
     - Tier 2: Check `hubStatus.isOnline` (`lastBeatAt` within 2 min). If offline → **skip immediately**. If online → write `commands/{id}` (`kind: "ask"`) and listen to `answers/{id}` with timeout `ai_askHubTimeoutSec` (8 s).
     - Tier 3: Call `HybridAIBridge.generateAsk(mode: "only_in_cloud")`. First answer wins (ignore late Hub answer).
  4. Unit test every branch with mocked `HybridAIBridge` and fake Firestore/timers.

#### Task M4: Auth, Dev Home Access & Firestore Repositories
- **Files:** `mobile/lib/services/auth_service.dart`, `mobile/lib/services/pairing_service.dart`, `mobile/lib/services/firestore_repo.dart`, `mobile/lib/services/storage_service.dart`.
- **Steps:**
  1. Wire Google Sign-In (`firebase_auth` + `google_sign_in`).
  2. Watch `users/{uid}` for `homes[]`; load selected `homes/{homeId}`.
  3. Implement `claimPairingCode({ code, deviceName })` callable wrapper + error mapping (`not-found`, `deadline-exceeded`, `already-exists`, `resource-exhausted`).
  4. Implement real-time streams for `alerts` (limit 50, `serverAt` desc), `notes`, `rollups`, `hubStatus/current`.
  5. Implement **transactional** `acknowledgeAlert(homeId, alertId, uid, name, outcome, note)`:
     - If `ackBy` is null → set `ackBy`, `ackByName`, `ackAt = FieldValue.serverTimestamp()`, `status = "acknowledged"`, optional `ackOutcome` & `ackNote` (≤ 280 chars).
     - If `ackBy` already set → append `{ uid, name, at: epochMs }` to `alsoSeenBy` and return `{ alreadyHandledBy, at }`.
     - If `ackBy == uid` → allow editing `ackOutcome` / `ackNote` only.

#### Task M5: Core Caregiver UI (Sign-In, Join, Alerts, Alert Detail, Ack, Ask & Day)
- **Files:** `mobile/lib/ui/shell/app_shell.dart`, `mobile/lib/ui/screens/{sign_in,join_home,alerts,alert_detail,ack_sheet,ask_timeline}_screen.dart`, `mobile/lib/ui/widgets/*.dart`.
- **Steps:**
  1. Build clean, calm, high-contrast Material 3 / adaptive UI with persistent `StatusPill` + sticky red urgent alert banner.
  2. Wire Alerts list → Alert Detail (with Storage image fetch when `hasImage == true` + vertical `RouteStep` trace) → `AckSheet`.
  3. Wire Ask & Day tab: 4 quick chips + text box + Proof Mode toggle + answer bubble with source badge & clickable `HH:MM` scroll links + live `notes` list below.
- **Verify:** End-to-end on physical iPhone 16 against seeded dev home: view alert, acknowledge it (verify Firestore doc updated), ask *"When did she last eat?"* in Airplane Mode (confirm `"Answered on this phone"`), then ask a longer question online to confirm cloud fallback works.

---

### Phase P1 — Push, Privacy Switch & Polish (After P0 Works End-to-End)

#### Task M6: Push Notifications (Android Data-Only FCM + iOS APNs / Foreground Fallback)
- **Files:** `mobile/lib/services/push_service.dart`, `mobile/android/.../LookoutMessagingService.kt`, iOS `AppDelegate.swift` notification setup.
- **Steps:**
  1. On sign-in and `onTokenRefresh`, register FCM token via `arrayUnion` on `homes/{homeId}/members/{uid}.fcmTokens`; remove via `arrayRemove` on sign-out.
  2. Implement Android `LookoutMessagingService.kt` handling data-only payloads (`urgent_alerts`, `check_ins`, `info` channels, BigPicture alert image download, silent cancel/update on `kind == "alert_update"`).
  3. Configure iOS APNs permission prompt + foreground banner handling + tap deep-link to `/alerts/:alertId`. *(If no paid Apple Developer account is configured, keep in-app Firestore listener alerts active and omit APNs entitlement.)*

#### Task M7: Privacy Mode Switch & Diagnostics Screen
- **Files:** `mobile/lib/ui/screens/privacy_settings_screen.dart`.
- **Steps:**
  1. Implement `15 / 30 / 60 min` and `End now` (`minutes: 0`) privacy commands writing `homes/{homeId}/commands`.
  2. Display active state strictly from `homes/{homeId}.privacyUntil` + show *"Pending: home computer is offline"* when `hubStatus` is offline.
  3. Show Hub status details, on-device AI readiness card, app version check (`app_minVersion`), and Sign Out.

#### Task M8: Stretch Polish (Only If Time Permits Before Mon 20:00 IST)
- QR scanner for `fsm://pair?code=123456`.
- Read-only `rules` list screen (`homes/{homeId}/rules`).
- Date switcher (`Yesterday / Today`) on the Timeline.

#### Task M9: Verification, Video Shots & Submission Prep
- **Manual checklist before freeze (Mon Nov 30, 22:00 IST):**
  - [ ] Physical iPhone 16: Google Sign-In → live alert appears → tap & acknowledge → status updates on Web Hub/Portal.
  - [ ] Physical iPhone 16: Airplane Mode ON → Ask *"When did she last eat?"* → returns grounded answer with badge **"Answered on this phone"** (record screen for video `1:55–2:30`!).
  - [ ] Physical iPhone 16: Cloud fallback tested & labelled **"Answered in the cloud"**.
  - [ ] Physical Android (if Nano 4 device is on hand): same on-device Ask + data-only push notification test (record for video; if no Nano 4 Android device is available, claim **Web + iOS** on Devpost and note Android support in the shared Flutter codebase).
  - [ ] Confirm zero secrets (`GoogleService-Info.plist`, `google-services.json`, debug tokens) in `git status`.
  - [ ] Update root `README.md` with Flutter build instructions and direct links to `mobile/ios/Runner/HybridAIBridge.swift` and `mobile/android/app/src/main/kotlin/com/lookout/family/HybridAIBridge.kt`.
