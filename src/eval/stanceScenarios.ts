/**
 * Synthetic scenarios for everyday stances that used to be misread
 * (see docs/eval.md). Labels use the coarse contract posture plus, where it matters,
 * the fine stance via `stance`.
 */
import type { Zone } from '@contract/types';
import { SAFETY_EVENTS } from './scenarios';
import {
  kneelingSide, lerpPose, reclinedSide, renderStream, scalePose, seatedSide, squatSide,
  standing, standingBehindCounter,
} from './synth';
import type { EvalScenario } from './types';

const ROOM: Zone[] = [
  { id: 'z-room', name: 'living room', type: 'normal', points: [[0, 0], [1, 0], [1, 1], [0, 1]] },
];

export function stanceScenarios(): EvalScenario[] {
  const standStill = renderStream(() => standing(), 20_000, { jitter: 0.004, seed: 1 });

  // Stand, sit down over 1.5 s, recline over 2 s, then rest reclined for 90 s
  // (longer than the 60 s slow-floor window) on an unmarked sofa.
  const recline = renderStream(t => {
    if (t < 3000) return seatedSide();
    if (t < 5000) return lerpPose(seatedSide(), reclinedSide(), (t - 3000) / 2000);
    return reclinedSide();
  }, 95_000, { seed: 2 });

  const kneel = renderStream(t => (t < 2000 ? standing() : t < 3500
    ? lerpPose(standing(), kneelingSide(), (t - 2000) / 1500) : kneelingSide()), 12_000, { seed: 3 });

  const squat = renderStream(t => (t < 2000 ? standing() : t < 3200
    ? lerpPose(standing(), squatSide(), (t - 2000) / 1200) : squatSide()), 10_000, { seed: 4 });

  // Walks up to a counter (legs visible), then stands behind it: legs become hidden
  // without any sitting-down movement.
  const counter = renderStream(t => (t < 4000 ? scalePose(standing(), 1, [0.5, 0.85])
    : t < 5000 ? lerpPose(standing(), standingBehindCounter(), (t - 4000) / 1000) : standingBehindCounter()),
  15_000, { seed: 5 });

  // Walks straight toward the camera: hips barely move across the image, the body grows.
  const toward = renderStream(t => {
    const s = 0.6 + Math.min(1, t / 4000) * 0.45;
    const bob = Math.sin(t / 180) * 0.004;
    return scalePose({ ...standing(), lKnee: [0.455 + bob, 0.68], rKnee: [0.545 - bob, 0.68] }, s, [0.5, 0.9]);
  }, 4000, { seed: 6 });

  return [
    {
      name: 'stand_still',
      description: 'Standing still for 20 s with realistic landmark jitter.',
      frames: standStill,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [{ person: 'A', fromMs: 0, toMs: 20_001, posture: 'standing' }],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'recline_sofa_unmarked',
      description: 'Sits, then reclines ~60° on a sofa nobody marked, and rests for 90 s.',
      frames: recline,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.45 }],
        postures: [
          { person: 'A', fromMs: 500, toMs: 3000, posture: 'sitting' },
          { person: 'A', fromMs: 5500, toMs: 95_001, posture: 'sitting', stance: 'reclining' },
        ],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'kneel',
      description: 'Standing, then kneeling upright on the floor.',
      frames: kneel,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 2000, posture: 'standing' },
          { person: 'A', fromMs: 4000, toMs: 12_001, posture: 'bending', stance: 'kneeling' },
        ],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'squat',
      description: 'Standing, then a deep squat.',
      frames: squat,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 2000, posture: 'standing' },
          { person: 'A', fromMs: 3700, toMs: 10_001, posture: 'bending', stance: 'squatting' },
        ],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'stand_behind_counter',
      description: 'Standing, then standing behind a counter that hides the legs.',
      frames: counter,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 4000, posture: 'standing' },
          { person: 'A', fromMs: 5500, toMs: 15_001, posture: 'standing' },
        ],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'walk_toward_camera',
      description: 'Walking straight toward the camera (little sideways hip movement).',
      frames: toward,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [{ person: 'A', fromMs: 800, toMs: 3900, posture: 'walking' }],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
  ];
}
