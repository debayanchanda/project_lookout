# Lookout: start here (mobile builder)

You're building the Android/iOS app in parallel with the web Hub. Read in this order (about 30 min):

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

## 2a. Your stack (decided: native)
**Android: Kotlin** (Compose suggested; use Kotlin, not Java: on-device structured output needs `@Generable` data classes + KSP)
- `com.google.firebase:firebase-ai` + `com.google.firebase:firebase-ai-ondevice` (beta), Firebase BoM, `firebase-messaging`, `firebase-firestore`, `firebase-auth`, `firebase-appcheck-playintegrity` (+ debug provider).
- Hybrid: `Firebase.ai(backend = GenerativeBackend.googleAI())` with `OnDeviceConfig(mode = InferenceMode.PREFER_ON_DEVICE)` (or `ONLY_ON_DEVICE` for the proof shot). Gemini Nano 4 downloads in the background via AICore/ML Kit on first use: trigger it early and show status.
- Single-turn only; text (+ one Bitmap) on-device.

**iOS: Swift** (SwiftUI suggested), iOS 26+, Apple Intelligence enabled on the device
- `FirebaseAILogic` via Swift Package Manager (firebase-ios-sdk), `FirebaseMessaging`, `FirebaseFirestore`, `FirebaseAuth`, `FirebaseAppCheck` (App Attest + debug).
- Hybrid: `ai.generativeModelSession(model: .hybridModel(primary: FirebaseAI.SystemLanguageModel.default, secondary: ai.geminiModel(name: <cloud model>)))`. Text only on-device, ~4,096 tokens, experimental.
- Push needs an APNs key uploaded to Firebase. A free Apple ID can run on your own device but **can't use push**; if you have no paid account, show alerts via a live Firestore listener while the app is open (fine for the video).

**Scope for both apps (same thin set):** sign-in + join home → alert list + push + acknowledge → Ask answered **on-device**. Then image notifications, privacy switch, timeline.

**First thing to do:** a 10-line on-device smoke test on each phone (the shared Ask prompt from CONTRACT §7.2 with 5 made-up notes) and confirm the response says it ran on-device. That's the hackathon requirement for each platform.

## 3. Skip (web-only internals)
Spec §4–6 (web code, vision, detectors), §8.1–8.4 and §8.9–8.10 (web router internals), §17 (web demo), §22 (web plan).

## 4. First hour together
1. Firebase project + Blaze; register Android + iOS apps; App Check (Play Integrity / App Attest + debug providers).
2. Read the contract together; agree or change anything **now** (bump to v1.1 if changed).
3. Decide who writes `onAlertWrite` (push Function).
4. Web builder runs `npm run seed -- --home dev --uid <your uid>` (Sunday night) so you can build against real-looking data.

## 5. Rules of the road
- Contract changes: tell the other person first; additive only.
- On-device inference **must** go through Firebase AI Logic (Android `firebase-ai` + `firebase-ai-ondevice`; iOS Firebase AI Logic hybrid with Apple Foundation Models). Calling Gemini Nano/AICore or Apple `FoundationModels` directly doesn't count for the hackathon.
- No keys or secrets in the repo.
