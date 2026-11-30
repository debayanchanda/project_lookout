/**
 * Deterministic help gesture detector (§6.2).
 * - Hold profile: both wrists (15, 16) visible (> 0.4) above both shoulders (11, 12)
 *   AND above nose (0) continuously for >= helpHoldSec (default 3 s).
 * - Wave profile (stretch): one wrist above its shoulder with >= 3 horizontal
 *   direction reversals within 2 s, sustained for 4 s.
 * - Cooldown: 60 s per track. Never blocked by AI or privacy mode (Rule A).
 */
import type { DetectorEvent, Landmark } from '@/types/app';
import { POSE_LM } from '@/vision/features';

export interface HelpDetectorConfig {
  helpHoldSec?: number;
  cooldownSec?: number;
  enableWave?: boolean;
}

interface WaveHandTracker {
  activeSince: number | null;
  lastX: number | null;
  lastDir: -1 | 0 | 1;
  extremeX: number | null;
  reversalTimes: number[];
}

interface TrackHelpState {
  holdSince: number | null;
  cooldownUntil: number;
  leftWave: WaveHandTracker;
  rightWave: WaveHandTracker;
}

const WRIST_VIS_MIN = 0.4;
const ANCHOR_VIS_MIN = 0.3;
const WAVE_MIN_AMPLITUDE = 0.04;
const WAVE_WINDOW_MS = 2000;
const WAVE_MIN_REVERSALS = 3;
const WAVE_SUSTAIN_MS = 4000;

function createWaveTracker(): WaveHandTracker {
  return {
    activeSince: null,
    lastX: null,
    lastDir: 0,
    extremeX: null,
    reversalTimes: [],
  };
}

function resetWaveTracker(w: WaveHandTracker): void {
  w.activeSince = null;
  w.lastX = null;
  w.lastDir = 0;
  w.extremeX = null;
  w.reversalTimes = [];
}

function updateWaveHand(
  tracker: WaveHandTracker,
  wrist: Landmark | undefined,
  shoulder: Landmark | undefined,
  t: number,
): boolean {
  const raised =
    wrist !== undefined &&
    shoulder !== undefined &&
    wrist.visibility > WRIST_VIS_MIN &&
    shoulder.visibility > ANCHOR_VIS_MIN &&
    wrist.y < shoulder.y;

  if (!raised) {
    resetWaveTracker(tracker);
    return false;
  }

  if (tracker.lastX === null || tracker.extremeX === null) {
    tracker.lastX = wrist.x;
    tracker.extremeX = wrist.x;
    return false;
  }

  const dx = wrist.x - tracker.extremeX;
  if (Math.abs(dx) >= WAVE_MIN_AMPLITUDE) {
    const dir: -1 | 1 = dx > 0 ? 1 : -1;
    if (tracker.lastDir !== 0 && dir !== tracker.lastDir) {
      tracker.reversalTimes.push(t);
    }
    tracker.lastDir = dir;
    tracker.extremeX = wrist.x;
  } else if (
    (tracker.lastDir === 1 && wrist.x > tracker.extremeX) ||
    (tracker.lastDir === -1 && wrist.x < tracker.extremeX)
  ) {
    tracker.extremeX = wrist.x;
  }

  tracker.lastX = wrist.x;

  // Keep only reversals inside sliding 2 s window
  const cutoff = t - WAVE_WINDOW_MS;
  while (tracker.reversalTimes.length > 0 && tracker.reversalTimes[0] < cutoff) {
    tracker.reversalTimes.shift();
  }

  if (tracker.reversalTimes.length >= WAVE_MIN_REVERSALS) {
    if (tracker.activeSince === null) {
      // Anchor start to the first reversal in the active wave burst
      tracker.activeSince = tracker.reversalTimes[0];
    }
    return t - tracker.activeSince >= WAVE_SUSTAIN_MS;
  }

  tracker.activeSince = null;
  return false;
}

export class HelpDetector {
  private readonly helpHoldMs: number;
  private readonly cooldownMs: number;
  private readonly enableWave: boolean;
  private readonly states = new Map<string, TrackHelpState>();

  constructor(cfg?: HelpDetectorConfig) {
    this.helpHoldMs = (cfg?.helpHoldSec ?? 3) * 1000;
    this.cooldownMs = (cfg?.cooldownSec ?? 60) * 1000;
    this.enableWave = cfg?.enableWave ?? true;
  }

  private getState(trackId: string): TrackHelpState {
    let state = this.states.get(trackId);
    if (!state) {
      state = {
        holdSince: null,
        cooldownUntil: -Infinity,
        leftWave: createWaveTracker(),
        rightWave: createWaveTracker(),
      };
      this.states.set(trackId, state);
    }
    return state;
  }

  step(
    trackId: string,
    landmarks: Landmark[],
    t: number,
    zone?: string,
  ): DetectorEvent[] {
    const state = this.getState(trackId);

    if (t < state.cooldownUntil) {
      state.holdSince = null;
      resetWaveTracker(state.leftWave);
      resetWaveTracker(state.rightWave);
      return [];
    }

    const nose = landmarks[POSE_LM.NOSE];
    const ls = landmarks[POSE_LM.LEFT_SHOULDER];
    const rs = landmarks[POSE_LM.RIGHT_SHOULDER];
    const lw = landmarks[POSE_LM.LEFT_WRIST];
    const rw = landmarks[POSE_LM.RIGHT_WRIST];

    // Hold profile: both wrists > 0.4 visibility, above both shoulders AND above nose
    const hasHoldLandmarks =
      lw !== undefined &&
      rw !== undefined &&
      ls !== undefined &&
      rs !== undefined &&
      nose !== undefined &&
      lw.visibility > WRIST_VIS_MIN &&
      rw.visibility > WRIST_VIS_MIN &&
      ls.visibility > ANCHOR_VIS_MIN &&
      rs.visibility > ANCHOR_VIS_MIN &&
      nose.visibility > ANCHOR_VIS_MIN;

    if (hasHoldLandmarks) {
      const topShoulderY = Math.min(ls.y, rs.y);
      const bothHandsUp =
        lw.y < topShoulderY &&
        rw.y < topShoulderY &&
        lw.y < nose.y &&
        rw.y < nose.y;

      if (bothHandsUp) {
        if (state.holdSince === null) {
          state.holdSince = t;
        }
        if (t - state.holdSince >= this.helpHoldMs) {
          state.holdSince = null;
          resetWaveTracker(state.leftWave);
          resetWaveTracker(state.rightWave);
          state.cooldownUntil = t + this.cooldownMs;
          return [
            {
              type: 'help_gesture',
              trackId,
              t,
              zone,
              detail: 'hold',
            },
          ];
        }
      } else {
        state.holdSince = null;
      }
    } else {
      state.holdSince = null;
    }

    // Optional wave profile (stretch)
    if (this.enableWave) {
      const leftWaving = updateWaveHand(state.leftWave, lw, ls, t);
      const rightWaving = updateWaveHand(state.rightWave, rw, rs, t);
      if (leftWaving || rightWaving) {
        state.holdSince = null;
        resetWaveTracker(state.leftWave);
        resetWaveTracker(state.rightWave);
        state.cooldownUntil = t + this.cooldownMs;
        return [
          {
            type: 'help_gesture',
            trackId,
            t,
            zone,
            detail: 'wave',
          },
        ];
      }
    }

    return [];
  }

  clearTrack(trackId: string): void {
    this.states.delete(trackId);
  }

  reset(): void {
    this.states.clear();
  }
}
