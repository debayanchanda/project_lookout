# Core functionality review - 2026-11-29

## Home architecture

One home has one active computer hub. The computer runs camera analysis and may also open the caregiver dashboard under the owner/caregiver account. Phones and other authorized devices join that same home for notifications, history, acknowledgements, and settings. This pass supports one camera source; multiple people (up to four pose detections) can be in that source. Multiple simultaneous camera pipelines are not implemented.

People belong to `homes/{homeId}`, not to independent hubs. A dedicated paired hub credential can submit observations; owner/caregiver credentials approve names. Signing in as the owner on the hub computer permits both monitoring and caregiver actions without weakening the dedicated hub role.

## Changes

- Incident routing tries the explicit on-device port first, even when a readiness probe says unavailable. Falls use chronological local context. Disagreement, uncertainty, local failure or queue unavailability can escalate only under the home's current permissions and budget. Strict local blocks cloud model calls for text as well as images. Privacy is checked again at queued execution. CV safety alerts do not wait for AI.
- Help, stillness and absence incidents now receive local-first visual review. Prompts identify the target track; another person's posture cannot establish recovery.
- Runtime observation sessions start without seeded notes, alerts, contacts or monitoring status. Explicit developer/test fixture builders remain. Existing server data is not deleted or migrated.
- Event notes persist promptly from observed pose events. Heartbeat work is coalesced instead of accumulating a task every video frame. Notes carry track IDs, merge per person, and do not report an empty room just because one person leaves. Conflicting AI wording is replaced with observed posture wording.
- Multi-person matching maximizes valid assignments across the whole frame and uses motion to rank crossings, while retaining the last observed position when someone stops or frames arrive late. Fall-bridge matching also uses global assignment.
- Automatic area suggestions attempt Gemini Nano first. Optional cloud confirmation requires Hybrid permissions. Suggestions remain proposals until the user approves individual outlines. Collapsed/out-of-range geometry is rejected. A model error leaves manual drawing available.
- Face enrollment is opt-in. A pinned, self-hosted Human/FaceRes model generates descriptors locally. Unknown samples enter review; a caregiver can create a person or assign a sample to an existing person. Only approved samples influence future matches. Ambiguous matches remain unassigned. Matches never suppress alerts or grant authorization.

## People data and callable

`managePeople` accepts `{homeId, action, ...}`:

| Action | Inputs | Allowed roles |
| --- | --- | --- |
| configure | enabled: boolean | owner, caregiver |
| observe | sample: {model, embedding, thumbnail} | owner, hub |
| assign | sampleId, personId (null for new), name | owner, caregiver |
| dismiss | sampleId | owner, caregiver |
| remove | personId | owner, caregiver |

Collections: `recognition/config`, `pendingFaces`, and `people` below the home. Authorized home members can read; direct client writes are denied. Face sample sync is independent of cloud model permission and is disclosed at enrollment, including in Strict local AI mode. The callable validates descriptors (1024 finite numbers), model version, JPEG data URL size, membership and queue limits. Observations require enabled enrollment and no active privacy period. Limits: 20 pending faces, 20 people, eight approved samples per person, 60 operations per user/home/hour. Removing a person removes their stored approved samples. Pending samples can be discarded; disabling enrollment stops new observations but retains saved samples. Whole-home recursive deletion includes these collections.

## Validation

- Frontend: 266 tests across 44 files passed, including real empty-session behavior, local-first policy, disagreement, separate-person notes, crossing assignments, explicit face approval and zone proposal permissions.
- Backend: 43 tests across six files passed.
- Firebase emulators: 25 tests passed, including home isolation and denial of client writes to biometric collections.
- TypeScript checks pass for app and functions; production app builds.
- Browser: public staged fall clip produced an unconfirmed possible-fall alert around clip 00:11, retained a person in the last analyzed frame, opened incident replay/latest-frame preview, and answered the recovery follow-up from actual local notes. Strict local showed zero cloud requests and zero uploaded image bytes.
- Browser: Nano was unavailable. An automatic-zone request reported this truthfully and did not create zones or send an image to cloud.
- Browser: the actual local face model detected one face and a 1024-value descriptor from the Human package sample. Approving a test name moved the sample into saved people; a second inference produced a possible match. This developer check runs at `/dev/vision-review` and does not persist to Firebase.

## Release checks still required

### Area editing and activity views

Area proposals and saved sandbox/hub zones now open a shared outline editor. Users can drag individual corners or the entire outline, add/remove corners, use keyboard arrows, undo or reset geometry, rename/change purpose, and explicitly save or cancel. Drafts do not affect active zones until saved. Movement stays inside the image; crossed, collapsed and duplicate-corner outlines cannot be saved. The editor uses the uncropped snapshot, and the hub drawing canvas now respects the snapshot aspect ratio. Area proposals reset when the sandbox source changes.

“What's happening” defaults to a Timeline containing real session notes and alerts in descending detection time, with clip-relative timestamps for clips and alert detail/acknowledgment actions. System activity contains movement events, AI reviews and technical details. Shared route badges use larger chip/cloud icons with distinct teal/indigo backgrounds, including proposal attribution and activity rows.

Validation: 24 focused UI/app tests passed. Chrome checks exercised an actual Nano proposal, mouse dragging a corner, whole-outline keyboard movement, adding a corner, Undo, saving a proposal, applying it to the sandbox, reopening the saved coordinates, and cancelling. The test-only area was removed before playing the fall clip. Actual notes and an alert around 00:11 appeared in Timeline; its Details button opened the incident replay/latest-view preview. The System activity tab showed the separate local detection and inference steps. Zero cloud calls were made. New segmentation/model replacement work remains deferred as requested.

