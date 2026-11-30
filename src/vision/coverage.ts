/**
 * Coverage health computation per spec §5.6:
 *  - privacy active -> "privacy"
 *  - frame age >= 5000 ms -> "offline"
 *  - fps < 8 || meanLuma < 40 || visibility < 0.4 sustained > 10 s -> "limited"
 *  - otherwise -> "monitoring"
 */
import type { CoverageHealth } from '@/types/app';

export const COVERAGE_OFFLINE_AGE_MS = 5000;
export const COVERAGE_MIN_FPS = 8;
export const COVERAGE_MIN_LUMA = 40;
export const COVERAGE_MIN_VISIBILITY = 0.4;
export const COVERAGE_SUSTAINED_MS = 10_000;

export interface CoverageHealthInput {
  fps: number;
  /** Monotonic timestamp (ms) of last processed frame. */
  lastFrameAt: number;
  /** Current monotonic timestamp (ms). */
  now: number;
  meanLuma: number;
  visibility: number;
  privacyActive: boolean;
  /** Optional monotonic timestamp when degraded condition began (for > 10 s sustained check). */
  degradedSince?: number | null;
  /** Optional flag indicating Hub browser tab is hidden. */
  tabHidden?: boolean;
}

function getDegradedReason(input: {
  fps: number;
  meanLuma: number;
  visibility: number;
  tabHidden?: boolean;
}): string | undefined {
  if (input.tabHidden) {
    return 'Browser tab is hidden';
  }
  if (input.fps < COVERAGE_MIN_FPS) {
    return `Low frame rate (${input.fps.toFixed(1)} fps)`;
  }
  if (input.meanLuma < COVERAGE_MIN_LUMA) {
    return 'Low light in room';
  }
  if (input.visibility < COVERAGE_MIN_VISIBILITY) {
    return 'Person partially obscured';
  }
  return undefined;
}

export function computeCoverageHealth(input: CoverageHealthInput): CoverageHealth {
  const { fps, lastFrameAt, now, meanLuma, visibility, privacyActive, degradedSince, tabHidden } =
    input;

  const frameAgeMs =
    lastFrameAt < 0 || !Number.isFinite(lastFrameAt)
      ? Infinity
      : Math.max(0, now - lastFrameAt);

  if (privacyActive) {
    return {
      state: 'privacy',
      fps,
      frameAgeMs,
      meanLuma,
      visibility,
      reason: 'Privacy mode active',
    };
  }

  if (frameAgeMs >= COVERAGE_OFFLINE_AGE_MS) {
    return {
      state: 'offline',
      fps,
      frameAgeMs,
      meanLuma,
      visibility,
      reason: 'No frames received for 5 seconds',
    };
  }

  if (tabHidden) {
    return {
      state: 'limited',
      fps,
      frameAgeMs,
      meanLuma,
      visibility,
      reason: 'Browser tab is hidden',
    };
  }

  const degradedReason = getDegradedReason({ fps, meanLuma, visibility });
  if (degradedReason) {
    const sustained =
      degradedSince === undefined ||
      (degradedSince !== null && now - degradedSince > COVERAGE_SUSTAINED_MS);
    if (sustained) {
      return {
        state: 'limited',
        fps,
        frameAgeMs,
        meanLuma,
        visibility,
        reason: degradedReason,
      };
    }
  }

  return {
    state: 'monitoring',
    fps,
    frameAgeMs,
    meanLuma,
    visibility,
  };
}

/**
 * Stateful coverage monitor that enforces the > 10 s sustained duration
 * before reporting "limited" for fps < 8, meanLuma < 40, or visibility < 0.4.
 */
export class CoverageMonitor {
  private degradedSince: number | null = null;

  evaluate(
    input: Omit<CoverageHealthInput, 'degradedSince'>,
  ): CoverageHealth {
    const isDegraded =
      !input.privacyActive &&
      input.now - input.lastFrameAt < COVERAGE_OFFLINE_AGE_MS &&
      (input.fps < COVERAGE_MIN_FPS ||
        input.meanLuma < COVERAGE_MIN_LUMA ||
        input.visibility < COVERAGE_MIN_VISIBILITY);

    if (isDegraded) {
      if (this.degradedSince === null) {
        this.degradedSince = input.now;
      }
    } else {
      this.degradedSince = null;
    }

    return computeCoverageHealth({
      ...input,
      degradedSince: this.degradedSince,
    });
  }

  reset(): void {
    this.degradedSince = null;
  }
}
