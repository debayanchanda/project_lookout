# Hybrid-AI Privacy-First Family Safety Monitor — `#BuildHybridAI 2026` Spec

> **Historical v1 — reference only.** The current product scope is the [detailed v2 spec](docs/superpowers/specs/2026-11-29-family-safety-monitor-design.md), including its §29 review. Use the [shared contract](contract/CONTRACT.md) and [types](contract/types.ts) for web/mobile data. V1's web-only and no-Firebase assumptions are superseded.

> **Status:** Hackathon Sprint Spec (Adapted from `camera-laptop-pilot-spec.md`)  
> **Target Event:** `#BuildHybridAI 2026` (Google Firebase on Devpost)  
> **Hard Deadline:** Nov 30, 2026, 2:00 PM PST (**Dec 1, 2026, 3:30 AM IST**)  
> **Target Freeze / Submit:** **Mon, Nov 30, 2026, 10:00 PM IST** (~60 hours from Sat 9:15 AM IST)  
> **Target Tracks:** Best Web/Chrome App (\$3,000) + Overall / Grand Prize (\$10,000 / \$7,000 / \$4,000)

---

## 1. Product Vision & Positioning

A **privacy-first, hybrid-AI family safety and home-awareness web app** that turns any camera feed (webcam, local RTSP camera bridged via `go2rtc`, or replay clips) into an intelligent monitor with:
1. **Zero-cloud continuous pose tracking** (possible fall + intentional help-gesture detection + stick-figure privacy mode).
2. **Plain-English natural-language alert rules** compiled **on-device** into validated structured rules — no YAML, no monthly subscription.
3. **Hybrid AI semantic verification** that runs locally via **Gemini Nano in Chrome** (0 bytes of video uploaded) and seamlessly falls back to **Cloud Gemini** via **Firebase AI Logic** when a user's browser lacks on-device AI or when complex visual verification is requested.

> **Disclaimer (Required in UI & Devpost):** Positioned strictly as a **privacy-first family safety & smart-home awareness assistant**, not a certified medical alert device. Alerts do not summon emergency services.

---

## 2. Architecture & Hybrid AI Split

```mermaid
flowchart LR
    V["Webcam / Demo Replay Clips / Optional go2rtc WebRTC"] --> T1
    subgraph LocalCV["Tier 1: 100% Local Continuous Vision (30 FPS, Browser GPU)"]
        T1["MediaPipe Pose Landmarker (33 keypoints)"] --> SM["Zone Entry, Fall (3s hold) & Help-Gesture State Machines"]
        T1 --> SK["Stick-Figure Privacy Renderer"]
    end

    U["Caregiver Dashboard (React + Vite)"] --> RC
    subgraph HybridAI["Firebase AI Logic Hybrid Inference SDK (firebase/ai + App Check)"]
        RC["1. NL Rule Compiler\nText -> Structured JSON\n(PREFER_ON_DEVICE / ONLY_ON_DEVICE)"]
        SV["2. Semantic Verifier\nSingle JPEG Keyframe -> Verdict JSON\n(On-Device Nano <-> Cloud Gemini Fallback)"]
        SS["3. Caregiver Shift Brief\nEvent Log -> Plain-English Summary\n(On-Device Offline)"]
    end

    RC --> Z["Zod Validator + Draft/Preview/Activate"] --> DB["IndexedDB (Rules, Events, Telemetry)"]
    SM --> M["Deterministic Rule Matcher (Time, Zone, Cooldown)"]
    DB --> M
    M -- "Purely biomechanical/zone rule" --> DB
    M -- "Semantic rule or borderline fall\n(Bounded Queue, 15s Cooldown)" --> SV
    SV --> DB
    DB --> N["Browser Notification + Optional Text-Only ntfy.sh"]
    DB --> SS
```

### Why Hybrid AI Is Essential Here (Judging Narrative)
- **Tier 1 (MediaPipe Pose):** Runs continuously at 30 FPS locally. Never sends raw video to any LLM/cloud (solves the 24/7 token cost, 2-minute Live API cap, and indoor privacy problems).
- **On-Device AI (`PREFER_ON_DEVICE` / `ONLY_ON_DEVICE`):** Compiles caregiver English rules offline, summarizes shift logs offline, and verifies single-keyframe visual checks locally on Chrome Desktop (v139+ with Gemini Nano) with **0 bytes of video uploaded**.
- **Cloud Fallback (Automatic via Firebase AI Logic):** If a judge or family member opens the app on a browser/device without Gemini Nano (or opts in for cloud verification on complex visual scenes), the exact same SDK call seamlessly routes to **Cloud Gemini** protected by **Firebase App Check**.

