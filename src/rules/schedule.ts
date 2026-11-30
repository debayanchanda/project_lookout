/**
 * Timezone-aware, DST-safe schedule evaluation for Lookout plain-English rules (§9.2, §13).
 */
import type { DayOfWeek, RuleSchedule } from '@/types/app';
import { getHomeDateParts } from '@/timeline/timeParse';

export const ALL_DAYS: DayOfWeek[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const WEEKDAY_MAP: Record<string, DayOfWeek> = {
  mon: 'mon',
  tue: 'tue',
  wed: 'wed',
  thu: 'thu',
  fri: 'fri',
  sat: 'sat',
  sun: 'sun',
};

const PREV_DAY: Record<DayOfWeek, DayOfWeek> = {
  mon: 'sun',
  tue: 'mon',
  wed: 'tue',
  thu: 'wed',
  fri: 'thu',
  sat: 'fri',
  sun: 'sat',
};

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * Parses a strict 24-hour `"HH:MM"` string into minutes since midnight (`0..1439`).
 * Returns `null` if invalid.
 */
export function parseHHMM(hhmm: string | null | undefined): number | null {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const trimmed = hhmm.trim();
  const match = HHMM_RE.exec(trimmed);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours * 60 + minutes;
}

/**
 * Resolves the lowercase 3-letter weekday (`mon`..`sun`) for `epochMs` in IANA `tz`.
 */
export function getHomeDayOfWeek(epochMs: number, tz: string): DayOfWeek {
  const parts = getHomeDateParts(epochMs, tz);
  const key = parts.weekday.slice(0, 3).toLowerCase();
  return WEEKDAY_MAP[key] ?? 'mon';
}

/**
 * Returns true if `epochMs` falls within `schedule` evaluated in the home's IANA time zone `tz`.
 *
 * Handles:
 *  - `all_day: true`
 *  - Daytime windows (`07:00`–`22:00`, start <= now < end)
 *  - Overnight wrap windows (`22:00`–`06:00`, matches `22:00`..`23:59` on matching day AND `00:00`..`05:59` when previous day matched)
 *  - DST transitions (evaluated in wall-clock home time via `Intl`)
 */
export function inSchedule(schedule: RuleSchedule, epochMs: number, tz: string): boolean {
  const parts = getHomeDateParts(epochMs, tz);
  const day = getHomeDayOfWeek(epochMs, tz);
  const days = schedule.days ?? [];
  const dayMatches = (d: DayOfWeek) => days.length === 0 || days.includes(d);

  if (schedule.all_day) {
    return dayMatches(day);
  }

  const start = parseHHMM(schedule.start_hhmm);
  const end = parseHHMM(schedule.end_hhmm);
  if (start === null || end === null || start === end) {
    return false;
  }

  const nowMin = parts.hour * 60 + parts.minute;

  if (start < end) {
    // Same-day window [start, end)
    return dayMatches(day) && nowMin >= start && nowMin < end;
  }

  // Overnight wrap window (e.g. 22:00 -> 06:00)
  if (nowMin >= start) {
    return dayMatches(day);
  }
  if (nowMin < end) {
    return dayMatches(PREV_DAY[day]);
  }
  return false;
}

export interface ScheduleWindow {
  /** Epoch ms when this window instance started (home wall time). */
  start: number;
  /** Epoch ms when it ends (exclusive). */
  end: number;
  /** Stable id for the window instance. */
  key: string;
}

/**
 * The schedule window instance containing `epochMs` (all-day schedules use the home's
 * calendar day), or null when outside the schedule. Wall-clock arithmetic: a window that
 * spans a DST change is off by that hour, which only shifts when it is evaluated.
 */
export function scheduleWindowAt(schedule: RuleSchedule, epochMs: number, tz: string): ScheduleWindow | null {
  if (!inSchedule(schedule, epochMs, tz)) return null;
  const parts = getHomeDateParts(epochMs, tz);
  const nowMin = parts.hour * 60 + parts.minute;
  const msIntoMinute = epochMs % 60_000;
  let startMin = 0;
  let lengthMin = 1440;
  if (!schedule.all_day) {
    startMin = parseHHMM(schedule.start_hhmm)!;
    const endMin = parseHHMM(schedule.end_hhmm)!;
    lengthMin = (endMin - startMin + 1440) % 1440;
  }
  const minutesSinceStart = (nowMin - startMin + 1440) % 1440;
  const start = epochMs - msIntoMinute - minutesSinceStart * 60_000;
  return { start, end: start + lengthMin * 60_000, key: String(start) };
}
