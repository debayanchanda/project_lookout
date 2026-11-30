import type { Zone } from '@contract/types';
import type { DetectorEvent, Track } from '@/types/app';
import { zonesAt } from '@/detect/zones';

/** A missing skeleton is uncertainty, not evidence that somebody safely left. */
export class TrackingContinuity {
  private seen = new Map<string, { first: number; last: number; track: Track; reported: boolean }>();
  update(tracks: Track[], now: number, zones: Zone[]): DetectorEvent[] {
    const events: DetectorEvent[] = [];
    for (const track of tracks.filter(t => t.lostForMs === 0)) {
      const prior = this.seen.get(track.id);
      if (prior?.reported) events.push({type:'tracking_restored',trackId:track.id,t:now, detail:'Body landmarks are visible again.'});
      this.seen.set(track.id, { first: prior?.first ?? now, last: now, track, reported: false });
    }
    for (const [id, state] of this.seen) {
      const missing = now - state.last;
      if (missing > 120_000) { this.seen.delete(id); continue; }
      if (state.reported || missing < 2000 || state.last - state.first < 500) continue;
      const [x, y] = state.track.hipCenter;
      const hit = zonesAt([x, y], zones);
      // A side/top boundary or marked doorway is plausible departure. Bottom-edge
      // loss remains ambiguous: a fall can disappear below a camera's field of view.
      if (x < .08 || x > .92 || y < .05 || hit.some(z => ['exit','ignore','bed','sofa'].includes(z.type))) continue;
      state.reported = true;
      events.push({ type: 'tracking_lost', trackId: id, t: now, zone: hit[0]?.name,
        detail: 'Person disappeared away from a visible exit. Requesting an image review; this is not a confirmed fall.' });
    }
    return events;
  }
}
