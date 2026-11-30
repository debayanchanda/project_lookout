/**
 * Deterministic "Still too long" detector (§6.5).
 * Low motion (motionEnergy < 0.03) continuously for stillMin (default 120 min)
 * between 07:00 and 22:00 home time, outside bed/ignore zones -> emits still_too_long once.
 */
import type { Zone } from '@contract/types';
import type { DetectorEvent, FeatureSample } from '@/types/app';
import { zonesAt } from '@/detect/zones';

export interface StillDetectorConfig {
  stillMin?: number;
  motionThreshold?: number;
  startHour?: number;
  endHour?: number;
  timezone?: string;
}

interface TrackStillState {
  stillSince: number | null;
  fired: boolean;
  lastObservedMinute?: number;
}

function getLocalHour(epochMs: number, timezone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(epochMs));
    const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '0';
    return Number(hourStr) % 24;
  } catch {
    return new Date(epochMs).getUTCHours();
  }
}

export class StillDetector {
  private readonly stillMs: number;
  private readonly motionThreshold: number;
  private readonly startHour: number;
  private readonly endHour: number;
  private readonly defaultTimezone: string;
  private readonly states = new Map<string, TrackStillState>();

  constructor(cfg?: StillDetectorConfig) {
    this.stillMs = (cfg?.stillMin ?? 120) * 60_000;
    this.motionThreshold = cfg?.motionThreshold ?? 0.03;
    this.startHour = cfg?.startHour ?? 7;
    this.endHour = cfg?.endHour ?? 22;
    this.defaultTimezone = cfg?.timezone ?? 'UTC';
  }

  private getState(trackId: string): TrackStillState {
    let state = this.states.get(trackId);
    if (!state) {
      state = { stillSince: null, fired: false };
      this.states.set(trackId, state);
    }
    return state;
  }

  step(
    trackId: string,
    sample: FeatureSample,
    zones: Zone[],
    epochMs: number,
    opts?: { timezone?: string; observeDuration?: boolean },
  ): DetectorEvent[] {
    const state = this.getState(trackId);
    const hitZones = zonesAt([sample.hipX, sample.hipY], zones);

    // Exclude bed and ignore zones
    if (hitZones.some((z) => z.type === 'bed' || z.type === 'ignore')) {
      state.stillSince = null;
      state.fired = false;
      state.lastObservedMinute = undefined;
      return [];
    }

    // Active only during daytime hours [07:00, 22:00) in home timezone
    const tz = opts?.timezone ?? this.defaultTimezone;
    const hour = getLocalHour(epochMs, tz);
    if (!opts?.observeDuration && (hour < this.startHour || hour >= this.endHour)) {
      state.stillSince = null;
      state.fired = false;
      return [];
    }

    if (sample.motionEnergy < this.motionThreshold) {
      if (state.stillSince === null) {
        state.stillSince = sample.t;
        state.fired = false;
      }

      const elapsedMs = sample.t - state.stillSince;
      const minute = Math.floor(elapsedMs / 60_000);
      if (opts?.observeDuration
        ? minute >= 1 && minute !== state.lastObservedMinute
        : !state.fired && elapsedMs >= this.stillMs) {
        state.lastObservedMinute = minute;
        state.fired = true;
        const zone =
          hitZones.find((z) => z.type === 'sofa')?.name ??
          hitZones.find((z) => z.type === 'normal')?.name ??
          hitZones[0]?.name;

        return [
          {
            type: 'still_too_long',
            trackId,
            t: sample.t,
            detectedAt: epochMs,
            zone,
            stillMin: minute,
            durationStartedAt: state.stillSince,
          },
        ];
      }
    } else {
      state.stillSince = null;
      state.fired = false;
      state.lastObservedMinute = undefined;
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
