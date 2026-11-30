/**
 * Ground-truth labels for the bundled pose fixtures.
 *
 * Timings mirror the generators in scripts/record-fixtures.ts. Transition windows
 * (e.g. the 2.0–2.47 s fall itself) are intentionally left unlabeled for posture so
 * the score reflects settled states, not the instant of motion.
 *
 * To add a real-video scenario: record landmarks to a JSON fixture, then add an entry
 * here with hand-labeled segments and events (times in ms from clip start).
 */
import type { Zone } from '@contract/types';
import type { DetectorEventType } from '@/types/app';
import type { PoseFrame } from '@/types/app';
import { FIXTURES } from '@/detect/__fixtures__';
import realSitThenLie from './__fixtures__/real_sit_then_lie_on_bed.json';
import realSitOnBed from './__fixtures__/real_sit_on_bed.json';
import realDeskHips from './__fixtures__/real_desk_sit_hips.json';
import realDeskChest from './__fixtures__/real_desk_sit_chest.json';
import type { EvalScenario } from './types';

const ROOM: Zone[] = [
  { id: 'z-room', name: 'living room', type: 'normal', points: [[0, 0], [1, 0], [1, 1], [0, 1]] },
];

/** Safety events that should never fire on benign clips. */
export const SAFETY_EVENTS: DetectorEventType[] = [
  'possible_fall',
  'fall_backstop',
  'no_movement',
  'lost_sight_after_drop',
  'help_gesture',
];

function end(frames: { t: number }[]): number {
  return (frames[frames.length - 1]?.t ?? 0) + 1;
}

/** Bed outline in the GMDCSA24 daily-activity clip (normalized, approximate). */
const ADL_BED: Zone[] = [
  { id: 'z-bed', name: 'bed', type: 'bed', points: [[0.02, 0.35], [0.88, 0.35], [0.88, 0.78], [0.02, 0.78]] },
];

/**
 * Real MediaPipe landmarks (pose_landmarker_lite, CPU) recorded in Chrome from
 * public/demos/real/daily-activity.mp4 (GMDCSA24, MIT). The "desk" scenarios crop the
 * seated part of the clip the way a laptop/desk webcam frames someone in a chair:
 * knees and feet out of view (desk_sit_hips) or hips out of view too (desk_sit_chest).
 * Seated clips replay the first second forward and back for ~6 s of real landmark noise.
 */
export function realScenarios(): EvalScenario[] {
  const frames = (data: unknown) => data as PoseFrame[];
  const sitLie = frames(realSitThenLie);
  const sitBed = frames(realSitOnBed);
  const deskHips = frames(realDeskHips);
  const deskChest = frames(realDeskChest);
  return [
    {
      name: 'real_sit_then_lie_on_bed',
      description: 'Real clip at half speed: sitting on a bed, then lying down on it (bed zone drawn).',
      frames: sitLie,
      zones: ADL_BED,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 2300, posture: 'sitting' },
          { person: 'A', fromMs: 4400, toMs: end(sitLie), posture: 'lying' },
        ],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'real_sit_on_bed',
      description: 'Real landmarks: sitting still on the edge of a bed, full body visible.',
      frames: sitBed,
      zones: [],
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [{ person: 'A', fromMs: 0, toMs: end(sitBed), posture: 'sitting' }],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'real_desk_sit_hips',
      description: 'Desk-webcam framing: seated, head to hips visible, knees and feet out of view.',
      frames: deskHips,
      zones: [],
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [{ person: 'A', fromMs: 0, toMs: end(deskHips), posture: 'sitting' }],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'real_desk_sit_chest',
      description: 'Desk-webcam framing: seated, only head, shoulders and arms visible.',
      frames: deskChest,
      zones: [],
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        // Without hips or legs in view, sitting cannot be told apart from standing.
        postures: [{ person: 'A', fromMs: 0, toMs: end(deskChest), posture: 'sitting', accept: ['unclear'] }],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
  ];
}

export function bundledScenarios(): EvalScenario[] {
  const f = FIXTURES;
  return [
    {
      name: 'fall',
      description: 'Standing, then a fast fall to the floor and lying still.',
      frames: f.fall,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 2000, posture: 'standing' },
          { person: 'A', fromMs: 2467, toMs: end(f.fall), posture: 'lying' },
        ],
        expectedEvents: [{ person: 'A', type: 'possible_fall', onsetMs: 2000, deadlineMs: 6500 }],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'bend',
      description: 'Standing, bending down to pick something up, standing again.',
      frames: f.bend,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 2000, posture: 'standing' },
          { person: 'A', fromMs: 2600, toMs: 3800, posture: 'bending' },
          { person: 'A', fromMs: 4400, toMs: end(f.bend), posture: 'standing' },
        ],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'sit_floor',
      description: 'Standing, then slowly and deliberately sitting on the floor.',
      frames: f.sit_floor,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 2000, posture: 'standing' },
          { person: 'A', fromMs: 4500, toMs: end(f.sit_floor), posture: 'sitting' },
        ],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'help_hold',
      description: 'Standing, both hands raised above the head for 4 s, then lowered.',
      frames: f.help_hold,
      zones: ROOM,
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 900, posture: 'standing' },
          { person: 'A', fromMs: 1050, toMs: 5050, posture: 'standing' },
          { person: 'A', fromMs: 5250, toMs: end(f.help_hold), posture: 'standing' },
        ],
        expectedEvents: [{ person: 'A', type: 'help_gesture', onsetMs: 1050, deadlineMs: 5050 }],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'two_people',
      description: 'Person A (left) falls while person B (right) keeps standing and drifts slightly.',
      frames: f.two_people,
      zones: ROOM,
      labels: {
        people: [
          { id: 'A', startX: 0.3 },
          { id: 'B', startX: 0.78 },
        ],
        postures: [
          { person: 'A', fromMs: 0, toMs: 2000, posture: 'standing' },
          { person: 'A', fromMs: 2467, toMs: end(f.two_people), posture: 'lying' },
          { person: 'B', fromMs: 0, toMs: end(f.two_people), posture: 'standing' },
        ],
        expectedEvents: [{ person: 'A', type: 'possible_fall', onsetMs: 2000, deadlineMs: 6500 }],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
  ];
}
