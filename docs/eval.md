# Evaluation harness

Two offline evals measure whether a pipeline change actually improves detection.

## CV eval (`src/eval/cv.eval.test.ts`)

Replays each labeled pose stream through the real Hub pipeline (tracker, features, detectors,
episodes, alerts, notes) with in-memory repos and an AI router that always abstains, then scores:

- **Posture accuracy**: per frame, against labeled posture segments (transitions are unlabeled), with a confusion matrix.
- **Safety-event recall and latency**: each expected event must fire for the right person between its onset and deadline.
- **False positives**: safety events (fall, backstops, help) that were not expected.
- **ID switches**: more than one track id for one labeled person.
- **Framing**: for AI image requests aimed at a person, whether the crop contains that person's box, whether it targets the person involved in the expected event, and the mean magnification.

```powershell
npm run eval
```

```powershell
$env:EVAL_OUT="eval-report.md"; npm run eval; Remove-Item Env:EVAL_OUT
```

The test fails if a score drops below the floor in `cv.eval.test.ts`. When a change improves a score, raise the floor in the same change.

Baseline (bundled synthetic fixtures, 2026-11-30): posture 99.7%, event recall 100%, 0 false positives, mean fall/help latency 3.2 s, 0 ID switches, crops contain and target the right person 100%.

**The bundled fixtures are synthetic and easy.** They catch regressions; they do not measure real-world accuracy. To add a real scenario, record MediaPipe landmarks from a clip to a `PoseFrame[]` JSON, then add an entry in `src/eval/scenarios.ts` with hand-labeled posture segments, expected events (onset and deadline in ms) and forbidden events. Priorities: low light, partial occlusion, sitting down quickly into a chair, lying on a sofa, two people crossing, a person far from the camera.

## Rule compiler eval (`src/eval/ruleEval.ts`)

`RULE_CORPUS` (`src/eval/ruleCorpus.ts`) holds plain-English rules with the expected compile state, event types, zone, schedule, duration, visual question and unsupported flag. Each case also has a golden output; unit tests replay these through the real validator so the scorer stays correct.

To score a live model, open the sandbox page (`/try`) in a development build (`npm run dev`) and run in the browser console:

```js
await lookoutEval.rules()
```

It uses Gemini Nano, or the cloud model when Strict local is off, and prints a pass/fail table with every failed field.

## Person-centric crops

AI image requests now use crops around the target person instead of the whole room (`src/vision/crop.ts`):

- **Fall review:** history images share one crop (the union of the person's recent boxes, outlined where the person was at each moment). The current image is cropped tightly around where they are now. If any history image can't be cropped, the full-scene history is kept and one focused current image is added at the end.
- **Visual rule checks and incident reviews:** use a fresh focused image taken when the event fires, not the buffered frame that may be up to 1.8 s old. Absence checks keep the full scene.
- **Activity notes:** each visible person gets a focused crop, so AI notes now work when several people are in view.
- **Caregiver alert snapshot:** stays a full-scene image.
