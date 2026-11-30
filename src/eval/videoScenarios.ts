/**
 * Real MediaPipe landmarks recorded (pose_landmarker_lite, CPU, ~7 FPS in Chrome) by
 * playing the bundled demo videos through the hub path with src/dev/videoHarness.ts.
 * Labels come from looking at the video frames, not from the classifier's output.
 * Times are ms from the first pose frame (about 0.2 s into each video).
 *
 * Several synthetic demo clips contain camera cuts (bend 2.2→2.6 s and 4.4→4.8 s,
 * two_people at 3 s, leave_return 2–3 s); frames around cuts are left unlabeled.
 * sit_floor is not included: its cut swaps the person's track identity.
 */
import type { PoseFrame } from '@/types/app';
import { demoZonesForClip } from '@/vision/source';
import bend from './__fixtures__/video_bend.json';
import fall from './__fixtures__/video_fall.json';
import help from './__fixtures__/video_help_hold.json';
import leave from './__fixtures__/video_leave_return.json';
import two from './__fixtures__/video_two_people.json';
import realFall from './__fixtures__/video_real_fall.json';
import realDaily from './__fixtures__/video_real_daily_activity.json';
import { SAFETY_EVENTS } from './scenarios';
import type { EvalScenario } from './types';

const frames = (d: unknown) => d as PoseFrame[];
const end = (f: PoseFrame[]) => (f[f.length - 1]?.t ?? 0) + 1;

export function videoScenarios(): EvalScenario[] {
  const fBend = frames(bend);
  const fFall = frames(fall);
  const fHelp = frames(help);
  const fLeave = frames(leave);
  const fTwo = frames(two);
  const fReal = frames(realFall);
  const fDaily = frames(realDaily);
  const notFall = SAFETY_EVENTS.filter(e => e !== 'possible_fall');
  return [
    {
      name: 'video_bend',
      description: 'Synthetic clip: standing, bending to pick something up, standing (with camera cuts).',
      frames: fBend, zones: [],
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 1800, posture: 'standing' },
          { person: 'A', fromMs: 2800, toMs: 4000, posture: 'bending' },
          { person: 'A', fromMs: 5200, toMs: end(fBend), posture: 'standing' },
        ],
        expectedEvents: [],
        forbiddenEvents: SAFETY_EVENTS,
      },
      activities: [{ person: 'A', fromMs: 0, toMs: end(fBend), kind: null }],
    },
    {
      name: 'video_fall',
      description: 'Synthetic clip: standing, falls to the floor, stays down.',
      frames: fFall, zones: [],
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 2200, posture: 'standing' },
          { person: 'A', fromMs: 4200, toMs: end(fFall), posture: 'lying' },
        ],
        expectedEvents: [{ person: 'A', type: 'possible_fall', onsetMs: 2800, deadlineMs: 9000 }],
        forbiddenEvents: notFall,
      },
      activities: [{ person: 'A', fromMs: 0, toMs: end(fFall), kind: null }],
    },
    {
      name: 'video_help_hold',
      description: 'Synthetic clip: both arms raised for about 5 s, then lowered.',
      frames: fHelp, zones: [],
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [{ person: 'A', fromMs: 0, toMs: end(fHelp), posture: 'standing' }],
        expectedEvents: [{ person: 'A', type: 'help_gesture', onsetMs: 2200, deadlineMs: 6500 }],
        forbiddenEvents: SAFETY_EVENTS.filter(e => e !== 'help_gesture'),
      },
    },
    {
      name: 'video_leave_return',
      description: 'Synthetic clip: standing, gone for about 4 s, back again.',
      frames: fLeave, zones: [],
      labels: {
        people: [{ id: 'A', startX: 0.5 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 1800, posture: 'standing' },
          { person: 'A', fromMs: 7400, toMs: end(fLeave), posture: 'standing' },
        ],
        expectedEvents: [{ person: 'A', type: 'person_left', onsetMs: 2000, deadlineMs: 6500 }],
        forbiddenEvents: SAFETY_EVENTS,
      },
    },
    {
      name: 'video_two_people',
      description: 'Synthetic clip: one person falls; a second person is standing nearby.',
      frames: fTwo, zones: [],
      labels: {
        people: [{ id: 'A', startX: 0.5 }, { id: 'B', startX: 0.78 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 2000, posture: 'standing' },
          { person: 'A', fromMs: 3200, toMs: end(fTwo), posture: 'lying' },
          { person: 'B', fromMs: 3400, toMs: end(fTwo), posture: 'standing' },
        ],
        expectedEvents: [{ person: 'A', type: 'possible_fall', onsetMs: 2400, deadlineMs: 8000 }],
        forbiddenEvents: notFall,
      },
      activities: [
        { person: 'A', fromMs: 0, toMs: end(fTwo), kind: null },
        { person: 'B', fromMs: 3400, toMs: end(fTwo), kind: null },
      ],
    },
    {
      name: 'video_real_fall',
      description: 'Real clip (GMDCSA24): standing, hands to head, kneels, ends lying on the floor.',
      frames: fReal, zones: demoZonesForClip('fall'),
      labels: {
        people: [{ id: 'A', startX: 0.58 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 7200, posture: 'standing' },
          { person: 'A', fromMs: 9800, toMs: end(fReal), posture: 'lying' },
        ],
        expectedEvents: [{ person: 'A', type: 'possible_fall', onsetMs: 8300, deadlineMs: 15000 }],
        // Nobody leaves this clip: a brief ghost detection must not count as someone leaving.
        forbiddenEvents: [...notFall, 'person_left'],
      },
      activities: [{ person: 'A', fromMs: 0, toMs: end(fReal), kind: null }],
    },
    {
      name: 'video_real_daily_activity',
      description: 'Real clip (GMDCSA24): sitting on a bed edge, then lying down on it (bed marked).',
      frames: fDaily, zones: demoZonesForClip('daily-activity'),
      labels: {
        people: [{ id: 'A', startX: 0.49 }],
        postures: [
          { person: 'A', fromMs: 0, toMs: 1000, posture: 'sitting' },
          { person: 'A', fromMs: 2600, toMs: end(fDaily), posture: 'lying' },
        ],
        expectedEvents: [],
        forbiddenEvents: [...SAFETY_EVENTS, 'person_left'],
      },
      activities: [{ person: 'A', fromMs: 0, toMs: end(fDaily), kind: null }],
    },
  ];
}
