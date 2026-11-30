/**
 * Area occupancy over time (anyone, not a particular person):
 *  - zone_vacant: each whole minute an area stays empty, with a stable
 *    `durationStartedAt` so "unattended for N minutes" rules fire once per vacancy.
 *  - zone_reoccupied: someone is back in an area that was left, with how long it was
 *    left ("counter unattended 10:02–10:15"). For doorways (exit areas) this pairs
 *    leaving the view through the area with coming back through it ("away through the
 *    bathroom door 10:02–10:15").
 *
 * A vacancy that started because the hub only just began watching is still reported by
 * zone_vacant (an area can be unattended from opening time) but never as a "return",
 * because nobody was seen leaving.
 */
import type { Zone } from '@contract/types';
import type { DetectorEvent } from '@/types/app';

/** Brief gaps (boundary jitter, a missed frame) shorter than this are not a vacancy. */
const GRACE_MS = 5_000;

interface AreaState {
  occupied: boolean;
  lastOccupiedAt: number | null;
  /** Monotonic start of the current vacancy. */
  vacantSince: number;
  vacantSinceEpoch: number;
  /** Vacancy began with someone leaving (not with the hub starting up). */
  leftBySomeone: boolean;
  emittedMin: number;
}

export class ZoneOccupancy {
  private areas = new Map<string, AreaState>();
  /** Exit areas someone left the view through: zone -> when (monotonic, epoch). */
  private awayThrough = new Map<string, { t: number; epoch: number; trackId: string }>();

  reset(): void {
    this.areas.clear();
    this.awayThrough.clear();
  }

  /**
   * Call once per frame with the names of areas that currently contain a confirmed person.
   * Doorway (exit) areas are handled through `onPersonLeft` / `onPersonArrived`.
   */
  update(t: number, epochMs: number, zones: Zone[], occupiedNames: Set<string>): DetectorEvent[] {
    const events: DetectorEvent[] = [];
    for (const zone of zones) {
      if (zone.type === 'ignore' || zone.type === 'exit') continue;
      const name = zone.name;
      let st = this.areas.get(name);
      if (!st) {
        st = { occupied: false, lastOccupiedAt: null, vacantSince: t, vacantSinceEpoch: epochMs, leftBySomeone: false, emittedMin: 0 };
        this.areas.set(name, st);
      }
      if (occupiedNames.has(name)) {
        if (!st.occupied) {
          // Back after a real vacancy (not jitter, and someone was seen leaving).
          const awayMs = (st.lastOccupiedAt !== null ? t - st.lastOccupiedAt : 0);
          if (st.leftBySomeone && st.lastOccupiedAt !== null && awayMs > GRACE_MS) {
            events.push({
              type: 'zone_reoccupied', trackId: 'scene', t, detectedAt: epochMs, zone: name,
              awayMs, awaySince: st.vacantSinceEpoch,
            });
          }
        }
        st.occupied = true;
        st.lastOccupiedAt = t;
        continue;
      }
      if (st.occupied) {
        // Just emptied: the vacancy is confirmed once the grace period passes.
        st.occupied = false;
        st.vacantSince = t;
        st.vacantSinceEpoch = epochMs;
        st.leftBySomeone = true;
        st.emittedMin = 0;
      }
      const vacantMs = t - st.vacantSince;
      if (vacantMs <= GRACE_MS) continue;
      const minutes = Math.floor(vacantMs / 60_000);
      if (minutes > st.emittedMin) {
        st.emittedMin = minutes;
        events.push({
          type: 'zone_vacant', trackId: 'scene', t, detectedAt: epochMs, zone: name,
          vacantMin: minutes, durationStartedAt: st.vacantSince,
        });
      }
    }
    return events;
  }

  /** A confirmed person left the camera's view while inside `zone`. */
  onPersonLeft(zone: Zone | undefined, trackId: string, t: number, epochMs: number): void {
    if (zone?.type === 'exit') this.awayThrough.set(zone.name, { t, epoch: epochMs, trackId });
  }

  /** A confirmed person came into view inside `zone`: pairs with an earlier departure. */
  onPersonArrived(zone: Zone | undefined, trackId: string, t: number, epochMs: number): DetectorEvent[] {
    if (zone?.type !== 'exit') return [];
    const left = this.awayThrough.get(zone.name);
    if (!left) return [];
    this.awayThrough.delete(zone.name);
    const awayMs = t - left.t;
    if (awayMs <= GRACE_MS) return [];
    return [{
      type: 'zone_reoccupied', trackId, t, detectedAt: epochMs, zone: zone.name,
      awayMs, awaySince: left.epoch, awayThrough: true,
    }];
  }
}
