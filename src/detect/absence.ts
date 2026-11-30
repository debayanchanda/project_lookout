/**
 * Deterministic Absence Timer (§6.4, Task 20).
 *
 * - Starts timing after 10 s with nobody visible.
 * - Default threshold: 45 min between 07:00 and 22:00 home timezone.
 * - `front_door` exit zone defaults to 240 min (4 h).
 * - Pauses overnight (22:00–07:00) or after `wentToBed` until 07:00.
 * - Fires ONCE per absence period; resets cleanly when someone becomes visible again.
 */
import type { DetectorEvent } from '@/types/app';

const ABSENCE_START_DELAY_MS = 10_000;
const DAY_START_HOUR = 7;
const DAY_END_HOUR = 22;

export interface AbsenceOptions {
  lastZone?: string;
  lastExitZone?: string;
  wentToBed?: boolean;
  timezone?: string;
  defaultDurationMin?: number;
  frontDoorDurationMin?: number;
  exitDurationMin?: Record<string, number>;
  /** Emit minute observations; the rule engine owns schedules and thresholds. */
  observeDuration?: boolean;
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

function isNightHour(hour: number): boolean {
  return hour >= DAY_END_HOUR || hour < DAY_START_HOUR;
}

export class AbsenceTimer {
  private readonly defaultDurationMin: number;
  private readonly frontDoorDurationMin: number;
  private readonly defaultTimezone: string;

  private nobodySince: number | null = null;
  private lastTickT: number | null = null;
  private activeAbsentMs = 0;
  private delayConsumedMs = 0;
  private fired = false;
  private lastObservedMinute = -1;

  private lastSeenAtEpoch: number | null = null;
  private lastZone: string | undefined;
  private lastExitZone: string | undefined;

  private pausedForBed = false;
  private bedMarkedAtEpoch: number | null = null;
  private bedMarkedHour = 0;
  private wasPaused = false;

  constructor(opts?: {
    defaultDurationMin?: number;
    frontDoorDurationMin?: number;
    timezone?: string;
  }) {
    this.defaultDurationMin = opts?.defaultDurationMin ?? 45;
    this.frontDoorDurationMin = opts?.frontDoorDurationMin ?? 240;
    this.defaultTimezone = opts?.timezone ?? 'UTC';
  }

  private resolveThresholdMin(opts?: AbsenceOptions): number {
    const exitZone = this.lastExitZone ?? opts?.lastExitZone;
    if (exitZone) {
      if (opts?.exitDurationMin && opts.exitDurationMin[exitZone] !== undefined) {
        return opts.exitDurationMin[exitZone];
      }
      const normalized = exitZone.toLowerCase().replace(/\s+/g, '_');
      if (normalized === 'front_door') {
        return opts?.frontDoorDurationMin ?? this.frontDoorDurationMin;
      }
    }
    return opts?.defaultDurationMin ?? this.defaultDurationMin;
  }

  private isBedPauseActive(epochMs: number, localHour: number): boolean {
    if (!this.pausedForBed || this.bedMarkedAtEpoch === null) {
      return false;
    }

    // Lift bedtime pause once daytime [07:00, 18:00) arrives after going to bed
    if (epochMs > this.bedMarkedAtEpoch) {
      const elapsedHours = (epochMs - this.bedMarkedAtEpoch) / 3_600_000;
      if (localHour >= DAY_START_HOUR && localHour < 18) {
        if (this.bedMarkedHour >= 18 || this.bedMarkedHour < DAY_START_HOUR || elapsedHours >= 4) {
          this.pausedForBed = false;
          this.bedMarkedAtEpoch = null;
          return false;
        }
      }
    }
    return true;
  }