---

## 3. Functional Requirements (Hackathon MVP)

| ID | Requirement | MVP Acceptance Criteria |
|---|---|---|
| **R0** | **Video Input & Replay Harness** | Supports (a) Live Webcam (`getUserMedia`), (b) 4 built-in Demo Replay Clips with a **Simulated Clock** (so judges can replay the exact same doorway clip at `12:00` and `00:00`), and (c) optional local WebRTC URL input. |
| **R1** | **Tier 1 Pose, Zones & Health** | Runs `@mediapipe/tasks-vision` Pose Landmarker at 15–30 FPS. Caregiver can draw & name polygon zones (e.g., `doorway`, `living_room`) on canvas. Displays live FPS, frame age, and `Monitoring` / `Coverage Limited` / `Offline` badge. |
| **R2** | **Stick-Figure Privacy Mode** | 1-click toggle replaces raw video feed with a dark canvas showing only the 33-point skeleton + drawn zone polygons. Proves raw video never needs to be stored or viewed. |
| **R3** | **Built-in Fall & Help-Gesture Alerts** | Fresh install ships with two pre-armed default rules: **Possible Fall** (rapid vertical hip descent + torso tilt > 55° + low posture sustained ≥ 3.0s using monotonic timestamps) and **Help Gesture** (selectable: *Overhead Wave* or *Both Wrists Held Above Shoulders ≥ 3.0s*). Deduplicates episodes and rearms after recovery. |
| **R4** | **Hybrid NL Rule Compiler (R7)** | Caregiver clicks **Add Alert**, types plain English, and `firebase/ai` compiles it into structured JSON validated by Zod. Displays a **Preview Card** (Event, Zone, Time Window, Semantic Check, Inference Source). Ambiguous requests (*"at night"*) or unsupported requests (*"identify Mum"*) remain in **Draft** with explicit clarification prompts. Supports **Test**, **Activate**, and **Pause/Resume**. |
| **R5** | **Hybrid Tier 2 Semantic Verifier** | When a rule includes a `semantic_question` (e.g., *"Is the person holding a cardboard box?"*) or fall disambiguation (*"fallen in distress vs. sitting comfortably"*), captures 1 resized JPEG (512px) on Tier 1 trigger (15s cooldown, bounded queue size 1) and queries `firebase/ai`. Returns `{ match, confidence, reason }`. |
| **R6** | **Privacy Lock & Hybrid Telemetry Bar** | Global toggle between **Hybrid (`PREFER_ON_DEVICE`)** and **Strict Zero-Cloud (`ONLY_ON_DEVICE`)**. Every AI action logs and displays a live badge: `On-Device (Gemini Nano)` vs `Cloud Fallback (Gemini)` + latency (ms) + running counter **`Video Bytes Sent to Cloud: 0 B`**. |
| **R7** | **Local Persistence & Actionable Alerts** | Rules, events, rule versions, and acknowledgements persist in **IndexedDB** across page reloads. Distinguishes *Observed Events* vs. *Alerts Suppressed by Schedule*. Supports **Acknowledge** + outcome note, Browser Notifications, and optional text-only `ntfy.sh` push. |
| **R8** | **Offline Caregiver Shift Summary** | 1-click button generates a concise plain-English summary of recent local events using `firebase/ai` (`PREFER_ON_DEVICE`), working even with Wi-Fi turned off. |
| **R9** | **1-Click Judge Demo Scenarios** | Top banner with 4 preset scenarios so judges can test every capability in under 60 seconds without acting out a fall or drawing polygons manually. |

---

## 4. Core Data Schemas (Structured Output & Storage)

