/**
 * Deterministic Tier 1 Fall Detector (§6.1, §19.1 D1-D20, Rule A).
 *
 * State machine per tracked person:
 *   UPRIGHT -> CANDIDATE (fast drop + low) -> EPISODE_OPEN (low >= lowHoldSec)
 *   UPRIGHT -> EPISODE_OPEN (slow floor: low outside bed/sofa/ignore >= slowFloorSec)
 *   EPISODE_OPEN -> no_movement (>= noMoveSec low motion), fall_backstop (>= backstopSec)
 *   EPISODE_OPEN -> fall_resolved (upright >= 5 s) -> COOLDOWN (30 s) -> UPRIGHT
 *
 * Also handles:
 *   - Bed/sofa/ignore zone exclusion
 *   - Orphaned episodes when track lost (60 s retention, inherited by nearby low person within 0.2 * diag)
 *   - Lost sight after sudden drop (D12: fast drop -> lost > 1.5 s -> 60 s without upright return)
 *   - Monotonic tickAt(now) so backstops fire immediately after tab backgrounding (Review Focus #1)
 *   - Strict per-track isolation so a standing bystander never resolves a fallen track (Review Focus #4)
 *   - Posture change events held >= 5 s for NoteWriter (§9.1)
 */
import type { Posture, Zone } from '@contract/types';
import type { AppConfig, DetectorEvent, FeatureSample, Track } from '@/types/app';
import { createEpisodeId } from '@/detect/episodes';
import { zonesAt } from '@/detect/zones';

const FAST_DROP_WINDOW_MS = 1000;
const LOW_FPS_COLLAPSE_WINDOW_MS = 4500;
const LOW_FPS_MIN_DROP_BODYH = 0.28;
const LOST_AFTER_DROP_WINDOW_MS = 2000;
const CANDIDATE_CANCEL_UPRIGHT_MS = 2000;
const RECOVERY_UPRIGHT_MS = 5000;
const REARM_COOLDOWN_MS = 30_000;
const NO_MOVE_ENERGY_THRESHOLD = 0.04;
const TRACK_LOST_THRESHOLD_MS = 1500;
const ORPHAN_TTL_MS = 60_000;
const ORPHAN_INHERIT_RADIUS = 0.2 * Math.SQRT2;
const POSTURE_HOLD_MS = 5000;

type FallPhase = 'UPRIGHT' | 'CANDIDATE' | 'EPISODE_OPEN' | 'COOLDOWN';

interface TrackFallState {
  phase: FallPhase;
  lastSeenAt: number;
  lastPosition: [number, number];
  lastZone?: string;
  lastExcluded: boolean;

  lastFastDropAt: number | null;
  peakHipVy: number;

  lastUprightAt: number | null;
  lastUprightHipY: number;
  lastUprightBodyH: number;

  lastPostureCollapseAt: number | null;
  candidateReason: 'fast_drop' | 'posture_collapse';
  candidateStartedAt: number | null;
  candidateNotLowSince: number | null;

  slowLowSince: number | null;

  episodeId: string | null;
  episodeOpenedAt: number | null;
  episodePoseScore: number;
  uprightSince: number | null;
  noMoveSince: number | null;
  noMoveEmitted: boolean;
  backstopEmitted: boolean;

  cooldownUntil: number | null;

  confirmedPosture: Posture | null;
  pendingPosture: Posture | null;
  pendingPostureSince: number | null;
}

interface OrphanedEpisode {
  episodeId: string;
  originalTrackId: string;
  openedAt: number;
  orphanedAt: number;
  lastPosition: [number, number];
  lastZone?: string;
  poseScore: number;
  noMoveSince: number | null;
  noMoveEmitted: boolean;
  backstopEmitted: boolean;
}

interface LostAfterDropWatch {
  episodeId: string;
  trackId: string;
  lostAt: number;
  lastPosition: [number, number];
  lastZone?: string;
}

export interface OpenEpisodeSnapshot {
  episodeId: string;
  trackId: string;
  openedAt: number;
  orphaned: boolean;
  lastPosition: [number, number];
  zone?: string;
}

function isExcludedZoneList(hitZones: Zone[]): boolean {
  return hitZones.some(
    (z) => z.type === 'bed' || z.type === 'sofa' || z.type === 'ignore',
  );
}

