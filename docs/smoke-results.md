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


## Demo UI and tracking review — 2026-11-29 (local build)

This entry supersedes the earlier single-image and generated-demo observations above.

- Rebuilt the landing page around licensed, real staged footage. The guided demo now previews push delivery; email and Telegram are explicitly planned.
- Sandbox areas are scoped to each clip, webcam, and selected upload. Personal sources start empty and local-only. The left area panel draws polygons directly on the correctly proportioned video; drawing pauses playback. Sandbox histories contain only observations from the current run.
- Alert toasts appear bottom-right and expire even while camera frames cause continuous rerenders. Activity arrives newest-first on the right, with technical trace collapsed. Loading, paused, and finished playback have distinct status text.
- Fixed source replacement races and the guided demo cleanup that previously stopped callbacks on Watch → Review. Seeking resets movement histories and invalidates outstanding review results.
- Local CV keeps the lite model as primary and attempts throttled full-model rotated re-detection after tracking disappears. An established person lost away from a side/top edge or marked exit requests an uncertain image review. Missing landmarks alone, including review errors, do not create a confirmed fall.
- Cloud fall review samples up to six chronological images from available recent history, capped at two minutes. This is sampled-image context, not a continuous 30–120 second video upload. Daily frame reservation logic counts all sampled images.

Validation: the full web suite passed 233 tests; the final affected-file run passed 24 tests including two additional source replacement regressions (235 distinct web tests). Backend tests passed 43; TypeScript and production web/backend builds passed. Browser checks covered the landing page and mobile menu, real staged fall → movement-based alert with cloud off, resting-on-bed clip → no fall alert, upload area/history isolation, area drawing, and uncertain tracking-loss review with zero cloud image bytes.

CV limitation: the supplied private fall clip still exhibits lost landmarks and changing track IDs. It now exposes unexplained loss and requests review, but continuous tracking is not reliable. A local CPU comparison produced pose outputs in 158/290 sampled frames for lite and 142/290 for full; rotated full inference found 15 additional outputs. These counts are not accuracy measurements and include possible false detections. No private clip images were sent to cloud. Browser on-device image AI was unavailable, so the private test correctly reported that review was blocked in local-only mode. Real cloud temporal review and caregiver device receipt were not revalidated in this UI pass.

Public research clips, license, and attribution: public/demos/real/credits.txt. Private test material and benchmark artifacts remain ignored under .artifacts/test-clips and .artifacts/vision-review.


## Fall CV regression — 2026-11-29 (local only, not published)

This supersedes the down-phase tracking limitation in the preceding entry for the supplied doorstep clip, on this tested browser/machine. It is not a general accuracy certification.

### Tracking diagnosis
The exact same self-hosted lite model, VIDEO options, and 10 fps samples were compared between browser delegates. During the annotated down interval (11–20 seconds), GPU returned no usable torso in 90 samples; CPU returned usable torsos in 86/90. CPU full also returned 86/90, so replacing lite with full did not improve that interval. “Usable” means at least three shoulder/hip landmarks with visibility >= 0.3; this measures coverage, not independently verified detection accuracy. Self-hosted WASM hashes matched the installed package.

The production runner now explicitly selects CPU. Normal-speed playback through that runner produced usable torsos on 109/109 analysed frames in the same down interval, with the same tracked ID throughout. The actual sandbox was also visually checked: the skeleton followed the person on the driveway while down. CPU performance in the full sandbox was approximately 7–9 fps on this machine. We have established a delegate-dependent failure here, not the underlying GPU/driver defect or behavior on every device.

### Fall and alert behavior
The old rule assumed hips move downward in image coordinates. This person falls away from an elevated camera: their hips move upward while projected body height collapses. A separate posture-collapse candidate now requires recent visible upright evidence, at least 35% projected-height reduction, a horizontal torso, and a continuous low hold. It respects bed/sofa/ignore areas, does not invent downward velocity, and uses a lower evidence score.

Replaying the recorded live output now produces one possible-fall event at 13.738 seconds, instead of the former late 24.197-second event during recovery. The 10 fps CPU recording produces one event at 14.401 seconds. The new event requests an immediate check-in, independently of image AI availability. Copy explicitly says the possible fall is unconfirmed; AI may enrich the same alert. Missing tracking by itself still does not create a fall alert.

### Browser and automated checks
- Actual uploaded private clip, Strict local enabled, no predefined areas: skeleton visible on the down person, one bottom-right toast, one check-in alert with neutral unconfirmed wording.
- Real staged public walking-fall clip: one alert.
- Deliberate lying on a marked bed: zero alerts.
- Full web suite: 244 tests passed before the final alert-policy/continuous-hold additions. Final affected run: 45 tests passed, including those additions; 246 distinct web tests across these runs. TypeScript and production build passed. Existing large Firebase bundle warning remains.
- Diagnostic comparison is available only in development at /dev/vision-review. It supports local files, fixed-frame delegate/model comparison, the actual live runner, frame inspection, and local JSON downloads. Private recordings remain under ignored .artifacts/vision-review; no private footage is bundled.
- No Firebase deployment, push delivery test, or cloud review of the private clip was performed.

