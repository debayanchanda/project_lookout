import { beforeEach, describe, expect, it } from 'vitest';
import type { Zone } from '@contract/types';
import type { DetectorEvent, FeatureSample, PoseFrame } from '@/types/app';
import { CONFIG_DEFAULTS } from '@/data/config';
import { Tracker } from '@/vision/tracker';
import { clearFeatureCache, computeFeatures } from '@/vision/features';
import { FallDetector } from './fall';
import { FIXTURES } from './__fixtures__';

function runFixtureThroughFallDetector(
  frames: PoseFrame[],
  zones: Zone[] = [],
): { events: DetectorEvent[]; detector: FallDetector; tracker: Tracker } {
  clearFeatureCache();
  const tracker = new Tracker();
  const detector = new FallDetector(CONFIG_DEFAULTS.detect);
  const histories = new Map<string, FeatureSample[]>();
  const events: DetectorEvent[] = [];

  for (const frame of frames) {
    const tracks = tracker.update(frame);
    for (const tr of tracks) {
      if (tr.lostForMs > 0) continue;
      const hist = histories.get(tr.id) ?? [];
      const sample = computeFeatures(tr, hist, { lowTorsoDeg: CONFIG_DEFAULTS.detect.lowTorsoDeg });
      hist.push(sample);
      histories.set(tr.id, hist);
      events.push(...detector.step(tr.id, sample, zones));
    }
    events.push(...detector.stepLostTracks(tracks, frame.t, zones));
  }

  return { events, detector, tracker };
}

function makeSample(overrides: Partial<FeatureSample> & { t: number }): FeatureSample {
  return {
    bodyH: 0.5,
    hipX: 0.5,
    hipY: 0.45,
    hipVy: 0,
    torsoAngle: 5,
    aspect: 0.35,
    headBelowHips: false,
    low: false,
    visibility: 0.95,
    motionEnergy: 0.05,
    posture: 'standing',
    ...overrides,
  };
}

const roomZones: Zone[] = [
  {
    id: 'z-kitchen',
    name: 'kitchen',
    type: 'normal',
    points: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
  },
];

const bedZones: Zone[] = [
  {
    id: 'z-bed',
    name: 'bed',
    type: 'bed',
    points: [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.8, 0.95],
      [0.2, 0.95],
    ],
  },
];

