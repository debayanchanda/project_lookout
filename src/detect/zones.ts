/**
 * Zone polygon geometry (point-in-polygon ray casting) and debounced zone entry/exit tracking (§6.3).
 */
import type { Zone } from '@contract/types';
import type { DetectorEvent } from '@/types/app';

const EPS = 1e-9;

function pointOnSegment(
  p: [number, number],
  a: [number, number],
  b: [number, number],
): boolean {
  const [px, py] = p;
  const [ax, ay] = a;
  const [bx, by] = b;

  const cross = (py - ay) * (bx - ax) - (px - ax) * (by - ay);
  if (Math.abs(cross) > EPS) return false;

  const dot = (px - ax) * (bx - ax) + (py - ay) * (by - ay);
  if (dot < -EPS) return false;

  const sqLen = (bx - ax) * (bx - ax) + (by - ay) * (by - ay);
  return dot <= sqLen + EPS;
}

/**
 * Ray-casting point-in-polygon check over normalized [x, y] coordinates.
 * Points on polygon edges or vertices return true.
 */
export function pointInPolygon(
  p: [number, number],
  poly: [number, number][],
): boolean {
  if (!poly || poly.length < 3) return false;

  const [x, y] = p;
  let inside = false;

  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];

    if (pointOnSegment(p, a, b)) {
      return true;
    }

    const [xi, yi] = a;
    const [xj, yj] = b;
    const intersect =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) {
      inside = !inside;
    }
  }

  return inside;
}

/** Returns all zones containing the given normalized point [x, y]. */
export function zonesAt(p: [number, number], zones: Zone[]): Zone[] {
  if (!zones || zones.length === 0) return [];
  return zones.filter((z) => pointInPolygon(p, z.points));
}

interface TrackZoneState {
  confirmed: Set<string>;
  pendingEnter: Map<string, number>;
  pendingExit: Map<string, number>;
  lastExitedAt: Map<string, number>;
  zoneNames: Map<string, string>;
}

/**
 * Tracks per-person zone entry and exit events with 2-frame debounce
 * and 5 s minimum dwell outside before a re-entry event fires again (§6.3).
 */
export class ZoneTracker {
  private readonly states = new Map<string, TrackZoneState>();
  private readonly debounceFrames: number;
  private readonly minReentryDwellMs: number;

  constructor(opts?: { debounceFrames?: number; minReentryDwellMs?: number }) {
    this.debounceFrames = Math.max(1, opts?.debounceFrames ?? 2);
    this.minReentryDwellMs = Math.max(0, opts?.minReentryDwellMs ?? 5000);
  }

  private getState(trackId: string): TrackZoneState {
    let state = this.states.get(trackId);
    if (!state) {
      state = {
        confirmed: new Set(),
        pendingEnter: new Map(),
        pendingExit: new Map(),
        lastExitedAt: new Map(),
        zoneNames: new Map(),
      };
      this.states.set(trackId, state);
    }
    return state;
  }

  update(
    trackId: string,
    point: [number, number],
    zones: Zone[],
    t: number,
  ): DetectorEvent[] {
    const state = this.getState(trackId);
    const events: DetectorEvent[] = [];

    for (const z of zones) {
      state.zoneNames.set(z.id, z.name);
    }

    const hits = zonesAt(point, zones);
    const hitIds = new Set(hits.map((z) => z.id));

    // Process entries
    for (const z of hits) {
      state.pendingExit.delete(z.id);

      if (!state.confirmed.has(z.id)) {
        const count = (state.pendingEnter.get(z.id) ?? 0) + 1;
        state.pendingEnter.set(z.id, count);

        if (count >= this.debounceFrames) {
          state.confirmed.add(z.id);
          state.pendingEnter.delete(z.id);

          const lastExit = state.lastExitedAt.get(z.id);
          const allowReentry =
            lastExit === undefined || t - lastExit >= this.minReentryDwellMs;

          if (allowReentry) {
            events.push({
              type: 'zone_entry',
              trackId,
              t,
              zone: z.name,
            });
          }
        }
      }
    }

    // Clear aborted pending entries
    for (const zid of Array.from(state.pendingEnter.keys())) {
      if (!hitIds.has(zid)) {
        state.pendingEnter.delete(zid);
      }
    }

    // Process exits
    for (const zid of Array.from(state.confirmed)) {
      if (!hitIds.has(zid)) {
        const count = (state.pendingExit.get(zid) ?? 0) + 1;
        state.pendingExit.set(zid, count);

        if (count >= this.debounceFrames) {
          state.confirmed.delete(zid);
          state.pendingExit.delete(zid);
          state.lastExitedAt.set(zid, t);

          events.push({
            type: 'zone_exit',
            trackId,
            t,
            zone: state.zoneNames.get(zid),
          });
        }
      }
    }

    return events;
  }

  getConfirmedZoneIds(trackId: string): string[] {
    const state = this.states.get(trackId);
    return state ? Array.from(state.confirmed) : [];
  }

  getConfirmedZoneNames(trackId: string): string[] {
    const state = this.states.get(trackId);
    if (!state) return [];
    return Array.from(state.confirmed)
      .map((id) => state.zoneNames.get(id))
      .filter((n): n is string => Boolean(n));
  }

  clearTrack(trackId: string): void {
    this.states.delete(trackId);
  }

  reset(): void {
    this.states.clear();
  }
}
