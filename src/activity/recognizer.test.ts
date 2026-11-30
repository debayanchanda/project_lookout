import { describe, expect, it } from 'vitest';
import type { Posture } from '@contract/types';
import type { Landmark, Stance } from '@/types/app';
import { build33, seatedFront, withRightHandAt, type KeyPose } from '@/eval/synth';
import { frameCues } from './cues';
import { ActivityRecognizer } from './recognizer';
import type { DetectedObject, ObjectFrame } from './types';

const MOUTH: [number, number] = [0.5, 0.33];
const EAR: [number, number] = [0.53, 0.3];
const box = (label: string, x: number, y: number, w = 0.05, h = 0.07): DetectedObject =>
  ({ label, score: 0.7, box: { x: x - w / 2, y: y - h / 2, w, h } });

function run(
  pose: (t: number) => KeyPose,
  ms: number,
  opts: { objects?: (t: number, lm: Landmark[]) => DetectedObject[]; posture?: Posture; stance?: Stance;
    zoneTypes?: string[]; motion?: number; fps?: number; recognizer?: ActivityRecognizer } = {},
) {
  const r = opts.recognizer ?? new ActivityRecognizer();
  const fps = opts.fps ?? 15;
  const seen = new Set<string>();
  let objectFrame: ObjectFrame | null = null;
  let last = null as ReturnType<ActivityRecognizer['step']>['current'];
  for (let t = 0; t <= ms; t += Math.round(1000 / fps)) {
    const lm = build33(pose(t));
    if (opts.objects && (!objectFrame || t - objectFrame.t >= 1000)) objectFrame = { t, objects: opts.objects(t, lm) };
    const u = r.step({
      trackId: 'P1', t, landmarks: lm, posture: opts.posture ?? 'sitting', stance: opts.stance,
      motionEnergy: opts.motion ?? 0.03, zoneTypes: opts.zoneTypes ?? [], objects: objectFrame,
    });
    if (u.current) seen.add(u.current.kind);
    last = u.current;
  }
  return { seen, last };
}

describe('frameCues', () => {
  it('separates a hand at the mouth from a hand at the ear', () => {
    const mouth = frameCues(build33(withRightHandAt(seatedFront(), MOUTH)));
    const ear = frameCues(build33(withRightHandAt(seatedFront(), EAR)));
    expect([mouth.handNearMouth, mouth.handAtEar]).toEqual([true, false]);
    expect([ear.handNearMouth, ear.handAtEar]).toEqual([false, true]);
  });

  it('counts an object as held only when it touches a hand', () => {
    const lm = build33(seatedFront());
    expect(frameCues(lm, [box('cup', 0.55, 0.6)]).held).toEqual(['cup']);
    expect(frameCues(lm, [box('cup', 0.8, 0.6)]).held).toEqual([]);
  });
});

describe('ActivityRecognizer: no false reports', () => {
  it('reports nothing for someone sitting with hands in the lap', () => {
    expect(run(() => seatedFront(), 60_000).seen.size).toBe(0);
  });

  it('does not call a chin resting on the hand eating (one long touch, no object)', () => {
    expect(run(() => withRightHandAt(seatedFront(), MOUTH), 60_000).seen.size).toBe(0);
  });

  it('does not call a 1 s ear scratch a phone call', () => {
    const { seen } = run(t => (t >= 5000 && t < 6000 ? withRightHandAt(seatedFront(), EAR) : seatedFront()), 20_000);
    expect(seen.has('phone_call')).toBe(false);
  });

  it('does not report phone use for a phone lying on the table', () => {
    const { seen } = run(() => seatedFront(), 30_000, { objects: () => [box('cell phone', 0.85, 0.65)] });
    expect(seen.size).toBe(0);
  });

  it('never infers sleep for someone lying still on the floor', () => {
    const { seen } = run(() => seatedFront(), 12 * 60_000, { posture: 'lying', zoneTypes: [], fps: 2 });
    expect(seen.has('resting_possibly_asleep')).toBe(false);
  });

  it('does not infer sleep while the person keeps moving', () => {
    const { seen } = run(() => seatedFront(), 12 * 60_000, { posture: 'lying', zoneTypes: ['bed'], motion: 0.3, fps: 2 });
    expect(seen.has('resting_possibly_asleep')).toBe(false);
  });
});

describe('ActivityRecognizer: detections', () => {
  it('reports resting, possibly asleep after the configured stillness on a bed', () => {
    const r = new ActivityRecognizer({ sleepAfterMs: 5 * 60_000 });
    const { last } = run(() => seatedFront(), 6 * 60_000, { posture: 'lying', zoneTypes: ['bed'], fps: 2, recognizer: r });
    expect(last?.kind).toBe('resting_possibly_asleep');
    expect(last?.confidence).toBe('possible');
  });

  it('upgrades a hand-at-ear call to likely when a phone is seen', () => {
    const { last } = run(() => withRightHandAt(seatedFront(), EAR), 15_000,
      { objects: (_t, lm) => [box('cell phone', lm[16]!.x, lm[16]!.y)] });
    expect(last).toMatchObject({ kind: 'phone_call', confidence: 'likely' });
  });

  it('ends an activity a few seconds after its evidence stops', () => {
    const { last, seen } = run(t => (t < 20_000 ? withRightHandAt(seatedFront(), EAR) : seatedFront()), 30_000);
    expect(seen.has('phone_call')).toBe(true);
    expect(last).toBeNull();
  });
});

describe('ActivityRecognizer: chest-up webcam (hips out of frame → posture unclear)', () => {
  const HAND: [number, number] = [0.55, 0.6];
  const handObj = (label: string) => (_t: number, lm: Landmark[]) => [box(label, lm[16]!.x, lm[16]!.y)];

  it.each([
    ['cell phone', 'using_phone'],
    ['book', 'reading'],
    ['bowl', 'eating_or_drinking'],
  ])('reports %s in hand as %s', (label, kind) => {
    const { seen } = run(() => withRightHandAt(seatedFront(), HAND), 15_000, { posture: 'unclear', objects: handObj(label) });
    expect(seen.has(kind as never)).toBe(true);
  });

  it('still reports nothing for a person lying on the floor', () => {
    const { seen } = run(() => withRightHandAt(seatedFront(), HAND), 15_000, { posture: 'lying', objects: handObj('cell phone') });
    expect(seen.size).toBe(0);
  });
});