### 4.1 Compiled Rule Output Schema (Firebase AI Logic `responseSchema` + Zod)
```json
{
  "clauses": [
    {
      "event_type": "person_detected | zone_entry | possible_fall | help_gesture",
      "zone_name": "doorway | null",
      "schedule": {
        "all_day": false,
        "start_hhmm": "22:00",
        "end_hhmm": "06:00"
      },
      "semantic_question": "Is the person holding a cardboard box or package? | null"
    }
  ],
  "ambiguities": [
    "Please specify which hours count as 'night' (e.g., 22:00 to 06:00)."
  ],
  "unsupported_clauses": [
    "Camera cannot identify specific individuals ('Mum'). Offer 'anyone falls' instead?"
  ],
  "human_summary": "Alert when someone enters 'doorway' between 22:00 and 06:00 holding a box."
}
```

### 4.2 Semantic Verifier Verdict Schema
```json
{
  "match": true,
  "confidence": 0.88,
  "reason": "Person is carrying a brown cardboard box near the doorway."
}
```

### 4.3 IndexedDB Event Record
- `eventId` (UUID), `onsetTimestamp`, `simulatedClockTime`, `eventType`, `zoneName`, `matchedRuleIds[]`, `suppressedBySchedule` (boolean), `semanticVerdict` (`{ match, confidence, reason, inferenceSource: 'on_device' | 'in_cloud', latencyMs }`), `acknowledgedAt`, `outcomeNote`.

---

## 5. Judge-Friendly 1-Click Demo Scenarios

Record 4 short (10–15s, 480p/720p, <3 MB each) `.mp4`/`.webm` clips in `public/demos/` and wire 4 buttons in the UI:

1. **Noon vs. Midnight Doorway (Spec First Demo):** Loads `doorway` zone + rule *"Alert me when someone enters the doorway between 10 pm and 6 am."* Replays clip at `12:00` (observed, suppressed by schedule) and `00:00` (alert fires).
2. **Fall vs. Bending Over:** Replays a safe staged low-posture hold (triggers Possible Fall after 3s) vs. bending to pick something up (no false alarm).
3. **Doorway + Holding a Box (Hybrid Multimodal):** Tier 1 triggers on zone entry → Tier 2 queries `firebase/ai` with 1 JPEG keyframe → shows `On-Device` or `Cloud Fallback` badge + JSON verdict.
4. **Offline Privacy Test:** Prompt instructs judge to toggle DevTools **Offline** (or turn off Wi-Fi) → type a new English rule + click *Shift Summary* → both succeed 100% on-device with `0 B` sent to cloud.

---

## 6. 60-Hour Execution Plan & Task List

### Phase 0 — Environment & Smoke Test *(Sat, Nov 28 · 9:30 AM – 11:30 AM IST)*
- [ ] **P0.1** Verify Chrome Desktop (v139+) on Mac has Gemini Nano downloaded (`chrome://components` + `#prompt-api-for-gemini-nano` & `#prompt-api-for-gemini-nano-multimodal-input` flags).
- [ ] **P0.2** Create standalone public GitHub repo + add `LICENSE` (**Apache-2.0** recommended by organizers, or **AGPL-3.0**).
- [ ] **P0.3** Scaffold Vite + React + TypeScript + Tailwind app (`npm create vite@latest`).
- [ ] **P0.4** Create Firebase project, run `npx firebase-tools@latest init ailogic` + `init hosting`, enable **Firebase App Check** (reCAPTCHA Enterprise + debug token for localhost).
- [ ] **P0.5** Run a 10-line smoke test of `firebase/ai` (`PREFER_ON_DEVICE`) for (a) structured JSON text and (b) JPEG + text, confirming which path runs on-device vs. cloud fallback on your Mac.

### Phase 1 — Tier 1 Local Vision Engine *(Sat, Nov 28 · 12:00 PM – 9:00 PM IST)*
- [ ] **P1.1** Record & compress the 4 short demo clips (`doorway.mp4`, `fall_and_bend.mp4`, `help_wave.mp4`, `box_delivery.mp4`).
- [ ] **P1.2** Build video source controller (Webcam + Demo Replay + Simulated Clock).
- [ ] **P1.3** Integrate `@mediapipe/tasks-vision` Pose Landmarker + FPS/health monitor + Stick-Figure Privacy Mode canvas.
- [ ] **P1.4** Build interactive polygon zone drawer + point-in-polygon entry detector (2-frame debounce).
- [ ] **P1.5** Implement timestamp-based **Fall State Machine** (descent/tilt → 3s low posture → dedupe/rearm) and **Help Gesture Detector** (wave + dual-wrist hold profiles).

