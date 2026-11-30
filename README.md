# Lookout — Privacy-First Hybrid-AI Family Safety Assistant

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-teal.svg)](LICENSE)
[![Built with Firebase AI Logic](https://img.shields.io/badge/Firebase-AI_Logic_Hybrid-0F766E.svg)](https://firebase.google.com/docs/ai-logic)
[![#BuildHybridAI 2026](https://img.shields.io/badge/Hackathon-%23BuildHybridAI_2026-4338CA.svg)](#)

> **"Know she's okay, without watching her."**  
> A home camera assistant that spots falls, help gestures, absence, and plain-English custom rules—and answers family questions about the day—**without storing or uploading video**.

**Hosted Demo:** `https://project-lookout-11c52.web.app` (click **Run demo** — works with no camera and no special hardware)

> **Safety Disclaimer:** A family safety and awareness assistant. Not a medical device. It does not contact emergency services. If someone is in danger, call your local emergency number.

---

## Why Lookout Must Be Hybrid AI

Families caring for an older parent living alone face an impossible trade-off: cloud cameras violate dignity and charge monthly fees, while medical pendants only work when worn and pressed.

- **Why not cloud-only?** Watching is 24/7. Continuous cloud video destroys privacy, costs money every hour, breaks when Wi-Fi drops, and adds latency during a fall.
- **Why not on-device-only?** Caregivers aren't home; phone browsers and older laptops often lack local AI; on-device models have ~3,000-token context limits; and high-stakes fall alerts deserve a cloud second opinion when the on-device model is unsure.

**Lookout's principle:** *Watching happens continuously inside the home with zero video uploaded. Cloud AI adds reach, long-context depth, and second opinions—using text by default, and a single 512 px frame only when on-device AI is unsure and the family explicitly allows it.*

---

## Architecture & Model Ladder

```mermaid
flowchart LR
    CAM["Home Camera / Webcam / Demo Clips\n(go2rtc WebRTC at localhost:1984)"] --> T1

    subgraph HUB["Home Hub (Desktop Chrome — Always On)"]
        T1["Tier 1: MediaPipe Pose Landmarker\n33 keypoints @ 15 FPS (100% Local)"] --> DET["Deterministic Detectors (Rule A)\nFall · Help · Zones · Absence · Stillness"]
        T1 --> SK["Stick-Figure Privacy Renderer"]
        DET --> ROUTER["Hybrid AI Router (src/ai/router.ts)\nPriority Queue P0–P5 · 8 Named Reasons"]
        ROUTER --> NANO["Tier 2: On-Device Gemini Nano 4\nvia firebase/ai (ONLY_ON_DEVICE)"]
    end

    ROUTER -- "Up to 6 recent sampled frames (opt-in)\nor long/remote text" --> CLOUD["Tier 3: Cloud Gemini (gemini-3.8-flash)\nvia firebase/ai (ONLY_IN_CLOUD) + App Check"]

    HUB -- "Text-only alerts, notes,\nrollups & hubStatus" --> FB["Firebase Backend (us-central1)\nFirestore · Auth · Storage* · Remote Config · Functions (Node 22)"]
    FB --> PORTAL["Caregiver Web Portal\nAlerts · Ack · Timeline & Ask · Rules · Privacy"]
    FB --> MOBILE["Mobile Companion Apps\nAndroid (Gemini Nano 4) · iOS (Apple Foundation Models)"]
    FB --> NOTIFY["Escalation Chain (0 / 2 / 5 / 60 min)\nFCM Push · Messaging Bot · Email"]
```

*\*Alert JPEG images (≤ 100 KiB, 512 px) are strictly opt-in (`settings.alertImagesEnabled`), uploaded via a token-free Admin SDK callable (`uploadAlertImage`), and automatically deleted after 24 hours.*

---

## Hybrid AI Implementation (`src/ai/`)

All AI inference on the web runs exclusively through **`firebase/ai`** (`getAI` + `GoogleAIBackend` + `getGenerativeModel` with explicit `InferenceMode.ONLY_ON_DEVICE`, `InferenceMode.ONLY_IN_CLOUD`, and `InferenceMode.PREFER_ON_DEVICE`), reading `response.inferenceSource` and using `GenerativeModel.initializeDeviceModel()` for user-gesture model download. Chrome's `LanguageModel` API is used strictly for capability/availability detection (`src/ai/availability.ts`), never for inference.

### Rule A — Safety Alerts Never Depend on AI
- Fall (strong drop / slow floor / lost sight after drop / 60 s no-movement / 120 s backstop), Help Gesture (both wrists above shoulders and nose for 3 s), and Absence alerts fire **deterministically from Tier 1 MediaPipe pose tracking**.
- AI enriches alerts asynchronously (`confirmed_on_device`, `confirmed_in_cloud`, `check_in`, or `unconfirmed`) and can **never** silently block or cancel a strong fall alert.

### Explicit Escalation Reasons (8 Named Reasons)
Every AI decision is recorded in the live **Behind the Scenes** trace and **Telemetry Bar** with its route (`On-device · Gemini Nano`, `Cloud · Gemini`, `Pose only`, `Blocked`), latency, honest cloud image byte count (`Video bytes to cloud: 0 B`), and exact escalation reason:

| Reason | Meaning |
|---|---|
| `unclear` | On-device AI returned `unclear` / `no_person` or invalid JSON after retry |
| `disagrees_with_pose` | Strong pose fall score (`> 0.8`) while on-device AI predicted not fallen |
| `flips` | On-device answers disagreed across sampled episode frames |
| `no_on_device` | On-device Gemini Nano unavailable, downloading, or failed |
| `on_device_busy` | Serialized P0–P5 priority queue wait limit exceeded (e.g. P0 Fall > 4 s) |
| `too_long` | Prompt exceeded `ai_onDeviceMaxTokens` (3,000 tokens) after rollup compaction |
| `caregiver_device` | Question asked from a caregiver browser without local AI after 8 s Hub timeout |
| `policy_blocked` | Cloud frames disabled, Strict local AI enabled, Privacy Mode active, or daily/session cap reached |

### Per-Task Routing Matrix
- **Fall confirmation (P0, 4 s max wait):** The latest 3 images are checked on-device. Cloud review, when allowed, uses up to 6 evenly sampled images from available recent history (up to two minutes), including the latest image. No continuous video is uploaded. Privacy Mode / Strict Local blocks cloud images. Unexplained tracking loss requests review without being labeled a confirmed fall.
- **Visual custom rule check (P1, 8 s max wait):** On-device first → escalate 1 frame on `unclear` only if allowed.
- **Ask the Timeline (P2, 6 s max wait):** On Hub: on-device first → cloud fallback. On Portal: sends `ask` command to Hub (8 s wait) → cloud text fallback (first answer wins).
- **Plain-English Rule Compiler (P3, 10 s max wait):** On-device JSON structured output → deterministic code validator (`src/rules/validate.ts`) flagging missing zones, ambiguities, and unsupported identity/medical requests.
- **Activity Notes (P4, 30 s max wait):** On-device image note → **never sends routine camera frames to cloud**; drops cleanly to deterministic `pose_only` note when unavailable or busy.
- **Daily Summary (P5, idle):** `PREFER_ON_DEVICE` over hourly rollups + alerts (works offline!).

---

## Key Features Built

- **Guided Judge Demo (`/demo`):** Preloads self-hosted MediaPipe WASM/model, runs real pose tracking over a bundled fall clip, executes real hybrid AI verification via `firebase/ai`, previews email/chat delivery and a 10× escalation timeline with Acknowledge, and lets judges ask real AI questions over a seeded day of 44 timeline notes—all alongside a live **Behind the Scenes** trace.
- **Interactive Sandbox (`/try`):** Switch between 6 demo clips (`fall`, `bend`, `sit_floor`, `help_hold`, `leave_return`, `two_people`), live Webcam, or uploaded local video; test a **Simulated Clock** (Noon vs. Midnight) against plain-English schedule rules; toggle **Stick-Figure Privacy Mode** and **Hybrid vs. Strict Local AI**.
- **Home Hub (`/hub`, `/hub/pair`, `/hub/zones`):** 6-digit pairing code or Google sign-in, interactive Setup Checklist with **"Prepare on-device AI"** download progress, Screen Wake Lock, Web Locks single-tab leadership + multi-machine Firestore lease, 30 s heartbeat, interactive Polygon Zone Editor (`normal`, `bed`, `sofa`, `ignore`, `exit`), and hidden-tab monotonic backstop safety.
- **Mobile-First Caregiver Portal (`/home/:homeId/*`):**
  - **Dashboard:** Live Hub status pill, open urgent alert banner, transactional **Acknowledge** sheet (Real / False alarm / Other + `alsoSeenBy`), Privacy Mode toggle (15 / 30 / 60 min / End now), and 1-click **Summarise today**.
  - **Alert Detail:** Vertical Behind-the-Scenes decision trace, escalation log, optional 24 h image viewer, and camera-app timestamp hint.
  - **Timeline & Ask:** Merged chronological activity notes with Yesterday/Today switcher, pinned Ask bar, and clickable `HH:MM` citations that jump straight to matching notes.
  - **Plain-English Rules:** Built-in locked safety rules + natural-language compiler with single-turn clarification Q&A, 30-minute historical test, and active/paused controls.
  - **Contacts & Settings:** Main/Backup contact management, one-time messaging bot link + QR, device pairing codes + QR, honest separate privacy toggles, and confirm-to-delete Danger Zone.
- **Cloud Functions v2 (`functions/`, Node 22, `us-central1`):** `createHome`, `createDemoHome`, `createPairingCode`, `claimPairingCode`, `applyPrivacyMode`, `uploadAlertImage` (token-free JPEG validation + Admin SDK upload), `onAlertWrite` (FCM + Telegram + Email), `escalationTick`, `hubWatchdog`, `createTelegramLink`, `telegramWebhook`, `sendTestAlert`, `removeMember`, `deleteHome`, and `cleanupDemoHomes`.
- **Hardened Security Rules (`firestore.rules`, `storage.rules`):** Home-membership isolation, role-restricted writes, immutable first-ack ownership, locked built-in rules, bounded payloads, and 24/24 passing Firebase Emulator security tests.

---

## Local Setup & Development

### Prerequisites
- **Node.js 22+** and npm
- **Java 21+** (for Firebase Emulator Suite; on Windows, Android Studio JBR at `C:\Program Files\Android\Android Studio\jbr` works)
- **Chrome Desktop (v139+)** for on-device Gemini Nano 4 testing (other browsers automatically use Firebase AI Logic Cloud Fallback)

### 1. Install Dependencies
```bash
npm ci
npm --prefix functions ci
```

### 2. Environment Configuration
Copy `.env.example` to `.env.local` and fill in your Firebase Web App config (`VITE_FIREBASE_*` and `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`).

For local development with App Check enforcement enabled, create `.env.development.local` (gitignored, never bundled in production):
```env
VITE_FIREBASE_APPCHECK_DEBUG_TOKEN=your-registered-debug-token-uuid
```

### 3. Enable On-Device Gemini Nano in Chrome Desktop (Optional)
1. Open `chrome://flags/#prompt-api-for-gemini-nano` → **Enabled**
2. Open `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input` → **Enabled**
3. Restart Chrome, open `chrome://components` → check **Optimization Guide On Device Model**, or click **Prepare on-device AI** on `/hub` or `/dev/smoke`.

Lookout checks the on-device image model in the background when the app opens. Once available, it runs one image inference using a tiny built-in test image to warm up Chrome's image model. The panel shows **Warming up** until this finishes. For a first download, Chrome requires a user gesture: use **Download Gemini Nano** in the area-suggestion panel. Download progress and browser/setup errors appear there; an ongoing download is monitored until ready, then warmed automatically. Preparation uses the local-only Firebase SDK and sends no camera frames or cloud prompts. Warm-up stops after two minutes and reports any failure without blocking later area requests or automatically retrying. Warm-up may reduce first-use latency; it does not guarantee inference speed or keep Chrome's model loaded indefinitely.

### 4. Run Locally
```bash
# Start web dev server (http://localhost:5173)
npm run dev

# Open /dev/smoke (dev only) to run on-device/cloud/WebRTC smoke tests
```

### 5. Run Test Suites

For web-to-mobile pairing, alerts, and phone verification, see the [integration testing guide](docs/integration-testing.md).

```bash
# Type check + Web unit tests
npm run typecheck
npm run test:unit

# Cloud Functions build + unit tests
npm --prefix functions run build
npm --prefix functions test

# Firestore & Storage Security Rules tests (isolated demo-lookout emulators)
npm run test:emulators

# Seed a development home for web/mobile testing (CONTRACT §12)
npm run seed -- --home dev --uid <your-uid> --dry-run
```

### 6. Connecting an Existing IP Camera (go2rtc)
Lookout reads your camera's local RTSP stream through **`go2rtc`** on the Hub computer (`http://localhost:1984`). The camera can keep recording to its own SD card, and local viewing keeps the video on the LAN.
1. Edit [`docs/go2rtc.yaml`](docs/go2rtc.yaml) with your camera's local RTSP sub-stream credentials.
2. Run `go2rtc -config docs/go2rtc.yaml`.
3. On `/hub`, choose **Tapo / CCTV (go2rtc URL)** and enter `http://localhost:1984/api/webrtc?src=living_room`.

For a multi-camera home, give each go2rtc stream a distinct name. In the Hub's
camera setup, add each stream with a room label and the Hub's LAN origin
(for example, `http://lookout-hub.local:1984`). Use a working `.local` hostname
or a reserved LAN IP. The Hub tests the feeds and shares their labels and
WebRTC endpoints with paired phones. On iOS or Android, open **Live cameras**
and select a room. Configure zones per camera on the Hub; use the same **Shared
alert area** label only for zones that cover the same physical space.

Owners can enable **Remote live camera access** in the web portal's Privacy
settings. The browser Hub must be running and monitoring the requested camera.
For cellular and restrictive networks, configure a reachable TURN relay before
deploying Functions:
- **Cloudflare Calls TURN (recommended):** Set `ENABLE_REMOTE_CAMERA_TURN=true`
  and `CLOUDFLARE_TURN_KEY_ID` in `functions/.env.project-lookout-11c52`, and
  provision `CLOUDFLARE_TURN_API_TOKEN` in Firebase Secret Manager.
- **Self-hosted coturn:** Set `ENABLE_REMOTE_CAMERA_TURN=true` and
  `REMOTE_CAMERA_TURN_URLS` to the relay URLs, and provision
  `REMOTE_CAMERA_TURN_SECRET` in Firebase Secret Manager with the relay's shared
  secret.

Deploy the updated Firestore rules, indexes, and callable Functions.
The `cameraViews.expiresAt` TTL policy cleans up expired signaling documents.
Media sessions enforce expiry independently of TTL. Keep go2rtc's HTTP API
and camera RTSP ports on the LAN.

### 7. Deploy to Firebase
```bash
npm run build
npx firebase-tools@15.37.0 deploy --only hosting,firestore,storage,remoteconfig --project project-lookout-11c52
# Deploy the active push-only + remote-camera backend:
npx firebase-tools@15.37.0 deploy --only functions:createHome,functions:createDemoHome,functions:createPairingCode,functions:claimPairingCode,functions:applyPrivacyMode,functions:uploadAlertImage,functions:onAlertWrite,functions:escalationTick,functions:hubWatchdog,functions:sendTestAlert,functions:removeMember,functions:deleteHome,functions:cleanupDemoHomes,functions:reserveAiBudget,functions:onNoteWrite,functions:openRemoteCameraView,functions:getRemoteCameraIce --project project-lookout-11c52
```

### First live version (2026-11-29)

The web app is hosted at https://project-lookout-11c52.web.app. The push-only backend, Firestore indexes and security rules, and private Storage rules are deployed. Deployment container images are retained, as requested.

Before enabling browser push, generate a Web Push certificate in Firebase Console → Project settings → Cloud Messaging. Put its **public key** in `.env.local` as `VITE_FIREBASE_VAPID_KEY`, rebuild, and deploy Hosting again. Sign into the real caregiver portal, open Settings, and choose **Enable push on this browser**. Contacts must refer to a paired caregiver member with a registered device token. A successful backend send is not proof that a device displayed a notification; verify receipt on the intended device.

Telegram and email are deferred. Their controls are disabled for real homes. Enabling Telegram later requires `ENABLE_TELEGRAM=true`, both Telegram secrets, deploying its link/webhook functions, and configuring the bot webhook. Email needs a real provider and `ENABLE_EMAIL=true`.

Verified against a disposable live home: one-time Hub pairing, alert trigger, private image upload/read, acknowledgement stopping escalation, hourly timeline rollups, daily AI budget reservation, privacy rejection of uploads, member revocation, and home cleanup. Repeat with `node scripts/verify-live-backend.mjs` using the existing ignored local Firebase config and registered App Check debug token. It creates disposable users/data and deletes them afterward; it does not register notification recipients.

Local fall alerts are announced before database writes finish; the Hub explicitly shows pending or failed synchronization. Optional absence/stillness rules honor pauses and configured duration thresholds. Hourly summaries preserve timeline facts for longer Ask queries. Real web AI calls reserve a shared per-home daily allowance on the server before cloud inference; native AI calls still need equivalent budget integration.

Remaining device checks: real Google sign-in, production App Check attestation, camera/on-device inference, actual push receipt and notification taps, and an iOS build on macOS. Passing tests and a backend smoke check do not establish detection reliability in a real home.

---

## Mobile Companion Apps & Shared Contract

The web Hub and native Android/iOS companion apps share a versioned data contract:
- [`contract/CONTRACT.md`](contract/CONTRACT.md) — Firestore schema, FCM push payload, pairing, Ask routing, and privacy rules
- [`contract/types.ts`](contract/types.ts) — Shared TypeScript contract types v1.0
- [`docs/TEAMMATE-START-HERE.md`](docs/TEAMMATE-START-HERE.md) — Native Android (Kotlin + Gemini Nano 4 via Firebase AI Logic) and iOS (Swift + Apple Foundation Models via Firebase AI Logic) build guide

---

## Third-Party Libraries & Disclosure

No pre-existing code was used; all application code was authored fresh for `#BuildHybridAI 2026`. Open-source dependencies are declared in [`package.json`](package.json) and [`functions/package.json`](functions/package.json) (`react`, `react-router-dom`, `firebase`, `@mediapipe/tasks-vision`, `zod`, `lucide-react`, `qrcode`, `tailwindcss`, `vite`, `vitest`, `firebase-admin`, `firebase-functions`).

Licensed under **GNU AGPL-3.0** — see [`LICENSE`](LICENSE).
