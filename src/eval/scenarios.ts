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
import { FIXTURES } from '@/detect/__fixtures__';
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
