# Lookout: Shared Contract (Web Hub ↔ Mobile Apps ↔ Firebase)

> **Version:** 1.0 (Nov 29, 2026)
> **Owners:** web builder + mobile builder. **Both must agree before any change.**
> **Source of truth for types:** [`types.ts`](types.ts). This file explains the rules around them.
> **Full product spec:** [`../docs/superpowers/specs/2026-11-29-family-safety-monitor-design.md`](../docs/superpowers/specs/2026-11-29-family-safety-monitor-design.md)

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
2. The mobile app scans the QR or the user types the code, then calls Function `claimPairingCode({ code, role: "caregiver" })`.
3. The Function checks expiry/unused, adds `homes/{homeId}/members/{uid}` with role `caregiver`, appends `homeId` to `users/{uid}.homes`, marks the code used, and returns `{ homeId, homeName }`.
4. Errors: `not-found` (wrong code), `deadline-exceeded` (expired), `already-exists` (used), `permission-denied`.

**Dev fallback until the Functions exist:** a hidden "Join by home ID" screen; the web builder adds you as a member manually.

---

## 5. Push notifications
**Token registration:** on sign-in and on every token refresh, add the token to `homes/{homeId}/members/{uid}.fcmTokens` (array, use `arrayUnion`; dedupe). On sign-out, remove it (`arrayRemove`).

**Payload** (FCM **data** message, plus a notification block for display):
```json
{
  "notification": { "title": "Possible fall in the kitchen", "body": "14:02 · On the floor beside the table, not moving" },
  "data": {
    "kind": "alert",
    "homeId": "abc123",
    "alertId": "def456",
    "type": "fall",
    "severity": "urgent",
    "status": "open",
    "escalationLevel": "0",
    "hasImage": "true"
  }
}
```
- All `data` values are **strings** (FCM rule). Payload < 4 KB, so the **image is never in the payload**.
- If `hasImage == "true"`, download from Storage path `homes/{homeId}/alerts/{alertId}.jpg` (see §8).
- Updates to the same alert (re-notify, acknowledged, resolved) are sent with the same `alertId`. Use it as the notification tag/thread ID so they **replace** rather than stack.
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
**Notes:** `homes/{homeId}/notes` ordered by `detectedAt`. A note covers `detectedAt` → `untilAt` (notes get extended while the same activity continues, so **listen**, don't fetch once).

**Rollups:** one per hour, ID `yyyymmddHH` in home time; `text` ≤ 200 chars.

**Ask: the phone's routing (required order):**
1. **On-device on the phone** via Firebase AI Logic (Android: Gemini Nano 4; iOS: Apple Foundation Models). Build the context (§7.1), call with the shared prompt and schema (§7.2). Label the answer `source: "on_device"`.
2. If on-device is unavailable or the context is too long: write a command (below) and wait up to **8 s** for `answers/{commandId}` from the Hub (`source` as given by the Hub).
3. If no Hub answer in 8 s: call **cloud** via Firebase AI Logic with the same prompt/context, `source: "in_cloud"`.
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
- **Android (Kotlin):** a `@Generable` data class `AskOutput(answer: String, noteTimes: List<String>, confidence: Confidence)` with KSP. Required for on-device/hybrid structured output (manual schemas aren't supported there).
- **iOS (Swift):** structured output on-device is supported per Firebase docs but documentation is thin: **verify first**. Fallback: ask for a plain-text answer (≤ 60 words), set `noteTimes` by extracting `\b\d{2}:\d{2}\b`, and `confidence = "found"` unless the text says it didn't see it.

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
`ai.cloudFastModel` (string), `ai.askHubTimeoutSec` (8), `ai.onDeviceMaxTokensAndroid` (3000), `ai.onDeviceMaxTokensIos` (3500), `app.minVersion` (string; show "Please update" below it).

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