describe('FallDetector', () => {
  beforeEach(() => {
    clearFeatureCache();
  });

  it('fall fixture -> exactly one possible_fall within 1 s after low held 3 s, with high poseScore', () => {
    const { events } = runFixtureThroughFallDetector(FIXTURES.fall, roomZones);
    const falls = events.filter((e) => e.type === 'possible_fall');

    expect(falls).toHaveLength(1);
    // Drop ends around t=2467 ms; low held 3 s => expected ~5300..6200 ms
    expect(falls[0].t).toBeGreaterThanOrEqual(5200);
    expect(falls[0].t).toBeLessThanOrEqual(6500);
    expect(falls[0].episodeId).toBeTruthy();
    expect(falls[0].poseScore).toBeGreaterThanOrEqual(0.85);
    expect(falls[0].zone).toBe('kitchen');
  });

  it('bend fixture -> zero possible_fall events', () => {
    const { events } = runFixtureThroughFallDetector(FIXTURES.bend, roomZones);
    const falls = events.filter((e) => e.type === 'possible_fall');
    expect(falls).toHaveLength(0);
  });

  it('sit_floor fixture -> zero fast-drop possible_fall events', () => {
    const { events } = runFixtureThroughFallDetector(FIXTURES.sit_floor, roomZones);
    const falls = events.filter((e) => e.type === 'possible_fall');
    expect(falls).toHaveLength(0);
  });

  it('synthetic slow slide: low outside bed for 60 s -> possible_fall', () => {
    const det = new FallDetector(CONFIG_DEFAULTS.detect);
    const events: DetectorEvent[] = [];

    for (let sec = 0; sec <= 65; sec++) {
      events.push(
        ...det.step(
          'p1',
          makeSample({
            t: sec * 1000,
            hipY: 0.8,
            hipVy: 0.1, // slow slide, never exceeds 1.2
            torsoAngle: 75,
            aspect: 1.6,
            low: true,
            motionEnergy: 0.08,
            posture: 'lying',
          }),
          roomZones,
        ),
      );
    }

    const falls = events.filter((e) => e.type === 'possible_fall');
    expect(falls).toHaveLength(1);
    expect(falls[0].t).toBe(60_000);
    expect(falls[0].detail).toBe('slow_floor');
  });

  it('low inside bed zone for 10 min -> no events', () => {
    const det = new FallDetector(CONFIG_DEFAULTS.detect);
    const events: DetectorEvent[] = [];

    for (let sec = 0; sec <= 600; sec += 5) {
      events.push(
        ...det.step(
          'p1',
          makeSample({
            t: sec * 1000,
            hipX: 0.5,
            hipY: 0.75,
            hipVy: sec === 5 ? 2.0 : 0, // even a fast drop onto the bed
            torsoAngle: 85,
            aspect: 2.0,
            low: true,
            motionEnergy: 0.01,
            posture: 'lying',
          }),
          bedZones,
        ),
      );
    }

    expect(events).toHaveLength(0);
  });

  it('episode open: motionEnergy ~ 0 for 60 s -> no_movement; still low at 120 s -> fall_backstop', () => {
    const det = new FallDetector(CONFIG_DEFAULTS.detect);
    const events: DetectorEvent[] = [];

    // Fast drop at t=1000, low held for 3 s -> episode opens at t=4000
    events.push(...det.step('p1', makeSample({ t: 0 }), roomZones));
    events.push(
      ...det.step(
        'p1',
        makeSample({
          t: 1000,
          hipY: 0.8,
          hipVy: 2.1,
          torsoAngle: 82,
          aspect: 2.0,
          low: true,
          motionEnergy: 0.01,
          posture: 'lying',
        }),
        roomZones,
      ),
    );

    for (let sec = 2; sec <= 130; sec++) {
      events.push(
        ...det.step(
          'p1',
          makeSample({
            t: sec * 1000,
            hipY: 0.8,
            hipVy: 0,
            torsoAngle: 82,
            aspect: 2.0,
            low: true,
            motionEnergy: 0.01,
            posture: 'lying',
          }),
          roomZones,
        ),
      );
    }

    const falls = events.filter((e) => e.type === 'possible_fall');
    const noMove = events.filter((e) => e.type === 'no_movement');
    const backstops = events.filter((e) => e.type === 'fall_backstop');

    expect(falls).toHaveLength(1);
    expect(falls[0].t).toBe(4000);

    expect(noMove).toHaveLength(1);
    expect(noMove[0].episodeId).toBe(falls[0].episodeId);
    expect(noMove[0].t).toBe(64_000);

    expect(backstops).toHaveLength(1);
    expect(backstops[0].episodeId).toBe(falls[0].episodeId);
    expect(backstops[0].t).toBe(124_000);
  });

  it('tickAt fires overdue backstop immediately when tab returns after 130 s hidden (Review Focus #1)', () => {
    const det = new FallDetector(CONFIG_DEFAULTS.detect);

    // Open episode at t=4000
    det.step('p1', makeSample({ t: 1000, hipY: 0.8, hipVy: 2.0, torsoAngle: 82, low: true, motionEnergy: 0.01, posture: 'lying' }), roomZones);
    const opened = det.step('p1', makeSample({ t: 4000, hipY: 0.8, hipVy: 0, torsoAngle: 82, low: true, motionEnergy: 0.01, posture: 'lying' }), roomZones);
    const episodeId = opened.find((e) => e.type === 'possible_fall')!.episodeId;
    expect(episodeId).toBeTruthy();

    // Tab hidden for 130 s -> no pose frames arrive; on visibility restore call tickAt(134_000)
    const resumed = det.tickAt(134_000);
    expect(resumed.some((e) => e.type === 'fall_backstop' && e.episodeId === episodeId)).toBe(true);
    expect(resumed.some((e) => e.type === 'no_movement' && e.episodeId === episodeId)).toBe(true);
  });

  it('stands up >= 5 s -> fall_resolved; re-arms after 30 s cooldown', () => {
    const det = new FallDetector(CONFIG_DEFAULTS.detect);

    // Trigger episode at t=4000
    det.step('p1', makeSample({ t: 1000, hipY: 0.8, hipVy: 2.0, torsoAngle: 80, low: true, posture: 'lying' }), roomZones);
    const openEvents = det.step('p1', makeSample({ t: 4000, hipY: 0.8, torsoAngle: 80, low: true, posture: 'lying' }), roomZones);
    const ep1 = openEvents.find((e) => e.type === 'possible_fall')!.episodeId!;

    // Stands up at t=10_000; still upright at t=14_000 (< 5 s) -> not resolved yet
    expect(det.step('p1', makeSample({ t: 10_000, low: false }), roomZones).filter((e) => e.type === 'fall_resolved')).toHaveLength(0);
    expect(det.step('p1', makeSample({ t: 14_000, low: false }), roomZones).filter((e) => e.type === 'fall_resolved')).toHaveLength(0);

    // At t=15_000 (5 s upright) -> fall_resolved
    const resolved = det.step('p1', makeSample({ t: 15_000, low: false }), roomZones).filter((e) => e.type === 'fall_resolved');
    expect(resolved).toHaveLength(1);
    expect(resolved[0].episodeId).toBe(ep1);

    // Immediately dropping again during 30 s cooldown (t=20_000..25_000) -> suppressed
    det.step('p1', makeSample({ t: 20_000, hipVy: 2.2, torsoAngle: 80, low: true, posture: 'lying' }), roomZones);
    const duringCooldown = det.step('p1', makeSample({ t: 25_000, torsoAngle: 80, low: true, posture: 'lying' }), roomZones);
    expect(duringCooldown.filter((e) => e.type === 'possible_fall')).toHaveLength(0);

    // After 30 s cooldown (t >= 45_000), a new fall re-arms and emits a new episodeId
    det.step('p1', makeSample({ t: 46_000, hipVy: 2.2, torsoAngle: 80, low: true, posture: 'lying' }), roomZones);
    const rearmed = det.step('p1', makeSample({ t: 49_500, torsoAngle: 80, low: true, posture: 'lying' }), roomZones);
    const ep2 = rearmed.find((e) => e.type === 'possible_fall');
    expect(ep2).toBeDefined();
    expect(ep2!.episodeId).not.toBe(ep1);
  });

  it('track lost during episode: low person within 0.2 * diagonal inherits episodeId', () => {
    const det = new FallDetector(CONFIG_DEFAULTS.detect);

    // Track p1 opens episode at (0.4, 0.8) at t=4000
    det.step('p1', makeSample({ t: 1000, hipX: 0.4, hipY: 0.8, hipVy: 2.0, torsoAngle: 82, low: true, posture: 'lying' }), roomZones);
    const open = det.step('p1', makeSample({ t: 4000, hipX: 0.4, hipY: 0.8, torsoAngle: 82, low: true, posture: 'lying' }), roomZones);
    const epId = open.find((e) => e.type === 'possible_fall')!.episodeId!;

    // Track p1 is lost at t=6000 (lostForMs = 2000)
    det.stepLostTracks([], 6000, roomZones);

    // New track p2 appears nearby at (0.48, 0.82) (dist ~ 0.082 <= 0.2 * sqrt(2) = 0.283) low
    const inheritEvents = det.step(
      'p2',
      makeSample({ t: 7000, hipX: 0.48, hipY: 0.82, torsoAngle: 80, low: true, motionEnergy: 0.01, posture: 'lying' }),
      roomZones,
    );
    // Should NOT emit a duplicate possible_fall
    expect(inheritEvents.filter((e) => e.type === 'possible_fall')).toHaveLength(0);

    // Episode is now bound to p2 with the exact original episodeId
    const openEps = det.getOpenEpisodes();
    expect(openEps).toHaveLength(1);
    expect(openEps[0].episodeId).toBe(epId);
    expect(openEps[0].trackId).toBe('p2');

    // When p2 reaches backstop (t = 4000 + 120_000 = 124_000), emits fall_backstop with original episodeId
    const backstop = det.step(
      'p2',
      makeSample({ t: 124_000, hipX: 0.48, hipY: 0.82, torsoAngle: 80, low: true, motionEnergy: 0.01, posture: 'lying' }),
      roomZones,
    );
    expect(backstop.some((e) => e.type === 'fall_backstop' && e.episodeId === epId && e.trackId === 'p2')).toBe(true);
  });

  it('lost sight after sudden drop (D12): fast drop then disappears for 60 s -> lost_sight_after_drop', () => {
    const det = new FallDetector(CONFIG_DEFAULTS.detect);

    // Standing, then sudden downward drop behind furniture
    det.step('p1', makeSample({ t: 1000, hipX: 0.5, hipY: 0.45, hipVy: 0 }), roomZones);
    det.step('p1', makeSample({ t: 1400, hipX: 0.5, hipY: 0.68, hipVy: 2.3, torsoAngle: 45, low: false }), roomZones);

    // Track disappears (> 1.5 s lost) at t=3000
    expect(det.stepLostTracks([], 3000, roomZones)).toEqual([]);

    // Still gone at 59 s -> not yet
    expect(det.tickAt(62_000)).toEqual([]);

    // Gone for 60 s (t = 63_000) without upright person returning -> emits lost_sight_after_drop
    const alert = det.tickAt(63_000);
    expect(alert).toHaveLength(1);
    expect(alert[0].type).toBe('lost_sight_after_drop');
    expect(alert[0].trackId).toBe('p1');
    expect(alert[0].episodeId).toBeTruthy();
  });

  it('two_people fixture (Review Focus #4): one falls, other stands -> one episode bound to fallen track; standing track never resolves it', () => {
    const { events, detector } = runFixtureThroughFallDetector(FIXTURES.two_people, roomZones);

    const falls = events.filter((e) => e.type === 'possible_fall');
    const resolved = events.filter((e) => e.type === 'fall_resolved');

    expect(falls).toHaveLength(1);
    expect(resolved).toHaveLength(0);

    const openEps = detector.getOpenEpisodes();
    expect(openEps).toHaveLength(1);
    expect(openEps[0].episodeId).toBe(falls[0].episodeId);
    expect(openEps[0].trackId).toBe(falls[0].trackId);
    // Fallen person is on the left side (x ~ 0.30)
    expect(openEps[0].lastPosition[0]).toBeLessThan(0.5);
  });

  it('emits posture_change when a track holds a new posture for >= 5 s', () => {
    const det = new FallDetector(CONFIG_DEFAULTS.detect);
    const events: DetectorEvent[] = [];

    events.push(...det.step('p1', makeSample({ t: 0, posture: 'standing' }), roomZones));
    events.push(...det.step('p1', makeSample({ t: 1000, posture: 'sitting' }), roomZones));
    events.push(...det.step('p1', makeSample({ t: 5500, posture: 'sitting' }), roomZones));
    expect(events.filter((e) => e.type === 'posture_change')).toHaveLength(0);

    events.push(...det.step('p1', makeSample({ t: 6000, posture: 'sitting' }), roomZones));
    const postureEvents = events.filter((e) => e.type === 'posture_change');
    expect(postureEvents).toHaveLength(1);
    expect(postureEvents[0].posture).toBe('sitting');
  });
});

