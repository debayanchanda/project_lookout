# Lookout: Shared Contract (Web Hub ↔ Mobile Apps ↔ Firebase)

> **Version:** 1.1 (Nov 29, 2026)
> **Owners:** web builder + mobile builder. **Both must agree before any change.**
> **Source of truth for types:** [`types.ts`](types.ts). This file explains the rules around them.
> **Full product spec:** [`../docs/superpowers/specs/2026-11-29-family-safety-monitor-design.md`](../docs/superpowers/specs/2026-11-29-family-safety-monitor-design.md)
> **v1.1 changelog (additive / clarifications):** physical Remote Config keys (`_` instead of `.`), server-derived role in `claimPairingCode`, platform-specific FCM delivery (data-only on Android, APNs on iOS), skip offline Hub in mobile Ask, conservative iOS fallback confidence, `RuleDoc` type added, single-codebase Flutter + native AI bridge architecture.

## 0. How to change this contract
1. Propose the change in chat with the other builder (what field, why).
2. Bump the version here (`1.0 → 1.1`), update `types.ts` and this file in the same commit.
3. **Additive changes only** after both sides start coding (add optional fields; never rename or remove). Breaking changes need both builders online.

---

## 1. The big picture
- The **web Hub** (Chrome at the parent's home) watches the camera and **writes** alerts, notes, rollups, answers and hub status.
- The **mobile app** (caregiver's phone) **reads** those, **writes** acknowledgements and commands (ask, privacy), and registers for push.
- **Cloud Functions** send push / Telegram / email and run the escalation chain.
- **Only text** is in Firestore. The only image is the optional alert frame in Storage.

Firebase project: shared (one project for web + Android + iOS). Every app registers with **App Check** (web: reCAPTCHA Enterprise, Android: Play Integrity, iOS: App Attest; debug providers in development).

---

## 2. Firestore layout
```
users/{uid}
homes/{homeId}
homes/{homeId}/members/{uid}
homes/{homeId}/contacts/{contactId}
homes/{homeId}/rules/{ruleId}
homes/{homeId}/alerts/{alertId}
homes/{homeId}/notes/{noteId}
homes/{homeId}/rollups/{yyyymmddHH}
homes/{homeId}/commands/{commandId}
homes/{homeId}/answers/{commandId}        ← same ID as the command it answers
homes/{homeId}/hubStatus/current
pairingCodes/{code}
```
Mobile **reads**: `homes/{homeId}`, `members`, `alerts`, `notes`, `rollups`, `answers`, `hubStatus/current`, `rules` (read-only list in v1).
Mobile **writes**: `members/{ownUid}.fcmTokens`, alert acknowledgement fields, `commands`. Nothing else.

---

## 3. Conventions
| Thing | Convention |
|---|---|
| IDs | Firestore auto-IDs, except `answers/{commandId}`, `rollups/{yyyymmddHH}`, `hubStatus/current`, `pairingCodes/{6 digits}` |
| Time: when it happened | `detectedAt`: number, epoch **milliseconds**, client clock |
| Time: when the server got it | `serverAt`: Firestore `Timestamp` (serverTimestamp) |
| Time: display | Always in the **home's** time zone: `homes.timezone` (IANA, e.g. `Asia/Kolkata`). Show "14:02 home time" when the phone's zone differs |
| Ordering | Order lists by `serverAt` desc |
| Enums | Lowercase snake_case strings exactly as in `types.ts` |
| Unknown fields | Ignore them (forward compatibility) |
| Missing optional fields | Treat as absent; never crash |

---

## 4. Auth, roles and pairing
**Roles** (`members/{uid}.role`): `owner` (created the home), `caregiver` (joined with a code), `hub` (the home computer).

**Mobile sign-in:** Firebase Auth with **Google**. After sign-in, read `users/{uid}.homes`. If empty, show "Join a home".

**Joining a home (pairing):**
1. The owner opens **Settings → Devices → Add device** in the web portal. It calls Function `createPairingCode` → returns a 6-digit `code` and a QR (`fsm://pair?code=123456`). Valid **15 minutes**, single use.
2. The mobile app scans the QR or the user types the code, then calls Function `claimPairingCode({ code, deviceName? })`. The **stored pairing code** determines the granted role (`caregiver` or `hub`); clients never supply or escalate their own role.
3. The Function checks expiry synchronously (even before TTL cleanup) and unused state, adds `homes/{homeId}/members/{uid}` with the code's role, appends `homeId` to `users/{uid}.homes`, marks the code used, and returns `{ homeId, homeName, role }`.
4. Errors: `not-found` (wrong code), `deadline-exceeded` (expired), `already-exists` (used), `resource-exhausted` (rate limit), `permission-denied`.

**Dev fallback until the Functions exist:** a dev-only home switcher after an admin provisions a dev home and adds your `uid` to `homes/{homeId}/members/{uid}` and `users/{uid}.homes` (current deployed rules block client self-enrollment).

---

## 5. Push notifications
**Token registration:** on sign-in and on every token refresh, add the token to `homes/{homeId}/members/{uid}.fcmTokens` (array, use `arrayUnion`; dedupe). On sign-out, remove it (`arrayRemove`).

**Payload** (platform-specific FCM blocks so background handling works on both OSes):
```json
{
  "data": {
    "kind": "alert",
    "homeId": "abc123",
    "alertId": "def456",
    "title": "Possible fall in the kitchen",
    "body": "14:02 · On the floor beside the table, not moving",
    "type": "fall",
    "severity": "urgent",
    "status": "open",
    "escalationLevel": "0",
    "hasImage": "true"
  },
  "android": {
    "priority": "high"
  },
  "apns": {
    "headers": { "apns-priority": "10" },
    "payload": {
      "aps": {
        "alert": {
          "title": "Possible fall in the kitchen",
          "body": "14:02 · On the floor beside the table, not moving"
        },
        "thread-id": "def456",
        "interruption-level": "time-sensitive",
        "sound": "default"
      }
    }
  }
}
```
- **Why no top-level `notification` block:** On Android, a top-level `notification` block causes the OS tray to swallow background messages without calling `onMessageReceived()`, which breaks BigPicture image fetch and silent `alert_update` replacement. Sending **data-only** to Android lets the app choose the notification channel, fetch the optional alert JPEG, and replace/cancel using `alertId.hashCode()`.
- **iOS silent updates (`kind: "alert_update"`):** Omit `aps.alert` and `aps.sound`, and set `"content-available": 1` with `apns-push-type: background`, `apns-priority: 5`.
- All `data` values are **strings** (FCM rule). Payload < 4 KB, so the **image is never in the payload**.
- If `hasImage == "true"`, download from Storage path `homes/{homeId}/alerts/{alertId}.jpg` (see §8). On iOS hackathon builds, show the image inside Alert Detail rather than building a Notification Service Extension.
- Updates to the same alert (re-notify, acknowledged, resolved) are sent with the same `alertId`. Use it as the notification ID / thread ID so they **replace** rather than stack.
- **`kind` values:** `alert` (new or re-notify), `alert_update` (acknowledged/resolved: replace the notification silently), `hub_status` (Hub offline/online).

**Severity → presentation:**
| severity | Android channel | iOS interruption level | Sound |
|---|---|---|---|
| `urgent` | `urgent_alerts` (IMPORTANCE_HIGH) | `timeSensitive` | yes |
| `check_in` | `check_ins` (IMPORTANCE_DEFAULT) | `active` | yes |
| `info` | `info` (IMPORTANCE_LOW) | `passive` | no |

---

## 6. Alerts
**Read:** listen to `homes/{homeId}/alerts` ordered by `serverAt` desc, limit 50. Open alerts first in the UI.

**Lifecycle:** `open → acknowledged → resolved`, or `open → auto_resolved` (the person got up before anyone acknowledged), or `open → unanswered` (60 min, nobody acknowledged).

**Acknowledge (mobile writes):** in a **transaction**:
- If `ackBy` is empty: set `ackBy = uid`, `ackByName`, `ackAt = serverTimestamp()`, `status = "acknowledged"`, and optionally `ackOutcome` (`real | false_alarm | other`) and `ackNote` (≤ 280 chars).
- If `ackBy` is already set: append `{uid, name, at}` to `alsoSeenBy` instead, and show "Already handled by {ackByName} at {time}".
- Outcome can be set or changed later by the same user (`ackOutcome`, `ackNote` only).

**Display fields:** `title`, `contextLine`, `zone`, `detectedAt`, `severity`, `decision` (how it was decided, see `types.ts`), `route.steps` (the behind-the-scenes trace).

---

## 7. Notes, rollups and Ask
**Notes:** `homes/{homeId}/notes` ordered by `detectedAt`. A note may carry optional `details` (`NoteDetails` in `contract/types.ts`): what triggered it, stance, activity with confidence and evidence, objects in hand, movement level, people in view, seconds per posture, and the update count. Readers must tolerate the field being absent and ignore unknown keys. A note may also carry `personId` and `personName`: the enrolled person recognized by face on the hub (opt-in, caregiver-approved names only). Absent means "someone"; display "Mom · eating or drinking" when present. A note covers `detectedAt` → `untilAt` (notes get extended while the same activity continues, so **listen**, don't fetch once).

**Rollups:** one per hour, ID `yyyymmddHH` in home time; `text` ≤ 200 chars.

**Ask: the phone's routing (required order):**
1. **On-device on the phone** via the native Firebase AI Logic hybrid bridge (Android: `firebase-ai` + `firebase-ai-ondevice` Gemini Nano 4; iOS: `FirebaseAILogic` + Apple `FoundationModels` `SystemLanguageModel.default`). Build the context (§7.1), call with the shared prompt and schema (§7.2). Label the answer `source: "on_device"`.
2. If on-device is unavailable or the context is too long **and** the Hub is online (`hubStatus/current.lastBeatAt` within 2 min): write a command (below) and wait up to **`ai_askHubTimeoutSec` (default 8 s)** for `answers/{commandId}` from the Hub (`source` as given by the Hub). If the Hub is already offline, skip step 2 immediately to avoid wasting 8 s.
3. If no Hub answer in 8 s (or Hub is offline): call **cloud** via Firebase AI Logic with the same prompt/context (`source: "in_cloud"`). Note: text-only Ask to cloud is permitted even when `settings.strictLocal == true` (which blocks cloud *frames*), and must be transparently labelled `"Answered in the cloud"`.
4. Show the source on the answer ("Answered on this phone" / "Answered by the home computer" / "Answered in the cloud").

**Ask command (mobile writes):**
```
homes/{homeId}/commands/{commandId} = {
  kind: "ask", from: uid, detectedAt, serverAt,
  payload: { question: "When did she last eat?", rangeStart?: ms, rangeEnd?: ms },
  status: "pending"
}
```
The Hub writes `homes/{homeId}/answers/{commandId}` and sets the command `status: "done"`. **First answer wins**: if the phone already answered itself (cloud), ignore a late Hub answer.

### 7.1 Context format (both platforms must build it the same way)
```
Home time zone: Asia/Kolkata. Today is Sun 29 Nov.
Notes (time range | zone | activity | concern):
12:35–12:58 | kitchen | eating at the table | none
13:05–14:10 | sofa | sitting, watching TV | none
...
Hourly summaries for earlier periods:
08:00 | Up and about, made breakfast.
```
- When a note has `details`, append its observed detail to the activity column in brackets, e.g. `eating or drinking (cup in hand; sitting 40 min, standing 3 min; very still)`. Build the bracket in this order, joined by `; ` and skipping empty parts:
  1. the first two `evidence` items, joined by `; `;
  2. if two or more postures in `postureSec` lasted at least 60 s, the longest three as `<posture> <minutes> min`, joined by `, `;
  3. `very still` when `motion` is `still`;
  4. `<n> people in view` when `peopleInView` ≥ 2.

  Web: `noteDetailText` in `src/timeline/notes.ts`. Mobile: `NoteDetails.toContextText` in `mobile/lib/models/timeline.dart`.
- When a note has `personName`, prefix the activity column with it: `Mom: eating or drinking (cup in hand)`.
- Use notes for the asked range; use rollups for anything older than 3 h if needed.
- **Token budget:** keep the whole prompt under **3,000 tokens on Android** and **3,500 on iOS** (estimate chars/4). Over budget → rollups only → still over → skip to step 2/3.

### 7.2 Shared Ask prompt and output schema
System instruction:
> You answer a family member's question about an older person's day using ONLY the notes provided. Notes come from a home camera assistant. If the notes don't contain the answer, say you didn't see it. Never guess medical facts, identities or feelings. Be brief and kind. Answer in English.

Output (JSON):
```json
{ "answer": "string, ≤ 60 words", "noteTimes": ["12:35", "13:05"], "confidence": "found | partial | not_found" }
```

**Per-platform implementation of the schema:**
- **Web:** Firebase `Schema.object(...)` in `generationConfig.responseSchema`.
- **Android (Kotlin — native bridge inside Flutter app):** `com.google.firebase:firebase-ai` + `firebase-ai-ondevice` (`OnDeviceConfig(mode = InferenceMode.PREFER_ON_DEVICE)` / `ONLY_ON_DEVICE`). Structured output via `@Generable` data class + KSP or strict JSON prompt validated in code.
- **iOS (Swift — native bridge inside Flutter app):** `FirebaseAILogic` (`ai.geminiLanguageModel(name: cloudModel)`) + Apple `FoundationModels` (`SystemLanguageModel.default`) via a shared `LanguageModelSession` interface. Structured output uses `@Generable` `AskOutput` (verified in smoke test). If falling back to plain text: extract `\b\d{2}:\d{2}\b` for `noteTimes`; mark `confidence = "found"` **only** when grounded citations (`noteTimes`) exist and the answer is not a refusal, otherwise `"not_found"` (never guess certainty).

---

## 8. Storage (alert images)
- Path: `homes/{homeId}/alerts/{alertId}.jpg`, JPEG, ≤ 100 KB, 512 px long side.
- Exists **only if** `homes/{homeId}.settings.alertImagesEnabled == true` **and** the Hub wasn't in privacy mode. `alerts.hasImage` tells you.
- Deleted automatically after **24 h**. A 404 is normal: show the text-only card.
- Readable by home members only.

---

## 9. Privacy mode
**Command (mobile writes):**
```
commands/{id} = { kind: "privacy", from: uid, detectedAt, serverAt, payload: { minutes: 15 | 30 | 60 | 0 }, status: "pending" }
```
`minutes: 0` = end now. The Hub applies it and sets `homes/{homeId}.privacyUntil` (Timestamp or null). The app shows the state from `privacyUntil` only, never from its own command. If `hubStatus` is offline, show "Pending: home computer is offline".

---

## 10. Hub status
`homes/{homeId}/hubStatus/current`: `lastBeatAt` (Timestamp), `state` (`monitoring | limited | offline | privacy`), `camera` (`ok | offline | paused`), `ai` (`{ text: ready|downloading|unavailable, image: same }`), `fps`, `version`.
Treat the Hub as **offline** if `lastBeatAt` is older than **2 minutes**, regardless of `state`.

---

## 11. Remote Config keys the app may read
Use the **physical underscored Firebase parameter names** (dots are not valid in Firebase Remote Config):
- `ai_cloudFastModel` (string, default `"gemini-3.8-flash"`)
- `ai_askHubTimeoutSec` (number, default `8`)
- `ai_onDeviceMaxTokensAndroid` (number, default `3000`)
- `ai_onDeviceMaxTokensIos` (number, default `3500`)
- `app_minVersion` (string, default `"0.1.0"`; show "Please update" below it)

---

## 12. Test data
The web builder provides a **seed script** (`npm run seed -- --home dev`) that creates a dev home with zones, rules, ~40 notes, rollups, 3 alerts (open, acknowledged, auto-resolved) and adds a given uid as caregiver. Use it to build the app before the Hub is ready.

---

## 13. What each side delivers, and when
| Item | Owner | Needed by |
|---|---|---|
| Firebase project, Blaze, App Check registrations (3 platforms) | Web | First hour |
| This contract + `types.ts` committed | Both | First hour |
| Seed script for the dev home | Web | Sun night |
| Hub writes alerts/notes/rollups/hubStatus per contract | Web | Mon morning |
| `createPairingCode` / `claimPairingCode` Functions | Web | Mon midday |
| `onAlertWrite` Function sending FCM | Web (or mobile, agree) | Mon midday |
| Hub answers Ask commands | Web | Mon afternoon |
| App: sign-in, join, alert list, acknowledge, push, Ask (on-device first), privacy | Mobile | Mon evening |