  onPresence(
    anyoneVisible: boolean,
    t: number,
    epochMs: number,
    opts?: AbsenceOptions,
  ): DetectorEvent[] {
    const tz = opts?.timezone ?? this.defaultTimezone;
    const localHour = getLocalHour(epochMs, tz);

    if (opts?.lastZone !== undefined) {
      this.lastZone = opts.lastZone;
    }
    if (opts?.lastExitZone !== undefined) {
      this.lastExitZone = opts.lastExitZone;
    }
    if (opts?.wentToBed) {
      this.pausedForBed = true;
      this.bedMarkedAtEpoch = epochMs;
      this.bedMarkedHour = localHour;
    }

    if (anyoneVisible) {
      this.nobodySince = null;
      this.lastTickT = t;
      this.activeAbsentMs = 0;
      this.delayConsumedMs = 0;
      this.fired = false;
      this.lastObservedMinute = -1;
      this.wasPaused = false;
      this.lastSeenAtEpoch = epochMs;
      if (!opts?.wentToBed) {
        this.pausedForBed = false;
        this.bedMarkedAtEpoch = null;
      }
      return [];
    }

    const paused = (!opts?.observeDuration && isNightHour(localHour)) || this.isBedPauseActive(epochMs, localHour);

    // Nobody visible
    if (this.nobodySince === null) {
      this.nobodySince = t;
      this.lastTickT = t;
      this.activeAbsentMs = 0;
      this.delayConsumedMs = 0;
      this.fired = false;
      this.wasPaused = paused;
      if (this.lastSeenAtEpoch === null) {
        this.lastSeenAtEpoch = epochMs;
      }
      return [];
    }

    const dt = Math.max(0, t - (this.lastTickT ?? t));
    this.lastTickT = t;

    if (paused) {
      this.wasPaused = true;
      return [];
    }

    // Resuming from overnight or bedtime pause: anchor fresh daytime counting from now
    if (this.wasPaused) {
      this.wasPaused = false;
      return [];
    }

    // Consume initial 10 s nobody-visible debounce first, then accumulate active absence time
    if (this.delayConsumedMs < ABSENCE_START_DELAY_MS) {
      const remainingDelay = ABSENCE_START_DELAY_MS - this.delayConsumedMs;
      if (dt <= remainingDelay) {
        this.delayConsumedMs += dt;
        return [];
      }
      this.delayConsumedMs = ABSENCE_START_DELAY_MS;
      this.activeAbsentMs += dt - remainingDelay;
    } else {
      this.activeAbsentMs += dt;
    }

    if (this.fired && !opts?.observeDuration) {
      return [];
    }

    const thresholdMin = opts?.observeDuration ? 1 : this.resolveThresholdMin(opts);
    const observedMinute = Math.floor(this.activeAbsentMs / 60_000);
    if (this.activeAbsentMs >= thresholdMin * 60_000
        && (!opts?.observeDuration || observedMinute !== this.lastObservedMinute)) {
      this.lastObservedMinute = observedMinute;
      this.fired = true;
      const totalAbsentMin = Math.max(
        thresholdMin,
        Math.floor(this.activeAbsentMs / 60_000),
      );
      return [
        {
          type: 'absence',
          trackId: 'home',
          t,
          detectedAt: epochMs,
          zone: this.lastZone ?? this.lastExitZone,
          lastSeenAt: this.lastSeenAtEpoch ?? epochMs,
          absenceMin: totalAbsentMin,
          durationStartedAt: this.nobodySince,
        },
      ];
    }

    return [];
  }

  isAbsent(): boolean {
    return this.nobodySince !== null && this.delayConsumedMs >= ABSENCE_START_DELAY_MS;
  }

  reset(): void {
    this.nobodySince = null;
    this.lastTickT = null;
    this.activeAbsentMs = 0;
    this.delayConsumedMs = 0;
    this.fired = false;
    this.lastObservedMinute = -1;
    this.lastSeenAtEpoch = null;
    this.lastZone = undefined;
    this.lastExitZone = undefined;
    this.pausedForBed = false;
    this.bedMarkedAtEpoch = null;
    this.bedMarkedHour = 0;
    this.wasPaused = false;
  }
}