describe('perspective-dependent collapse', () => {
  function sequence(options: { zones?: Zone[]; lowFor?: number; bodyH?: number; angle?: number; baseline?: boolean; gap?: number; visibility?: number } = {}) {
    const det = new FallDetector(CONFIG_DEFAULTS.detect);
    const events: DetectorEvent[] = [];
    const zones = options.zones ?? [];
    if (options.baseline !== false) {
      for (let t = 0; t <= 400; t += 100) det.step('person', makeSample({ t, bodyH: 0.3, hipY: 0.62 }), zones);
    }
    const start = 400 + (options.gap ?? 1500);
    for (let t = start; t <= start + (options.lowFor ?? 5000); t += 100) {
      events.push(...det.step('person', makeSample({
        t, bodyH: options.bodyH ?? 0.17, hipY: 0.52, hipVy: -0.1,
        torsoAngle: options.angle ?? 72, low: true, posture: 'lying',
        visibility: options.visibility ?? 0.95,
      }), zones));
    }
    return events.filter(e => e.type === 'possible_fall');
  }

  it('detects a sustained collapse away from an elevated camera without downward hip velocity', () => {
    const falls = sequence();
    expect(falls).toHaveLength(1);
    expect(falls[0]).toMatchObject({ t: 4900, detail: 'posture_collapse' });
    expect(falls[0].poseScore).toBeLessThan(0.85); // review evidence, not fabricated impact
  });
  it('does not classify a brief bend as a fall', () => expect(sequence({ lowFor: 2000 })).toHaveLength(0));
  it('requires a substantial body-height change', () => expect(sequence({ bodyH: 0.27 })).toHaveLength(0));
  it('requires a horizontal torso as well as shrinking height', () => expect(sequence({ angle: 45 })).toHaveLength(0));
  it('does not infer a fall from someone first seen already lying down', () => expect(sequence({ baseline: false })).toHaveLength(0));
  it('does not use a stale upright observation', () => expect(sequence({ gap: 5000 })).toHaveLength(0));
  it('rejects low-visibility collapse evidence', () => expect(sequence({ visibility: 0.3 })).toHaveLength(0));
  it('respects a marked resting area', () => expect(sequence({ zones: bedZones })).toHaveLength(0));
});

