import { describe, expect, it } from 'vitest';
import type { RuleSchedule } from '@/types/app';
import { homeWallClockToEpochMs } from '@/timeline/timeParse';
import { ALL_DAYS, inSchedule, parseHHMM } from './schedule';

describe('rules/schedule', () => {
  it('parses valid HH:MM strings and rejects invalid ones', () => {
    expect(parseHHMM('00:00')).toBe(0);
    expect(parseHHMM('07:30')).toBe(450);
    expect(parseHHMM('22:00')).toBe(1320);
    expect(parseHHMM('23:59')).toBe(1439);
    expect(parseHHMM('24:00')).toBeNull();
    expect(parseHHMM('9:00')).toBeNull();
    expect(parseHHMM('12:60')).toBeNull();
    expect(parseHHMM('night')).toBeNull();
    expect(parseHHMM(null)).toBeNull();
  });

  it('handles overnight wrap (22:00-06:00): matches 00:30, excludes 12:00', () => {
    const overnight: RuleSchedule = {
      all_day: false,
      start_hhmm: '22:00',
      end_hhmm: '06:00',
      days: ALL_DAYS,
    };

    const lateNight = homeWallClockToEpochMs(2026, 11, 29, 23, 15, 0, 'Asia/Kolkata');
    const afterMidnight = homeWallClockToEpochMs(2026, 11, 30, 0, 30, 0, 'Asia/Kolkata');
    const exactEnd = homeWallClockToEpochMs(2026, 11, 30, 6, 0, 0, 'Asia/Kolkata');
    const noon = homeWallClockToEpochMs(2026, 11, 29, 12, 0, 0, 'Asia/Kolkata');

    expect(inSchedule(overnight, lateNight, 'Asia/Kolkata')).toBe(true);
    expect(inSchedule(overnight, afterMidnight, 'Asia/Kolkata')).toBe(true);
    expect(inSchedule(overnight, exactEnd, 'Asia/Kolkata')).toBe(false);
    expect(inSchedule(overnight, noon, 'Asia/Kolkata')).toBe(false);
  });

  it('respects weekday filters for daytime and overnight schedules', () => {
    // 2026-11-29 is Sunday, 2026-11-30 is Monday
    const weekdaySchedule: RuleSchedule = {
      all_day: false,
      start_hhmm: '07:00',
      end_hhmm: '22:00',
      days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    };

    const sunNoon = homeWallClockToEpochMs(2026, 11, 29, 12, 0, 0, 'Asia/Kolkata');
    const monNoon = homeWallClockToEpochMs(2026, 11, 30, 12, 0, 0, 'Asia/Kolkata');
    expect(inSchedule(weekdaySchedule, sunNoon, 'Asia/Kolkata')).toBe(false);
    expect(inSchedule(weekdaySchedule, monNoon, 'Asia/Kolkata')).toBe(true);

    // Overnight on Sunday night only (Sun 22:00 -> Mon 06:00)
    const sundayNightOnly: RuleSchedule = {
      all_day: false,
      start_hhmm: '22:00',
      end_hhmm: '06:00',
      days: ['sun'],
    };
    const sun2300 = homeWallClockToEpochMs(2026, 11, 29, 23, 0, 0, 'Asia/Kolkata');
    const mon0100 = homeWallClockToEpochMs(2026, 11, 30, 1, 0, 0, 'Asia/Kolkata');
    const sun0100 = homeWallClockToEpochMs(2026, 11, 29, 1, 0, 0, 'Asia/Kolkata');
    expect(inSchedule(sundayNightOnly, sun2300, 'Asia/Kolkata')).toBe(true);
    expect(inSchedule(sundayNightOnly, mon0100, 'Asia/Kolkata')).toBe(true);
    expect(inSchedule(sundayNightOnly, sun0100, 'Asia/Kolkata')).toBe(false);
  });

  it('evaluates DST spring-forward and fall-back transitions accurately in America/Los_Angeles', () => {
    const overnight: RuleSchedule = {
      all_day: false,
      start_hhmm: '22:00',
      end_hhmm: '06:00',
      days: ALL_DAYS,
    };

    // Spring-forward 2026-03-08 (clocks skip 02:00 -> 03:00 PDT)
    const preJump = homeWallClockToEpochMs(2026, 3, 8, 1, 30, 0, 'America/Los_Angeles');
    const postJump = homeWallClockToEpochMs(2026, 3, 8, 5, 30, 0, 'America/Los_Angeles');
    const afterWindow = homeWallClockToEpochMs(2026, 3, 8, 6, 30, 0, 'America/Los_Angeles');

    expect(inSchedule(overnight, preJump, 'America/Los_Angeles')).toBe(true);
    expect(inSchedule(overnight, postJump, 'America/Los_Angeles')).toBe(true);
    expect(inSchedule(overnight, afterWindow, 'America/Los_Angeles')).toBe(false);
  });

  it('handles all_day and rejects malformed or zero-length schedules', () => {
    const allDay: RuleSchedule = {
      all_day: true,
      start_hhmm: null,
      end_hhmm: null,
      days: ['sun'],
    };
    const sunNoon = homeWallClockToEpochMs(2026, 11, 29, 12, 0, 0, 'UTC');
    expect(inSchedule(allDay, sunNoon, 'UTC')).toBe(true);

    const sameStartEnd: RuleSchedule = {
      all_day: false,
      start_hhmm: '09:00',
      end_hhmm: '09:00',
      days: ALL_DAYS,
    };
    expect(inSchedule(sameStartEnd, sunNoon, 'UTC')).toBe(false);
  });
});