function primaryZoneName(hitZones: Zone[]): string | undefined {
  if (hitZones.length === 0) return undefined;
  return (
    hitZones.find((z) => z.type === 'normal')?.name ??
    hitZones.find((z) => z.type === 'exit')?.name ??
    hitZones[0].name
  );
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function computePoseScore(
  sample: FeatureSample,
  peakHipVy: number,
  fallDropVel: number,
  mode: 'fast_drop' | 'posture_collapse' | 'slow_floor',
): number {
  const torsoScore = clamp01((sample.torsoAngle - 40) / 45);
  const postureBonus =
    (sample.aspect > 1.2 ? 0.1 : 0) +
    (sample.headBelowHips ? 0.08 : 0) +
    (sample.motionEnergy < NO_MOVE_ENERGY_THRESHOLD ? 0.05 : 0);

  if (mode === 'fast_drop') {
    const velScore = clamp01(peakHipVy / Math.max(0.1, fallDropVel * 1.5));
    const raw = 0.42 * velScore + 0.43 * torsoScore + postureBonus + 0.12;
    return Math.round(clamp01(raw) * 100) / 100;
  }

  // A perspective-dependent collapse is weaker evidence than measured impact.
  // Keep it eligible for review without fabricating a downward velocity.
  if (mode === 'posture_collapse') return Math.round(Math.min(0.84, 0.65 + 0.15 * torsoScore + postureBonus) * 100) / 100;

  const raw = 0.55 + 0.25 * torsoScore + postureBonus;
  return Math.round(clamp01(raw) * 100) / 100;
}

export class FallDetector {
  private readonly cfg: AppConfig['detect'];
  private readonly tracks = new Map<string, TrackFallState>();
  private readonly orphans = new Map<string, OrphanedEpisode>();
  private readonly lostAfterDropWatches = new Map<string, LostAfterDropWatch>();

  constructor(cfg: AppConfig['detect']) {
    this.cfg = { ...cfg };
  }

  private createTrackState(
    sample: FeatureSample,
    zone: string | undefined,
    excluded: boolean,
  ): TrackFallState {
    return {
      phase: 'UPRIGHT',
      lastSeenAt: sample.t,
      lastPosition: [sample.hipX, sample.hipY],
      lastZone: zone,
      lastExcluded: excluded,

      lastFastDropAt: null,
      peakHipVy: 0,

      lastUprightAt: !sample.low && sample.torsoAngle <= 35 ? sample.t : null,
      lastUprightHipY: sample.hipY,
      lastUprightBodyH: sample.bodyH,

      lastPostureCollapseAt: null,
      candidateReason: 'fast_drop',
      candidateStartedAt: null,
      candidateNotLowSince: null,

      slowLowSince: null,

      episodeId: null,
      episodeOpenedAt: null,
      episodePoseScore: 0,
      uprightSince: null,
      noMoveSince: null,
      noMoveEmitted: false,
      backstopEmitted: false,

      cooldownUntil: null,

      confirmedPosture: sample.posture !== 'unclear' ? sample.posture : null,
      pendingPosture: null,
      pendingPostureSince: null,
    };
  }

  private findNearbyOrphan(pos: [number, number], now: number): OrphanedEpisode | null {
    let best: OrphanedEpisode | null = null;
    let bestDist = Infinity;
    for (const orphan of this.orphans.values()) {
      if (now - orphan.orphanedAt > ORPHAN_TTL_MS) continue;
      const dist = Math.hypot(
        orphan.lastPosition[0] - pos[0],
        orphan.lastPosition[1] - pos[1],
      );
      if (dist <= ORPHAN_INHERIT_RADIUS && dist < bestDist) {
        bestDist = dist;
        best = orphan;
      }
    }
    return best;
  }

  private clearMatchingLostDropWatches(
    pos: [number, number],
    trackId: string,
    t: number,
  ): void {
    for (const [key, watch] of this.lostAfterDropWatches.entries()) {
      if (t < watch.lostAt) continue;
      const dist = Math.hypot(
        watch.lastPosition[0] - pos[0],
        watch.lastPosition[1] - pos[1],
      );
      if (watch.trackId === trackId || dist <= ORPHAN_INHERIT_RADIUS) {
        this.lostAfterDropWatches.delete(key);
      }
    }
  }

  private handleTrackLost(
    trackId: string,
    state: TrackFallState,
    now: number,
  ): void {
    if (state.phase === 'EPISODE_OPEN' && state.episodeId && state.episodeOpenedAt !== null) {
      if (!this.orphans.has(state.episodeId)) {
        this.orphans.set(state.episodeId, {
          episodeId: state.episodeId,
          originalTrackId: trackId,
          openedAt: state.episodeOpenedAt,
          orphanedAt: now,
          lastPosition: [...state.lastPosition],
          lastZone: state.lastZone,
          poseScore: state.episodePoseScore,
          noMoveSince: state.noMoveSince,
          noMoveEmitted: state.noMoveEmitted,
          backstopEmitted: state.backstopEmitted,
        });
      }
      // Transfer complete; reset track state so backstops are not double-emitted
      state.phase = 'UPRIGHT';
      state.episodeId = null;
      state.episodeOpenedAt = null;
      state.noMoveSince = null;
      state.uprightSince = null;
      state.candidateStartedAt = null;
      state.slowLowSince = null;
      return;
    }

    // D12: Lost sight after sudden drop (fast drop within 2 s before disappearing)
    const hadRecentFastDrop =
      !state.lastExcluded &&
      state.lastFastDropAt !== null &&
      state.lastSeenAt - state.lastFastDropAt <= LOST_AFTER_DROP_WINDOW_MS;

    if (hadRecentFastDrop && !this.lostAfterDropWatches.has(trackId)) {
      this.lostAfterDropWatches.set(trackId, {
        episodeId: createEpisodeId(),
        trackId,
        lostAt: now,
        lastPosition: [...state.lastPosition],
        lastZone: state.lastZone,
      });
      state.lastFastDropAt = null;
      state.lastPostureCollapseAt = null;
      state.candidateStartedAt = null;
      state.phase = 'UPRIGHT';
    }
  }

  private updatePostureChange(
    trackId: string,
    state: TrackFallState,
    sample: FeatureSample,
    zone: string | undefined,
    events: DetectorEvent[],
  ): void {
    if (sample.posture === 'unclear') return;

    if (state.confirmedPosture === null) {
      state.confirmedPosture = sample.posture;
      state.pendingPosture = null;
      state.pendingPostureSince = null;
      return;
    }

    if (sample.posture === state.confirmedPosture) {
      state.pendingPosture = null;
      state.pendingPostureSince = null;
      return;
    }

    if (state.pendingPosture !== sample.posture) {
      state.pendingPosture = sample.posture;
      state.pendingPostureSince = sample.t;
      return;
    }

    if (
      state.pendingPostureSince !== null &&
      sample.t - state.pendingPostureSince >= POSTURE_HOLD_MS
    ) {
      state.confirmedPosture = sample.posture;
      state.pendingPosture = null;
      state.pendingPostureSince = null;
      events.push({
        type: 'posture_change',
        trackId,
        t: sample.t,
        posture: sample.posture,
        zone,
      });
    }
  }

  /**
   * Advances the fall state machine for a single visible track.
   * If `meta.lostForMs > 1500` is supplied, transitions the track to lost/orphaned.
   */
  step(
    trackId: string,
    sample: FeatureSample,
    zones: Zone[],
    meta?: { lostForMs?: number },
  ): DetectorEvent[] {
    const events: DetectorEvent[] = [];
    const hitZones = zonesAt([sample.hipX, sample.hipY], zones);
    const excluded = isExcludedZoneList(hitZones);
    const zone = primaryZoneName(hitZones);

    let state = this.tracks.get(trackId);
    if (!state) {
      state = this.createTrackState(sample, zone, excluded);
      this.tracks.set(trackId, state);
    }

    if (meta?.lostForMs !== undefined && meta.lostForMs > TRACK_LOST_THRESHOLD_MS) {
      this.handleTrackLost(trackId, state, sample.t);
      return this.tickAt(sample.t);
    }

    // Perspective evidence needs a continuous observed hold, not elapsed time
    // across an occlusion or several separate bends.
    if (state.phase === 'CANDIDATE' && state.candidateReason === 'posture_collapse' &&
        (!sample.low || sample.t - state.lastSeenAt > TRACK_LOST_THRESHOLD_MS)) {
      state.phase = 'UPRIGHT';
      state.candidateStartedAt = null;
      state.lastPostureCollapseAt = null;
    }
    state.lastSeenAt = sample.t;
    state.lastPosition = [sample.hipX, sample.hipY];
    state.lastZone = zone;
    state.lastExcluded = excluded;

    // Emit posture_change when a posture shift holds >= 5 s
    this.updatePostureChange(trackId, state, sample, zone, events);

    // If an upright person reappears near a lost-after-drop spot, cancel D12 watch
    if (!sample.low) {
      this.clearMatchingLostDropWatches(state.lastPosition, trackId, sample.t);
    }

    // Handle cooldown transition before checking new drops
    if (state.phase === 'COOLDOWN') {
      if (state.cooldownUntil !== null && sample.t < state.cooldownUntil) {
        return events;
      }
      state.phase = 'UPRIGHT';
      state.cooldownUntil = null;
      state.lastFastDropAt = null;
      state.lastPostureCollapseAt = null;
      state.peakHipVy = 0;
      state.slowLowSince = null;
    }

    // Keep standing evidence when a bed projects behind the person. A later
    // collapse outside that furniture must still be compared to this baseline.
    // Record upright baseline for low-FPS rapid posture-collapse detection (§19.1 D15/D20)
    if (!hitZones.some(z => z.type === "ignore") && !sample.low && sample.torsoAngle <= 35 && sample.visibility >= 0.65) {
      state.lastUprightAt = sample.t;
      state.lastUprightHipY = sample.hipY;
      state.lastUprightBodyH = sample.bodyH;
    }

    // Excluded zones (bed / sofa / ignore) never trigger new candidates or episodes
    if (excluded && state.phase !== 'EPISODE_OPEN') {
      state.lastFastDropAt = null;
      state.lastPostureCollapseAt = null;
      state.peakHipVy = 0;
      state.slowLowSince = null;
      if (state.phase === 'CANDIDATE') {
        state.phase = 'UPRIGHT';
        state.candidateStartedAt = null;
        state.candidateNotLowSince = null;
      }
      return events;
    }


    // Record fast downward hip velocity
    if (!excluded && sample.hipVy > this.cfg.fallDropVel) {
      state.lastFastDropAt = sample.t;
      state.peakHipVy = Math.max(state.peakHipVy, sample.hipVy);
    } else if (
      !excluded &&
      sample.low &&
      sample.torsoAngle >= this.cfg.lowTorsoDeg &&
      state.lastUprightAt !== null &&
      sample.t - state.lastUprightAt <= LOW_FPS_COLLAPSE_WINDOW_MS &&
      sample.hipY - state.lastUprightHipY >=
        LOW_FPS_MIN_DROP_BODYH * Math.max(0.15, state.lastUprightBodyH)
    ) {
      // Rapid upright -> horizontal floor collapse caught across a low-FPS frame gap
      state.lastFastDropAt = sample.t;
      state.peakHipVy = Math.max(state.peakHipVy, this.cfg.fallDropVel * 1.4);
    } else if (
      state.phase === 'UPRIGHT' &&
      state.lastFastDropAt !== null &&
      sample.t - state.lastFastDropAt > FAST_DROP_WINDOW_MS
    ) {
      // Drop window expired without going low
      state.peakHipVy = 0;
    }

    // A fall away from an elevated camera can move hips UP the image. Require
    // recent upright evidence, a substantial projected-height collapse, and
    // a horizontal torso. Walking away alone or a brief bend is insufficient.
    if (!excluded && sample.low && sample.torsoAngle >= 60 &&
        sample.visibility >= 0.65 && state.lastUprightAt !== null &&
        sample.t - state.lastUprightAt <= LOW_FPS_COLLAPSE_WINDOW_MS &&
        state.lastUprightBodyH >= 0.2 &&
        sample.bodyH <= state.lastUprightBodyH * 0.65) {
      state.lastPostureCollapseAt = sample.t;
    }

    if (state.phase === 'UPRIGHT') {
      if (sample.low) {
        // First check if this low person should inherit a recently-orphaned open episode
        const orphan = this.findNearbyOrphan(state.lastPosition, sample.t);
        if (orphan) {
          this.orphans.delete(orphan.episodeId);
          state.phase = 'EPISODE_OPEN';
          state.episodeId = orphan.episodeId;
          state.episodeOpenedAt = orphan.openedAt;
          state.episodePoseScore = orphan.poseScore;
          state.noMoveSince = orphan.noMoveSince;
          state.noMoveEmitted = orphan.noMoveEmitted;
          state.backstopEmitted = orphan.backstopEmitted;
          state.uprightSince = null;
          state.slowLowSince = null;
          this.clearMatchingLostDropWatches(state.lastPosition, trackId, sample.t);
          // Immediately evaluate backstops in case the inherited episode is overdue
          this.checkEpisodeBackstops(trackId, state, sample, zone, events);
          return events;
        }

        // Fast-drop path: rapid drop within last 1 s + becomes low -> CANDIDATE
        if (
          (state.lastFastDropAt !== null && sample.t - state.lastFastDropAt <= FAST_DROP_WINDOW_MS) ||
          (state.lastPostureCollapseAt !== null && sample.t - state.lastPostureCollapseAt <= FAST_DROP_WINDOW_MS)
        ) {
          state.candidateReason = state.lastFastDropAt !== null && sample.t - state.lastFastDropAt <= FAST_DROP_WINDOW_MS ? 'fast_drop' : 'posture_collapse';
          state.phase = 'CANDIDATE';
          state.candidateStartedAt = sample.t;
          state.candidateNotLowSince = null;
          state.slowLowSince = null;
          return events;
        }

        // Slow floor path: continuously low outside bed/sofa/ignore >= slowFloorSec (60 s)
        if (state.slowLowSince === null) {
          state.slowLowSince = sample.t;
        } else if (sample.t - state.slowLowSince >= this.cfg.slowFloorSec * 1000) {
          const episodeId = createEpisodeId();
          const poseScore = computePoseScore(
            sample,
            state.peakHipVy,
            this.cfg.fallDropVel,
            'slow_floor',
          );
          state.phase = 'EPISODE_OPEN';
          state.episodeId = episodeId;
          state.episodeOpenedAt = sample.t;
          state.episodePoseScore = poseScore;
          state.uprightSince = null;
          state.noMoveSince =
            sample.motionEnergy < NO_MOVE_ENERGY_THRESHOLD ? sample.t : null;
          state.noMoveEmitted = false;
          state.backstopEmitted = false;
          state.slowLowSince = null;

          events.push({
            type: 'possible_fall',
            trackId,
            episodeId,
            t: sample.t,
            poseScore,
            zone,
            detail: 'slow_floor',
          });
        }
      } else {
        state.slowLowSince = null;
      }
      return events;
    }

    if (state.phase === 'CANDIDATE') {
      if (sample.low) {
        state.candidateNotLowSince = null;

        // If an orphaned episode already exists nearby, inherit instead of opening a duplicate
        const orphan = this.findNearbyOrphan(state.lastPosition, sample.t);
        if (orphan) {
          this.orphans.delete(orphan.episodeId);
          state.phase = 'EPISODE_OPEN';
          state.episodeId = orphan.episodeId;
          state.episodeOpenedAt = orphan.openedAt;
          state.episodePoseScore = orphan.poseScore;
          state.noMoveSince = orphan.noMoveSince;
          state.noMoveEmitted = orphan.noMoveEmitted;
          state.backstopEmitted = orphan.backstopEmitted;
          state.candidateStartedAt = null;
          state.uprightSince = null;
          this.checkEpisodeBackstops(trackId, state, sample, zone, events);
          return events;
        }

        if (
          state.candidateStartedAt !== null &&
          sample.t - state.candidateStartedAt >= this.cfg.lowHoldSec * 1000
        ) {
          const episodeId = createEpisodeId();
          const poseScore = computePoseScore(
            sample,
            state.peakHipVy,
            this.cfg.fallDropVel,
            state.candidateReason,
          );

          state.phase = 'EPISODE_OPEN';
          state.episodeId = episodeId;
          state.episodeOpenedAt = sample.t;
          state.episodePoseScore = poseScore;
          state.candidateStartedAt = null;
          state.candidateNotLowSince = null;
          state.uprightSince = null;
          state.noMoveSince =
            sample.motionEnergy < NO_MOVE_ENERGY_THRESHOLD ? sample.t : null;
          state.noMoveEmitted = false;
          state.backstopEmitted = false;

          events.push({
            type: 'possible_fall',
            trackId,
            episodeId,
            t: sample.t,
            poseScore,
            zone,
            detail: state.candidateReason,
          });
        }
      } else {
        if (state.candidateNotLowSince === null) {
          state.candidateNotLowSince = sample.t;
        } else if (sample.t - state.candidateNotLowSince >= CANDIDATE_CANCEL_UPRIGHT_MS) {
          state.phase = 'UPRIGHT';
          state.candidateStartedAt = null;
          state.candidateNotLowSince = null;
          state.lastFastDropAt = null;
          state.lastPostureCollapseAt = null;
          state.peakHipVy = 0;
        }
      }
      return events;
    }

    if (state.phase === 'EPISODE_OPEN') {
      if (!sample.low) {
        state.noMoveSince = null;
        if (state.uprightSince === null) {
          state.uprightSince = sample.t;
        } else if (sample.t - state.uprightSince >= RECOVERY_UPRIGHT_MS) {
          const resolvedEpisodeId = state.episodeId!;
          events.push({
            type: 'fall_resolved',
            trackId,
            episodeId: resolvedEpisodeId,
            t: sample.t,
            zone,
          });
          state.phase = 'COOLDOWN';
          state.cooldownUntil = sample.t + REARM_COOLDOWN_MS;
          state.episodeId = null;
          state.episodeOpenedAt = null;
          state.episodePoseScore = 0;
          state.uprightSince = null;
          state.noMoveSince = null;
          state.noMoveEmitted = false;
          state.backstopEmitted = false;
          state.lastFastDropAt = null;
          state.lastPostureCollapseAt = null;
          state.peakHipVy = 0;
        }
        return events;
      }

      // Still low -> reset upright recovery timer and check Rule A backstops
      state.uprightSince = null;
      this.checkEpisodeBackstops(trackId, state, sample, zone, events);
    }

    return events;
  }

  private checkEpisodeBackstops(
    trackId: string,
    state: TrackFallState,
    sample: FeatureSample,
    zone: string | undefined,
    events: DetectorEvent[],
  ): void {
    if (state.phase !== 'EPISODE_OPEN' || !state.episodeId || state.episodeOpenedAt === null) {
      return;
    }

    // No movement backstop (motionEnergy < 0.04 continuously for >= noMoveSec)
    if (sample.motionEnergy < NO_MOVE_ENERGY_THRESHOLD) {
      if (state.noMoveSince === null) {
        state.noMoveSince = sample.t;
      } else if (
        !state.noMoveEmitted &&
        sample.t - state.noMoveSince >= this.cfg.noMoveSec * 1000
      ) {
        state.noMoveEmitted = true;
        events.push({
          type: 'no_movement',
          trackId,
          episodeId: state.episodeId,
          t: sample.t,
          poseScore: state.episodePoseScore,
          zone,
        });
      }
    } else {
      state.noMoveSince = null;
    }

    // 2-minute fall backstop (still low >= backstopSec)
    if (
      !state.backstopEmitted &&
      sample.t - state.episodeOpenedAt >= this.cfg.backstopSec * 1000
    ) {
      state.backstopEmitted = true;
      events.push({
        type: 'fall_backstop',
        trackId,
        episodeId: state.episodeId,
        t: sample.t,
        poseScore: state.episodePoseScore,
        zone,
      });
    }
  }

  /**
   * Reconciles lost/removed tracks from Tracker.update() with active fall states:
   *  - Orphans open episodes when tracks are lost > 1.5 s
   *  - Arms lost-sight-after-drop (D12) watches when a fast-dropping track disappears
   *  - Advances overdue backstop timers via tickAt(now)
   */
  stepLostTracks(activeTracks: Track[], now: number, _zones: Zone[]): DetectorEvent[] {
    const visibleIds = new Set<string>();
    const explicitlyLostIds = new Set<string>();

    for (const track of activeTracks) {
      if (track.lostForMs === 0) {
        visibleIds.add(track.id);
      } else if (track.lostForMs > TRACK_LOST_THRESHOLD_MS) {
        explicitlyLostIds.add(track.id);
      }
    }

    for (const [trackId, state] of this.tracks.entries()) {
      if (visibleIds.has(trackId)) continue;

      const missingMs = now - state.lastSeenAt;
      if (explicitlyLostIds.has(trackId) || missingMs > TRACK_LOST_THRESHOLD_MS) {
        this.handleTrackLost(trackId, state, now);
      }

      if (missingMs > 5000 && state.phase === 'UPRIGHT') {
        this.tracks.delete(trackId);
      }
    }

    return this.tickAt(now);
  }

  /**
   * Advances time-based Rule A backstops using monotonic `now`.
   * Must be called when a hidden Hub tab becomes visible again so overdue backstops
   * fire immediately without waiting for new pose frames (Review Focus #1).
   */
  tickAt(now: number): DetectorEvent[] {
    const events: DetectorEvent[] = [];

    // 1. Check active track open episodes
    for (const [trackId, state] of this.tracks.entries()) {
      if (state.phase !== 'EPISODE_OPEN' || !state.episodeId || state.episodeOpenedAt === null) {
        continue;
      }

      if (
        !state.noMoveEmitted &&
        state.noMoveSince !== null &&
        now - state.noMoveSince >= this.cfg.noMoveSec * 1000
      ) {
        state.noMoveEmitted = true;
        events.push({
          type: 'no_movement',
          trackId,
          episodeId: state.episodeId,
          t: now,
          poseScore: state.episodePoseScore,
          zone: state.lastZone,
        });
      }

      if (
        !state.backstopEmitted &&
        now - state.episodeOpenedAt >= this.cfg.backstopSec * 1000
      ) {
        state.backstopEmitted = true;
        events.push({
          type: 'fall_backstop',
          trackId,
          episodeId: state.episodeId,
          t: now,
          poseScore: state.episodePoseScore,
          zone: state.lastZone,
        });
      }
    }

    // 2. Check orphaned episodes (keep open 60 s; fire overdue backstops before expiry)
    for (const [episodeId, orphan] of this.orphans.entries()) {
      if (
        !orphan.noMoveEmitted &&
        orphan.noMoveSince !== null &&
        now - orphan.noMoveSince >= this.cfg.noMoveSec * 1000
      ) {
        orphan.noMoveEmitted = true;
        events.push({
          type: 'no_movement',
          trackId: orphan.originalTrackId,
          episodeId,
          t: now,
          poseScore: orphan.poseScore,
          zone: orphan.lastZone,
        });
      }

      if (
        !orphan.backstopEmitted &&
        now - orphan.openedAt >= this.cfg.backstopSec * 1000
      ) {
        orphan.backstopEmitted = true;
        events.push({
          type: 'fall_backstop',
          trackId: orphan.originalTrackId,
          episodeId,
          t: now,
          poseScore: orphan.poseScore,
          zone: orphan.lastZone,
        });
      }

      if (now - orphan.orphanedAt > ORPHAN_TTL_MS) {
        this.orphans.delete(episodeId);
      }
    }

    // 3. Check lost-sight-after-drop watches (D12: 60 s without upright return)
    for (const [trackId, watch] of this.lostAfterDropWatches.entries()) {
      if (now - watch.lostAt >= ORPHAN_TTL_MS) {
        this.lostAfterDropWatches.delete(trackId);
        events.push({
          type: 'lost_sight_after_drop',
          trackId: watch.trackId,
          episodeId: watch.episodeId,
          t: now,
          poseScore: 0.85,
          zone: watch.lastZone,
          detail: 'lost_sight_after_drop',
        });
      }
    }

    return events;
  }

  getOpenEpisodes(): OpenEpisodeSnapshot[] {
    const out: OpenEpisodeSnapshot[] = [];
    for (const [trackId, state] of this.tracks.entries()) {
      if (state.phase === 'EPISODE_OPEN' && state.episodeId && state.episodeOpenedAt !== null) {
        out.push({
          episodeId: state.episodeId,
          trackId,
          openedAt: state.episodeOpenedAt,
          orphaned: false,
          lastPosition: [...state.lastPosition],
          zone: state.lastZone,
        });
      }
    }
    for (const orphan of this.orphans.values()) {
      out.push({
        episodeId: orphan.episodeId,
        trackId: orphan.originalTrackId,
        openedAt: orphan.openedAt,
        orphaned: true,
        lastPosition: [...orphan.lastPosition],
        zone: orphan.lastZone,
      });
    }
    return out;
  }

  reset(): void {
    this.tracks.clear();
    this.orphans.clear();
    this.lostAfterDropWatches.clear();
  }
}
