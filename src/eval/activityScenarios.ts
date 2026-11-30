/**
 * Synthetic activity scenarios: pose streams with matching object detections (~1/s).
 * They check the recognizer's logic and false-positive behaviour end to end through the
 * pipeline; real recordings are still needed to tune thresholds for a home.
 */
import type { Zone } from '@contract/types';
import type { DetectedObject, ObjectFrame } from '@/activity/types';
import type { PoseFrame } from '@/types/app';
import { SAFETY_EVENTS } from './scenarios';
import {
  type KeyPose, lerpPose, reclinedSide, renderStream, seatedFront, withHandsInFront, withRightHandAt,
} from './synth';
import type { EvalScenario } from './types';

const ROOM: Zone[] = [
  { id: 'z-room', name: 'kitchen', type: 'normal', points: [[0, 0], [1, 0], [1, 1], [0, 1]] },
];
const BED: Zone[] = [
  { id: 'z-bed', name: 'bed', type: 'bed', points: [[0.15, 0.4], [0.9, 0.4], [0.9, 0.8], [0.15, 0.8]] },
];

const MOUTH: [number, number] = [0.5, 0.33];
const EAR: [number, number] = [0.53, 0.3];

/** Right hand travels to `target` every `periodMs`, holds, and returns to the lap. */
function handCycle(target: [number, number], periodMs: number, startMs: number) {
  return (t: number): KeyPose => {
    const base = seatedFront();
    if (t < startMs) return base;
    const phase = (t - startMs) % periodMs;
    const up = withRightHandAt(base, target);
    if (phase < 1000) return lerpPose(base, up, phase / 1000);
    if (phase < 2500) return up;
    if (phase < 3500) return lerpPose(up, base, (phase - 2500) / 1000);
    return base;
  };
}

/** Object detections at 1 Hz, built from the rendered pose (e.g. a cup at the right wrist). */
function objectsFrom(
  frames: PoseFrame[],
  make: (pose: PoseFrame['poses'][number], t: number) => DetectedObject[],
): ObjectFrame[] {
  const out: ObjectFrame[] = [];
  let next = 0;
  for (const f of frames) {
    if (f.t < next) continue;
    next = f.t + 1000;
    out.push({ t: f.t, objects: f.poses[0] ? make(f.poses[0], f.t) : [] });
  }
  return out;
}

const boxAt = (label: string, x: number, y: number, w: number, h: number): DetectedObject =>
  ({ label, score: 0.7, box: { x: x - w / 2, y: y - h / 2, w, h } });

/** Lying on a bed, side view, very still. */
function lyingInBed(): KeyPose {
  const y = 0.58;
  return {
    nose: [0.25, y - 0.03], lShoulder: [0.31, y - 0.02], rShoulder: [0.32, y],
    lElbow: [0.4, y + 0.01], rElbow: [0.41, y + 0.02], lWrist: [0.48, y + 0.02], rWrist: [0.49, y + 0.03],
    lHip: [0.52, y], rHip: [0.53, y + 0.01], lKnee: [0.67, y], rKnee: [0.68, y + 0.01],
    lAnkle: [0.82, y + 0.01], rAnkle: [0.83, y + 0.02],
  };
}

