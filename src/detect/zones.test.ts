import { describe, expect, it } from 'vitest';
import type { Zone } from '@contract/types';
import { pointInPolygon, zonesAt, ZoneTracker } from './zones';

const kitchenZone: Zone = {
  id: 'z-kitchen',
  name: 'kitchen',
  type: 'normal',
  points: [
    [0.0, 0.0],
    [0.5, 0.0],
    [0.5, 0.6],
    [0.0, 0.6],
  ],
};

const bedZone: Zone = {
  id: 'z-bed',
  name: 'bed',
  type: 'bed',
  points: [
    [0.6, 0.4],
    [1.0, 0.4],
    [1.0, 1.0],
    [0.6, 1.0],
  ],
};

describe('zones geometry and ZoneTracker', () => {
  it('pointInPolygon handles interior, exterior, concave, and boundary points', () => {
    const square: [number, number][] = [
      [0.2, 0.2],
      [0.8, 0.2],
      [0.8, 0.8],
      [0.2, 0.8],
    ];
    expect(pointInPolygon([0.5, 0.5], square)).toBe(true);
    expect(pointInPolygon([0.1, 0.5], square)).toBe(false);
    expect(pointInPolygon([0.2, 0.5], square)).toBe(true); // on edge
    expect(pointInPolygon([0.2, 0.2], square)).toBe(true); // on vertex

    // Concave L-shape
    const lShape: [number, number][] = [
      [0, 0],
      [0.6, 0],
      [0.6, 0.3],
      [0.3, 0.3],
      [0.3, 0.6],
      [0, 0.6],
    ];
    expect(pointInPolygon([0.15, 0.45], lShape)).toBe(true);
    expect(pointInPolygon([0.45, 0.45], lShape)).toBe(false);
  });

  it('zonesAt returns all matching zones for a point', () => {
    const zones = [kitchenZone, bedZone];
    expect(zonesAt([0.25, 0.3], zones).map((z) => z.name)).toEqual(['kitchen']);
    expect(zonesAt([0.8, 0.7], zones).map((z) => z.name)).toEqual(['bed']);
    expect(zonesAt([0.55, 0.2], zones)).toEqual([]);
  });

  it('ZoneTracker debounces entry/exit by 2 frames and enforces 5 s minimum re-entry dwell', () => {
    const tracker = new ZoneTracker();
    const zones = [kitchenZone];

    // Frame 1 inside: pending, not yet emitted
    expect(tracker.update('p1', [0.25, 0.3], zones, 1000)).toEqual([]);
    // Single-frame flicker out resets pending
    expect(tracker.update('p1', [0.8, 0.8], zones, 1067)).toEqual([]);
    // Frame 1 inside again: pending
    expect(tracker.update('p1', [0.25, 0.3], zones, 1133)).toEqual([]);
    // Frame 2 inside: confirmed zone_entry
    expect(tracker.update('p1', [0.25, 0.3], zones, 1200)).toEqual([
      { type: 'zone_entry', trackId: 'p1', t: 1200, zone: 'kitchen' },
    ]);

    // Exit takes 2 consecutive frames outside
    expect(tracker.update('p1', [0.8, 0.8], zones, 2000)).toEqual([]);
    expect(tracker.update('p1', [0.8, 0.8], zones, 2067)).toEqual([
      { type: 'zone_exit', trackId: 'p1', t: 2067, zone: 'kitchen' },
    ]);

    // Re-entering only 2 s later (< 5 s dwell) confirms state without emitting duplicate zone_entry
    expect(tracker.update('p1', [0.25, 0.3], zones, 4000)).toEqual([]);
    expect(tracker.update('p1', [0.25, 0.3], zones, 4067)).toEqual([]);

    // Exit again at t=5067
    tracker.update('p1', [0.8, 0.8], zones, 5000);
    expect(tracker.update('p1', [0.8, 0.8], zones, 5067)).toEqual([
      { type: 'zone_exit', trackId: 'p1', t: 5067, zone: 'kitchen' },
    ]);

    // Re-entering >= 5 s later (at t=10200) emits zone_entry again
    tracker.update('p1', [0.25, 0.3], zones, 10_133);
    expect(tracker.update('p1', [0.25, 0.3], zones, 10_200)).toEqual([
      { type: 'zone_entry', trackId: 'p1', t: 10_200, zone: 'kitchen' },
    ]);
  });
});
