/**
 * Minute-by-minute duration events for rules:
 *  - zone_dwell: a person has stayed continuously inside an area for N whole minutes.
 *  - posture_hold: a person has held the same posture/stance for N whole minutes.
 * Each stay carries a stable `durationStartedAt`, so rules fire (or count) once per stay.
 */
import type { Posture } from '@contract/types';
import type { DetectorEvent, Stance } from '@/types/app';

/** Brief exits (boundary jitter, a missed frame) shorter than this do not end a stay. */
const GRACE_MS = 3_000;

interface Stay {
  since: number;
  lastSeen: number;
  emittedMin: number;
}

export class DurationTracker {
  private zoneStays = new Map<string, Map<string, Stay>>();
  private postureStays = new Map<string, { label: string; stay: Stay }>();

  clearTrack(trackId: string): void {
    this.zoneStays.delete(trackId);
    this.postureStays.delete(trackId);
  }

  step(
    trackId: string,
    t: number,
    epochMs: number,
    zones: string[],
    posture: Posture,
    stance: Stance | undefined,
  ): DetectorEvent[] {
    const events: DetectorEvent[] = [];
    const stays = this.zoneStays.get(trackId) ?? new Map<string, Stay>();
    this.zoneStays.set(trackId, stays);
    for (const zone of zones) {
      const stay = stays.get(zone) ?? { since: t, lastSeen: t, emittedMin: 0 };
      stay.lastSeen = t;
      stays.set(zone, stay);
      const minutes = Math.floor((t - stay.since) / 60_000);
      if (minutes > stay.emittedMin) {
        stay.emittedMin = minutes;
        events.push({
          type: 'zone_dwell', trackId, t, detectedAt: epochMs, zone, posture,
          ...(stance ? { stance } : {}), dwellMin: minutes, durationStartedAt: stay.since,
        });
      }
    }
    for (const [zone, stay] of stays) {
      if (!zones.includes(zone) && t - stay.lastSeen > GRACE_MS) stays.delete(zone);
    }

    const label = stance ?? posture;
    const held = this.postureStays.get(trackId);
    if (label === 'unclear') return events;
    // Posture is already smoothed by the classifier's vote, so any change starts a new hold.
    if (!held || held.label !== label || t - held.stay.lastSeen > GRACE_MS) {
      this.postureStays.set(trackId, { label, stay: { since: t, lastSeen: t, emittedMin: 0 } });
      return events;
    }
    held.stay.lastSeen = t;
    const minutes = Math.floor((t - held.stay.since) / 60_000);
    if (minutes > held.stay.emittedMin) {
      held.stay.emittedMin = minutes;
      events.push({
        type: 'posture_hold', trackId, t, detectedAt: epochMs, posture,
        ...(stance ? { stance } : {}), ...(zones[0] ? { zone: zones[0] } : {}),
        holdMin: minutes, durationStartedAt: held.stay.since,
      });
    }
    return events;
  }
}