it('does not count a visibility gap as a sustained perspective collapse', () => {
  const det = new FallDetector(CONFIG_DEFAULTS.detect);
  det.step('p', makeSample({ t: 0, bodyH: 0.3 }), []);
  const low = { bodyH: 0.17, hipY: 0.4, torsoAngle: 75, low: true, posture: 'lying' as const };
  det.step('p', makeSample({ t: 1000, ...low }), []);
  expect(det.step('p', makeSample({ t: 4200, ...low }), []).filter(e => e.type === 'possible_fall')).toHaveLength(0);
});

 it('retains standing evidence in front of furniture for a later collapse onto the floor', () => {
 const det=new FallDetector(CONFIG_DEFAULTS.detect);
 const zones:Zone[]=[{id:'bed',name:'Bed',type:'bed',points:[[0,0],[1,0],[1,.65],[0,.65]]}];
 det.step('p',makeSample({t:0,hipY:.6,bodyH:.5}),zones);
 const events:DetectorEvent[]=[];
 for(let t=500;t<=4500;t+=100)events.push(...det.step('p',makeSample({t,hipY:.8,bodyH:.2,torsoAngle:80,low:true,posture:'lying'}),zones));
 expect(events.filter(e=>e.type==='possible_fall')).toHaveLength(1);
 });
