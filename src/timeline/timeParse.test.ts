import { describe, expect, it } from 'vitest';
import {
  formatHomeDateHeading,
  formatHomeTime,
  formatRollupKey,
  homeWallClockToEpochMs,
  parseTimeRange,
} from './timeParse';

describe('timeParse', () => {
  // Sun 29 Nov 2026 14:30:00 IST (Asia/Kolkata = UTC+05:30 -> 09:00:00 UTC)
  const istNow = Date.UTC(2026, 10, 29, 9, 0, 0);

  it('formats home time in 24-hour HH:MM across timezones including midnight', () => {
    expect(formatHomeTime(istNow, 'Asia/Kolkata')).toBe('14:30');
    expect(formatHomeTime(istNow, 'UTC')).toBe('09:00');
    expect(formatHomeTime(istNow, 'America/Los_Angeles')).toBe('01:00');

    // Exact midnight in Asia/Kolkata: 2026-11-29 00:00 IST = 2026-11-28 18:30 UTC
    const istMidnight = Date.UTC(2026, 10, 28, 18, 30, 0);
    expect(formatHomeTime(istMidnight, 'Asia/Kolkata')).toBe('00:00');
  });

  it('formats home date heading as "Sun 29 Nov"', () => {
    expect(formatHomeDateHeading(istNow, 'Asia/Kolkata')).toBe('Sun 29 Nov');
    expect(formatHomeDateHeading(istNow, 'UTC')).toBe('Sun 29 Nov');
    expect(formatRollupKey(istNow, 'Asia/Kolkata')).toBe('2026112914');
  });

  it('parses morning, afternoon, evening, today, and default', () => {
    const morning = parseTimeRange('Anything unusual this morning?', istNow, 'Asia/Kolkata');
    expect(morning.defaulted).toBe(false);
    expect(formatHomeTime(morning.from, 'Asia/Kolkata')).toBe('06:00');
    expect(formatHomeTime(morning.to, 'Asia/Kolkata')).toBe('12:00');

    const afternoon = parseTimeRange('What happened this afternoon?', istNow, 'Asia/Kolkata');
    expect(afternoon.defaulted).toBe(false);
    expect(formatHomeTime(afternoon.from, 'Asia/Kolkata')).toBe('12:00');
    expect(formatHomeTime(afternoon.to, 'Asia/Kolkata')).toBe('17:00');

    const evening = parseTimeRange('Was she up in the evening?', istNow, 'Asia/Kolkata');
    expect(evening.defaulted).toBe(false);
    expect(formatHomeTime(evening.from, 'Asia/Kolkata')).toBe('17:00');
    expect(formatHomeTime(evening.to, 'Asia/Kolkata')).toBe('22:00');

    const today = parseTimeRange('Did she eat today?', istNow, 'Asia/Kolkata');
    expect(today.defaulted).toBe(false);
    expect(formatHomeTime(today.from, 'Asia/Kolkata')).toBe('00:00');
    expect(formatHomeTime(today.to, 'Asia/Kolkata')).toBe('23:59');

    const defaulted = parseTimeRange('When did she last eat?', istNow, 'Asia/Kolkata');
    expect(defaulted.defaulted).toBe(true);
    expect(defaulted.label).toBe('today');
    expect(formatHomeTime(defaulted.from, 'Asia/Kolkata')).toBe('00:00');
    expect(formatHomeTime(defaulted.to, 'Asia/Kolkata')).toBe('23:59');
  });

  it('parses last night, yesterday, last hour, and explicit clock times (±1h)', () => {
    const lastNight = parseTimeRange('Did she get up last night?', istNow, 'Asia/Kolkata');
    expect(lastNight.defaulted).toBe(false);
    expect(formatHomeDateHeading(lastNight.from, 'Asia/Kolkata')).toBe('Sat 28 Nov');
    expect(formatHomeTime(lastNight.from, 'Asia/Kolkata')).toBe('22:00');
    expect(formatHomeDateHeading(lastNight.to, 'Asia/Kolkata')).toBe('Sun 29 Nov');
    expect(formatHomeTime(lastNight.to, 'Asia/Kolkata')).toBe('07:00');

    const yesterday = parseTimeRange('What did she do yesterday?', istNow, 'Asia/Kolkata');
    expect(yesterday.defaulted).toBe(false);
    expect(formatHomeDateHeading(yesterday.from, 'Asia/Kolkata')).toBe('Sat 28 Nov');
    expect(formatHomeTime(yesterday.from, 'Asia/Kolkata')).toBe('00:00');
    expect(formatHomeTime(yesterday.to, 'Asia/Kolkata')).toBe('23:59');

    const lastHour = parseTimeRange('Where was she in the last hour?', istNow, 'Asia/Kolkata');
    expect(lastHour.defaulted).toBe(false);
    expect(lastHour.to - lastHour.from).toBe(3_600_000);
    expect(formatHomeTime(lastHour.from, 'Asia/Kolkata')).toBe('13:30');
    expect(formatHomeTime(lastHour.to, 'Asia/Kolkata')).toBe('14:30');

    const at3pm = parseTimeRange('What was she doing at 3pm?', istNow, 'Asia/Kolkata');
    expect(at3pm.defaulted).toBe(false);
    expect(formatHomeTime(at3pm.from, 'Asia/Kolkata')).toBe('14:00');
    expect(formatHomeTime(at3pm.to, 'Asia/Kolkata')).toBe('16:00');

    const around1430 = parseTimeRange('Did anyone visit around 14:30?', istNow, 'Asia/Kolkata');
    expect(around1430.defaulted).toBe(false);
    expect(formatHomeTime(around1430.from, 'Asia/Kolkata')).toBe('13:30');
    expect(formatHomeTime(around1430.to, 'Asia/Kolkata')).toBe('15:30');
  });

  it('handles DST transitions accurately in America/Los_Angeles', () => {
    // 2026-03-08 is US spring-forward day (02:00 PST -> 03:00 PDT)
    // 10:00 PDT on 2026-03-08 is 17:00 UTC
    const dstNow = homeWallClockToEpochMs(2026, 3, 8, 10, 0, 0, 'America/Los_Angeles');
    expect(formatHomeTime(dstNow, 'America/Los_Angeles')).toBe('10:00');

    // "last night": Sat 7 Mar 22:00 PST (UTC-8) to Sun 8 Mar 07:00 PDT (UTC-7) -> 8 hours elapsed, not 9!
    const lastNight = parseTimeRange('Anything last night?', dstNow, 'America/Los_Angeles');
    expect(formatHomeDateHeading(lastNight.from, 'America/Los_Angeles')).toBe('Sat 7 Mar');
    expect(formatHomeTime(lastNight.from, 'America/Los_Angeles')).toBe('22:00');
    expect(formatHomeDateHeading(lastNight.to, 'America/Los_Angeles')).toBe('Sun 8 Mar');
    expect(formatHomeTime(lastNight.to, 'America/Los_Angeles')).toBe('07:00');
    expect((lastNight.to - lastNight.from) / 3_600_000).toBe(8);

    // "this morning" on spring-forward day: 06:00 PDT to 12:00 PDT -> 6 hours
    const morning = parseTimeRange('this morning', dstNow, 'America/Los_Angeles');
    expect(formatHomeTime(morning.from, 'America/Los_Angeles')).toBe('06:00');
    expect(formatHomeTime(morning.to, 'America/Los_Angeles')).toBe('12:00');
    expect((morning.to - morning.from) / 3_600_000).toBe(6);
  });
});