### Local area request follow-up

The reported area-suggestion timeout exposed a fixed 20-second scene setup deadline and an SDK cancellation gap: Firebase's local adapter uses `onDeviceParams.createOptions.signal`, not the per-call cloud request signal. Area setup now allows 120 seconds locally (cloud remains 20 seconds); incident deadlines are unchanged. Local model wrappers are scoped to each request signal and sessions are aborted on completion, cancellation or timeout. Cancellation settles even if a model port ignores its signal.

The area panel shows elapsed time and the current local/cloud stage, supports Cancel, and cancels on unmount or privacy/context changes. Cancellation cannot trigger cloud fallback. Timeout messages no longer tell users to download an already available model. Availability/preparation wording distinguishes an installed model from the first image review; initialization alone does not benchmark or warm image inference. The prompt requests at most four regions with four rounded corners to limit output work.

Regression checks cover a simulated 45-second local response, the 120-second cutoff, request-scoped SDK signals, cancellation before cloud budget use and during reservation, retry after cancellation, and panel privacy/unmount cleanup. After this follow-up, all 282 frontend tests across 46 files pass, as do app TypeScript and the production build. Actual Nano latency and outline quality still require testing in the user's supported Chrome profile.

Subsequent warm-up change: once the image model is available, preparation now performs one real local-only inference with a bundled 32x32 white PNG and a short response prompt. This also runs after a user-triggered download or a polled download completes. The shared page controller deduplicates route/StrictMode remounts, shows `warming` until completion, and aborts/releases the warm-up session after success, error or a 120-second deadline. Failure is shown without disabling later area requests or starting an automatic retry loop. This synthetic probe never accesses the camera, creates observations/alerts, or sends a cloud request. It may warm Chrome's inference runtime, but real requests still create their own sessions and speed is not guaranteed. Fourteen focused preparation, panel and app tests passed; these use mocked model responses and do not benchmark actual Nano latency.

Chrome follow-up: reloaded the local app in the user's supported Chrome profile and observed the panel transition from `Warming up` to successful image warm-up without a preparation click. The first subsequent area request on the paused fall demo returned four local proposals (Bed, Doorway, Bed sheet, Rug). The visible technical trace reported 14,329 ms, one on-device request, zero cloud requests and zero image bytes to cloud. No proposals were approved or saved. This verifies actual inference and the preparation flow for one run, not outline accuracy or a measured speed improvement over an unwarmed baseline.

No deployment or publication was performed. Deploy the new callable and rules together with the client only after review. Cross-device face enrollment/sync has not been exercised against the deployed backend. Existing mobile clients do not yet expose this new people UI.

A supported Chrome installation with Gemini Nano image input enabled is needed to validate actual local image decisions and area quality; mocked routing tests do not establish model accuracy. Cloud inference was not invoked in the browser checks. Test different people, camera angles, low light and occlusion before relying on names; the repeated-sample check establishes plumbing, not recognition accuracy. Pose identity can still be ambiguous during full occlusion.

The caregiver portal supports an optional incident snapshot and hub status. Remote incident video/live streaming is not implemented; sandbox replay uses the clip already open locally.

Dependency audit also reports the existing Zod 3 advisory GHSA-mrhx-c7xc-m3w5. Model output parsing now rejects responses over 64 KB before JSON/schema validation; migration to a patched Zod major remains a separate dependency change.

### Sandbox setup and review flow

The shared sandbox/guided page now presents AI mode first (Hybrid by default), input source second, and scene setup third. Connected webcams can be selected by device ID and refreshed after plugging one in. The initial optional face-recognition choice gates source opening and pose processing; guided playback never collects face samples. Sandbox enrollment remains in memory, scoped to the source/run.

Suggest areas captures and previews a single frame before any request. Cloud confirmation starts checked in Hybrid and is disabled in Strict local mode. The request still attempts Nano first, then the explicitly selected cloud confirmation. Returned outlines open in a separate review dialog and are never applied automatically. Bed/sofa drafts extend upward by at most 4% of image height (also capped at 20% of zone height and the image boundary); side and bottom bounds do not expand. This allowance is visible and editable before approval, not a hidden detector tolerance. It does not establish model accuracy or solve ambiguous 2D projections.

Timeline timestamps no longer carry a redundant Clip prefix; anonymous tracks display Person P1, etc. Alerts and incident previews use red, local processing uses teal, and cloud indicators use blue. Byte counters were removed from the shared telemetry bar; technical details remain under System activity. Each input/replay gets a new telemetry store and router, so late results from a previous source cannot increment current counters.

Chrome validation found the old guided bed rectangle extended past the actual bed into the walking area and could suppress the staged fall. The corrected polygon is shared by the guided cursor and saved scene geometry. A subsequent complete real run created the bed, detected a fall at 00:13, received Nano confirmation, opened the incident preview, acknowledged it, and answered both follow-up questions from that run's observations. Changing demo clips reset counts/history. Hybrid frame preview was checked by default, opt-out worked, Strict local disabled cloud, and an actual local-then-cloud area request returned proposals. Physical webcam switching and face enrollment were not exercised against real hardware/people.

Validation includes a 295-test frontend suite pass, followed by focused passing checks for the added startup gate, stale telemetry isolation, frozen-frame confirmation, explicit area approval, camera selection/race handling, corrected demo geometry, and outline editing. TypeScript and the production build pass. These changes are local and unpublished.