export function activityScenarios(): EvalScenario[] {
  const person = [{ id: 'A', startX: 0.5 }];
  const base = { zones: ROOM, labels: { people: person, postures: [], expectedEvents: [], forbiddenEvents: SAFETY_EVENTS } };

  const eat = renderStream(handCycle(MOUTH, 6000, 3000), 60_000, { seed: 11 });
  const drink = renderStream(handCycle(MOUTH, 6000, 3000), 60_000, { seed: 12 });
  const call = renderStream(t => (t >= 3000 && t < 33_000 ? withRightHandAt(seatedFront(), EAR) : seatedFront()), 45_000, { seed: 13 });
  const phone = renderStream(t => (t >= 2000 ? withHandsInFront(seatedFront(), 0.5) : seatedFront()), 30_000, { seed: 14 });
  const read = renderStream(t => (t >= 2000 ? withHandsInFront(seatedFront(), 0.52) : seatedFront()), 30_000, { seed: 15 });
  // Hands in the lap with a cup on the table, plus one brief face touch: nothing to report.
  const idle = renderStream(t => (t >= 20_000 && t < 21_500 ? withRightHandAt(seatedFront(), MOUTH) : seatedFront()), 60_000, { seed: 16 });
  const tv = renderStream(() => reclinedSide(0.55), 90_000, { fps: 10, seed: 17 });
  const sleep = renderStream(() => lyingInBed(), 11 * 60_000, { fps: 5, jitter: 0.002, seed: 18 });

  const wrist = (p: PoseFrame['poses'][number]) => p[16]!;
  const handsMid = (p: PoseFrame['poses'][number]) => ({ x: (p[15]!.x + p[16]!.x) / 2, y: (p[15]!.y + p[16]!.y) / 2 });

  return [
    {
      ...base,
      name: 'eat_with_cup',
      description: 'Seated; raises a cup to the mouth every 6 s (detector sees the cup).',
      frames: eat,
      objects: objectsFrom(eat, (p) => [boxAt('cup', wrist(p).x, wrist(p).y + 0.02, 0.04, 0.06)]),
      activities: [
        { person: 'A', fromMs: 0, toMs: 2500, kind: null },
        { person: 'A', fromMs: 8000, toMs: 60_001, kind: 'eating_or_drinking' },
      ],
    },
    {
      ...base,
      name: 'drink_no_detector',
      description: 'Same hand-to-mouth rhythm with no object detector: "possibly" after repeated raises.',
      frames: drink,
      activities: [
        { person: 'A', fromMs: 0, toMs: 12_000, kind: null },
        { person: 'A', fromMs: 24_000, toMs: 60_001, kind: 'eating_or_drinking' },
      ],
    },
    {
      ...base,
      name: 'phone_call',
      description: 'Seated; hand held at the ear for 30 s, then lowered.',
      frames: call,
      activities: [
        { person: 'A', fromMs: 0, toMs: 2500, kind: null },
        { person: 'A', fromMs: 9000, toMs: 33_000, kind: 'phone_call' },
        { person: 'A', fromMs: 42_000, toMs: 45_001, kind: null },
      ],
    },
    {
      ...base,
      name: 'phone_use',
      description: 'Seated; holds a phone in both hands in front of the chest.',
      frames: phone,
      objects: objectsFrom(phone, (p) => (p[15]!.y < 0.56 ? [boxAt('cell phone', handsMid(p).x, handsMid(p).y - 0.03, 0.04, 0.07)] : [])),
      activities: [{ person: 'A', fromMs: 9000, toMs: 30_001, kind: 'using_phone' }],
    },
    {
      ...base,
      name: 'reading',
      description: 'Seated; holds a book in both hands.',
      frames: read,
      objects: objectsFrom(read, (p) => (p[15]!.y < 0.56 ? [boxAt('book', handsMid(p).x, handsMid(p).y - 0.04, 0.12, 0.09)] : [])),
      activities: [{ person: 'A', fromMs: 9000, toMs: 30_001, kind: 'reading' }],
    },
    {
      ...base,
      name: 'sit_idle_cup_on_table',
      description: 'Seated with hands in the lap, a cup on the table and one brief face touch.',
      frames: idle,
      objects: objectsFrom(idle, () => [boxAt('cup', 0.72, 0.64, 0.04, 0.06)]),
      activities: [{ person: 'A', fromMs: 0, toMs: 60_001, kind: null }],
    },
    {
      ...base,
      name: 'watch_tv',
      description: 'Reclined and still for 90 s with a TV in view.',
      frames: tv,
      objects: objectsFrom(tv, () => [boxAt('tv', 0.12, 0.2, 0.18, 0.12)]),
      labels: { ...base.labels, people: [{ id: 'A', startX: 0.55 }] },
      activities: [
        { person: 'A', fromMs: 0, toMs: 55_000, kind: null },
        { person: 'A', fromMs: 65_000, toMs: 90_001, kind: 'watching_tv' },
      ],
    },
    {
      ...base,
      name: 'sleep_in_bed',
      description: 'Lying very still on a marked bed for 11 minutes.',
      frames: sleep,
      zones: BED,
      labels: { ...base.labels, people: [{ id: 'A', startX: 0.52 }] },
      activities: [
        { person: 'A', fromMs: 0, toMs: 9 * 60_000, kind: null },
        { person: 'A', fromMs: 10 * 60_000 + 5000, toMs: 11 * 60_000, kind: 'resting_possibly_asleep' },
      ],
    },
  ];
}