### Phase 2 — Firebase AI Logic Hybrid Brain & Dashboard *(Sun, Nov 29 · 9:30 AM – 9:00 PM IST)*
- [ ] **P2.1** Build `src/ai/hybridClient.ts` wrapping `firebase/ai` with `PREFER_ON_DEVICE` / `ONLY_ON_DEVICE`, latency measurement, `inferenceSource` detection (`on_device` vs `in_cloud`), and cloud-bytes counter.
- [ ] **P2.2** Build **NL Rule Compiler (R7)** with strict `responseSchema` + Zod validation + ambiguity/unsupported-clause UI + Draft/Preview/Test/Activate/Pause flow + 2 pre-armed default rules.
- [ ] **P2.3** Build **Tier 2 Semantic Verifier** worker (15s cooldown, single-slot queue, 512px JPEG capture, structured verdict JSON).
- [ ] **P2.4** Wire **IndexedDB** persistence (`idb` library) for rules, events, acknowledgements, and telemetry.
- [ ] **P2.5** Build **Caregiver Dashboard UI**: Live Hybrid Telemetry Bar, Privacy Lock toggle, Event Timeline (Observed vs. Suppressed), Acknowledge button, Browser Notification + optional `ntfy.sh` text-only push, and **1-Click Shift Summary**.

### Phase 3 — Polish, Deploy, Video & Submit *(Mon, Nov 30 · 9:30 AM – 10:00 PM IST)*
- [ ] **P3.1** Wire the 4 **1-Click Judge Demo Scenarios** + medical disclaimer + clear Chrome Nano setup tooltip for judges.
- [ ] **P3.2** Deploy to **Firebase Hosting** (`firebase deploy`). Verify end-to-end in:
  - Chrome with Gemini Nano enabled (**On-Device** path + **Offline** test).
  - Incognito / Safari / non-Nano browser (**Cloud Fallback** path).
- [ ] **P3.3** Polish `README.md` (architecture diagram, screenshots, local setup, Chrome Nano flags, live demo link, license badge).
- [ ] **P3.4** Record & edit **≤3-minute public YouTube video**:
  - `0:00–0:25` Problem & privacy gap
  - `0:25–1:05` Tier 1 local pose, stick-figure mode, fall & wave detection, zone drawing
  - `1:05–1:50` NL Rule Compiler on-device (ambiguity check + noon vs. midnight replay)
  - `1:50–2:35` Hybrid AI proof: Offline Wi-Fi-off test (0 B uploaded) + Semantic Verifier + Cloud Fallback in non-Nano browser
  - `2:35–3:00` Firebase architecture recap & impact
- [ ] **P3.5** Submit on **Devpost** by **Mon Nov 30, 10:00 PM IST** (Repo URL, Live Hosting URL, YouTube URL, full write-up).

---

## 7. Explicit Scope Cuts & Risk Mitigations

- **Out of Scope for Hackathon:** Multi-camera RTSP server, Python/YOLO backend, 24-hour soak test, 14-day household trial, native Android/iOS apps, user authentication/multi-tenant cloud DB.
- **Risk — Chrome Multimodal Nano Not Available on Local Machine:**
  - *Mitigation:* Rule Compiler (R7) and Shift Summary run **100% on-device** (text-only Nano is widely supported on Chrome v139+), while Semantic Image Verification automatically uses **Firebase AI Logic Cloud Fallback** — and the UI transparently displays `Rule Compiler: On-Device | Visual Verifier: Cloud Fallback`! Still 100% valid and compelling Hybrid AI.
- **Risk — MediaPipe False Positives on Live Webcam:**
  - *Mitigation:* Tune thresholds specifically against your 4 recorded demo clips so the judge demo is deterministic and rock-solid.

---

## 8. Final Devpost Submission Checklist
- [ ] Public GitHub repo with visible open-source `LICENSE` in the repo **About** section.
- [ ] Working live **Firebase Hosting** URL testable without hardware.
- [ ] Public **YouTube** demo video (≤ 3 minutes, English).
- [ ] Devpost description clearly explaining **Firebase AI Logic Hybrid Inference** (`PREFER_ON_DEVICE`, `ONLY_ON_DEVICE`, App Check, on-device vs. cloud routing).
