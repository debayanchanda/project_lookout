import { describe, expect, it } from 'vitest';
import type { Zone } from '@contract/types';
import type { FeatureSample } from '@/types/app';
import { StillDetector } from './still';

const MIN = 60_000;

function makeSample(t: number, motionEnergy: number, hipX = 0.5, hipY = 0.5): FeatureSample {
  return {
    t,
    bodyH: 0.5,
    hipX,
    hipY,
    hipVy: 0,
    torsoAngle: 10,
    aspect: 0.6,
    headBelowHips: false,
    low: false,
    visibility: 0.9,
    motionEnergy,
    posture: 'sitting',
  };
}

const sofaZones: Zone[] = [
  {
    id: 'z-sofa',
    name: 'sofa',
    type: 'sofa',
    points: [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.8, 0.8],
      [0.2, 0.8],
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
      [0.8, 0.8],
      [0.2, 0.8],
    ],
  },
];

describe('StillDetector', () => {
  it('emits still_too_long once after 120 min low motion during daytime outside bed', () => {
    const det = new StillDetector({ stillMin: 120, timezone: 'UTC' });
    const base = Date.parse('2026-11-29T13:00:00Z');

    expect(det.step('p1', makeSample(0, 0.01), sofaZones, base)).toEqual([]);
    expect(det.step('p1', makeSample(119 * MIN, 0.01), sofaZones, base + 119 * MIN)).toEqual([]);

    const fired = det.step('p1', makeSample(120 * MIN, 0.01), sofaZones, base + 120 * MIN);
    expect(fired).toHaveLength(1);
    expect(fired[0].type).toBe('still_too_long');
    expect(fired[0].zone).toBe('sofa');
    expect(fired[0].stillMin).toBe(120);

    // Fires only once while stillness continues
    expect(det.step('p1', makeSample(130 * MIN, 0.01), sofaZones, base + 130 * MIN)).toEqual([]);
  });

  it('ignores stillness inside bed zones', () => {
    const det = new StillDetector({ stillMin: 120, timezone: 'UTC' });
    const base = Date.parse('2026-11-29T13:00:00Z');

    expect(det.step('p1', makeSample(0, 0.01), bedZones, base)).toEqual([]);
    expect(det.step('p1', makeSample(150 * MIN, 0.01), bedZones, base + 150 * MIN)).toEqual([]);
  });

  it('ignores stillness overnight (outside 07:00-22:00)', () => {
    const det = new StillDetector({ stillMin: 120, timezone: 'UTC' });
    const base = Date.parse('2026-11-29T22:30:00Z');

    expect(det.step('p1', makeSample(0, 0.01), sofaZones, base)).toEqual([]);
    expect(det.step('p1', makeSample(130 * MIN, 0.01), sofaZones, base + 130 * MIN)).toEqual([]);
  });

  it('resets stillness timer when person moves (motionEnergy >= 0.03)', () => {
    const det = new StillDetector({ stillMin: 120, timezone: 'UTC' });
    const base = Date.parse('2026-11-29T10:00:00Z');

    det.step('p1', makeSample(0, 0.01), sofaZones, base);
    det.step('p1', makeSample(100 * MIN, 0.01), sofaZones, base + 100 * MIN);
    // Movement resets
    det.step('p1', makeSample(101 * MIN, 0.12), sofaZones, base + 101 * MIN);
    // 50 min later (total 151 min, only 50 min still) -> none
    expect(det.step('p1', makeSample(151 * MIN, 0.01), sofaZones, base + 151 * MIN)).toEqual([]);
  });
});
