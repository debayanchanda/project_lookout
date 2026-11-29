# Lookout — Technical Smoke Tests & Verification Log

Date: 2026-11-29  
Firebase Project: `project-lookout-11c52` (`us-central1`)

## Summary of Active Fallbacks (§25)
- **Non-Nano browsers (e.g. headless Chromium, Firefox, Safari, older Chrome):** `getAvailability()` returns `unavailable` (or `downloading` before user gesture); the Hybrid Router transparently routes AI checks to `Cloud · Gemini` (`gemini-3.8-flash`) via `firebase/ai` (`InferenceMode.ONLY_IN_CLOUD`) with reason `no_on_device` and displays `"No on-device model in this browser → cloud"`.
- **Offline / Functions-not-yet-deployed demo mode:** `ensureDemoHome` falls back gracefully to a seeded local in-memory/session repository while still running real MediaPipe Pose Landmarker and real `firebase/ai` inference.
- **Routine activity notes (§29.3):** Never upload frames to cloud; always drop cleanly to deterministic `pose_only` notes when on-device image inference is unavailable or busy.
- **Rule A safety guarantee (§29.3):** High-confidence fall (`poseScore >= 0.8`), slow-floor (60 s), lost-sight-after-drop (60 s), no-movement (60 s), 2-minute backstop, help gesture, and absence alerts fire immediately from Tier 1 MediaPipe without waiting for AI.

## Verification Checklist (§20)

| # | Check | Status | Verified Evidence |
|---|---|---|---|
| 1 | `firebase/ai` cloud multimodal (`gemini-3.8-flash`) with App Check | **PASS (Live)** | Live `/demo` fall check sent 1 resized JPEG (26.6 KB) via `firebase/ai` (`6234 ms`) and returned structured `fallen` verdict: `"A person is lying flat on their back on the hardwood floor in everyday clothing."` |
| 2 | `firebase/ai` Ask structured output (CONTRACT §7.2) with App Check | **PASS (Live)** | Live `/demo` Step 4 Ask `"When did she last eat?"` returned grounded answer (`5786 ms`) citing `18:40` and `19:25` from seeded notes (`Video bytes to cloud: 0 B`). |
| 3 | `firebase/ai` hybrid modes (`ONLY_ON_DEVICE`, `ONLY_IN_CLOUD`, `PREFER_ON_DEVICE`), `responseConstraint` + `responseSchema`, `inferenceSource` | **PASS (Unit + Code)** | 57/57 unit tests in `src/ai/`; `/dev/smoke` available for live on-device Gemini Nano 4 check on Chrome Desktop v139+ with Nano flags. |
| 4 | Self-hosted MediaPipe Pose Landmarker (`/mediapipe/wasm` + `pose_landmarker_lite.task`) | **PASS (Live)** | Loaded 5.78 MB model + WASM locally (`200 OK`), tracked real 33-point skeleton on `/demos/fall.mp4` even at 1–2 fps software rendering, and automatically detected fall in `kitchen` zone. |
| 5 | Deterministic Detectors (Fall fast/slow/backstop, Help, Absence, Stillness, Zones, Multi-person) | **PASS (Unit + Live)** | 47/47 unit tests across 5 fixtures + live `/demo` auto-transition Watch → Fall → Alert (Rule A immediate alert followed by in-place AI enrichment). |
| 6 | Firestore & Storage Security Rules (Isolated Emulators) | **PASS (Emulator)** | 24/24 isolated `demo-lookout` emulator tests passing across auth, firestore, and storage. |
| 7 | Cloud Functions v2 (Node 22, `us-central1`) | **PASS (Build + Unit)** | `tsc` clean + 40/40 unit tests passing (pairing, notifications, escalation, token-free alert image upload, Telegram webhook, homes). |
| 8 | Production Vite bundle (`npm run build`) & TypeScript (`tsc --noEmit`) | **PASS** | 0 TypeScript errors; clean code-split production bundle in `dist/`. |
| 9 | Interactive Browser QA (`/`, `/demo`, `/try`, `/hub`, `/home/demo` + all Portal tabs) | **PASS (Live)** | All 5 routes and all 5 Guided Demo steps verified live with 0 failed network requests (`>= 400`). |
| 10 | go2rtc local WebRTC (`http://localhost:1984/api/webrtc`) + Tapo IR night mode | **Ready for hardware** | `docs/go2rtc.yaml`, `openWebRtcSource`, and `/dev/smoke` check (e) ready for physical camera verification on the Hub machine. |