### Remaining limitations
Brief false skeletons occur on parked cars, and there are gaps during the initial transition and recovery. The fixed ground interval is continuous in the measured live run, but detection is not reliable across every part of the scene. A separate EfficientDet-Lite0 person-filter experiment did not reliably reject false car skeletons and missed real people; it was not added to the app. Intentional lying on unmarked floor can still resemble a fall; the resulting check-in must remain unconfirmed. Broader camera/device and multi-person validation is required before claiming general reliability.


## Animated walkthrough and incident review — 2026-11-29 (local review only)

- Replaced the interactive guided demo with a 68-second scripted UI walkthrough: cursor-driven bed-area marking, real staged fall footage, notification, incident context, acknowledgement, and two follow-up questions. It has play/pause, restart, chapter navigation, reduced-motion styling, and a Try it yourself exit. Product controls inside the animation are not interactive. No AI requests or caregiver notifications are generated by this walkthrough.
- Homepage exploration now enters the guided demo. Removed the browser-AI availability strip and direct Try a video entry. Added plum, amber, and sage surfaces.
- Sandbox starts with unmarked areas, removes the header Draw zones button and stick-only toggle, and shows progressing clip timestamps. The simulated rule-testing start time is secondary. Alerts keep their incident timestamp; replay does not seek the running source.
- Added a dedicated incident popup, independent from transient tracking messages, with a caregiver-view action. Sandbox review shows a local replay window and latest source frame, distinguishes paused/ended sources, and returns to next steps after saving an acknowledgement. Suggested follow-up questions use actual local detector observations, including explicit absence of recovery evidence; arbitrary questions still use the configured AI service. No sample-day rollups are mixed into uploaded sessions.
- Real Hub and caregiver portal show actionable incident notifications. Portal incident detail adds next steps, a Timeline & Ask link, and latest hub status. Remote incident video and live streaming are explicitly unavailable; the sandbox replay uses the already-loaded local file.
- Browser QA found a weak fast-drop event that remained silent when AI was unavailable. Sustained weak fast drops now create an unconfirmed check-in, matching the posture-collapse path. Strong falls retain the immediate alert path. Missing tracking alone still does not create a fall alert. Regression coverage includes both weak-fall reasons and tracking-loss non-alert behavior.

Validation: animated sequence ran through all six stages in the browser. Manually drew and saved a bed polygon, resumed playback, inspected a real fall event, opened the new caregiver preview, replayed the incident beside the final frame, saved an acknowledgement, and asked both suggested follow-up questions. Verified clip 00:11 timestamp and honest no-recovery answer; cloud counters stayed zero during local sandbox tests. Phone-sized and desktop walkthrough layouts were inspected with no horizontal overflow at the narrow breakpoint. TypeScript and production build passed (existing Firebase chunk-size warning). Full suite passed 248/250; the two failures referenced the removed Run demo label and passed after updating those route assertions. Final affected run passed 15 tests including the additional incident-replay test; 251 distinct web tests passed across the full and targeted runs. No deployment, remote caregiver push test, or private-footage upload was performed. Review remains local pending the user’s feedback.

## Actual-app guided walkthrough — 2026-11-29 local review

This supersedes the illustrated 68-second walkthrough described above. /demo now mounts the actual TryPage with a guided action controller; /try and takeover use the same component. The guide saves an actual scene area, waits for the running MediaPipe/pipeline to create a memory-repository alert, opens IncidentPreview, acknowledges through the repository, and asks the local observation shortcuts. No seeded detections or fabricated alert records are used.

Browser checks: completed the zone → detection → notification → incident replay/latest frame → acknowledgement → two follow-up answers sequence at the normal narrow viewport and at 1440×900. Observed real alerts around clip 00:11–00:12. Pause/resume remained available with incident and acknowledgement dialogs open. Try it yourself preserved the bed, acknowledged alert, and answers. Guided demo from takeover restarts the same app. Camera data stayed local.

The first real run exposed missing fall evidence when a standing person overlapped a bed polygon. FallDetector now retains an upright baseline in bed/sofa regions so a subsequent collapse OUTSIDE the furniture is still evaluated. Resting inside the polygon remains excluded. Added a regression for this boundary.

Automated checks: driver action order, readiness, pause/resume, missing-alert failure, detector zone boundary, incident preview, notification and observation-answer tests. TypeScript and production build passed; the build retains the existing large Firebase chunk warning. No publication or remote deployment.
Final verification: all 251 web unit tests passed across 42 files. Final TypeScript and production build passed after the restart and read-only walkthrough refinements.
