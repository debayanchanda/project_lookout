/**
 * Binds a recognized face to the body being tracked, so notes and rules can say "Mom"
 * even while her face is turned away. Faces are matched only every few seconds and
 * only when visible; the body track carries the name in between.
 *
 * Conservative by design:
 *  - A name binds after two matches to the same person within 30 s (one glimpse is not
 *    enough), and only for people a caregiver approved (the matcher already refuses
 *    close calls between two people).
 *  - A match to a different person unbinds the track: it becomes unnamed again until two
 *    consistent matches agree.
 *  - One person is on at most one track at a time.
 *  - Names never grant or suppress anything safety-related; they only label.
 */

export interface IdentityObservation {
  trackId: string;
  personId: string;
  name: string;
  /** Monotonic time of the face match. */
  t: number;
}

export interface BoundIdentity {
  personId: string;
  name: string;
  since: number;
}

const CONFIRM_WINDOW_MS = 30_000;
/** Tracks that just ended keep their name briefly, so "left" events can be attributed. */
const ENDED_GRACE_MS = 10_000;

export class IdentityBinder {
  private bound = new Map<string, BoundIdentity>();
  private candidates = new Map<string, { personId: string; name: string; first: number; count: number }>();
  private ended = new Map<string, BoundIdentity & { endedAt: number }>();

  observe(obs: IdentityObservation): void {
    const current = this.bound.get(obs.trackId);
    if (current) {
      if (current.personId === obs.personId) return;
      // Conflicting face: stop naming this track until matches agree again.
      this.bound.delete(obs.trackId);
      this.candidates.set(obs.trackId, { personId: obs.personId, name: obs.name, first: obs.t, count: 1 });
      return;
    }
    const cand = this.candidates.get(obs.trackId);
    if (!cand || cand.personId !== obs.personId || obs.t - cand.first > CONFIRM_WINDOW_MS) {
      this.candidates.set(obs.trackId, { personId: obs.personId, name: obs.name, first: obs.t, count: 1 });
      return;
    }
    cand.count += 1;
    if (cand.count < 2) return;
    // The same person cannot be on two tracks: the newer, confirmed one wins.
    for (const [trackId, b] of this.bound) if (b.personId === obs.personId) this.bound.delete(trackId);
    this.bound.set(obs.trackId, { personId: obs.personId, name: obs.name, since: obs.t });
    this.candidates.delete(obs.trackId);
  }

  get(trackId: string, now?: number): BoundIdentity | undefined {
    const b = this.bound.get(trackId);
    if (b) return b;
    const e = this.ended.get(trackId);
    return e && (now === undefined || now - e.endedAt <= ENDED_GRACE_MS) ? e : undefined;
  }

  /** Current names by track (for UI labels). */
  all(): Record<string, BoundIdentity> {
    return Object.fromEntries(this.bound);
  }

  clearTrack(trackId: string, now: number): void {
    const b = this.bound.get(trackId);
    if (b) this.ended.set(trackId, { ...b, endedAt: now });
    this.bound.delete(trackId);
    this.candidates.delete(trackId);
    for (const [id, e] of this.ended) if (now - e.endedAt > ENDED_GRACE_MS) this.ended.delete(id);
  }

  reset(): void {
    this.bound.clear();
    this.candidates.clear();
    this.ended.clear();
  }
}
