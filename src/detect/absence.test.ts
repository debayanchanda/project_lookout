import { describe, expect, it } from 'vitest';
import { AbsenceTimer } from './absence';

const MIN = 60_000;

function utcEpoch(iso: string): number {
  return Date.parse(iso);
}

describe('AbsenceTimer', () => {
  it('nobody visible for 46 min at 15:00 -> emits one absence event with lastZone', () => {
    const timer = new AbsenceTimer({ defaultDurationMin: 45, timezone: 'UTC' });
    const base = utcEpoch('2026-11-29T15:00:00Z');

    // Someone visible in hallway at 15:00
    expect(timer.onPresence(true, 0, base, { lastZone: 'hallway' })).toEqual([]);

    // Leaves view at t=1000
    expect(timer.onPresence(false, 1000, base + 1000, { lastZone: 'hallway' })).toEqual([]);

    // Still absent 44 min later -> not yet
    expect(timer.onPresence(false, 1000 + 44 * MIN, base + 1000 + 44 * MIN)).toEqual([]);

    // 46 min later -> fires once with lastZone
    const events = timer.onPresence(false, 1000 + 46 * MIN, base + 1000 + 46 * MIN);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('absence');
    expect(events[0].zone).toBe('hallway');
    expect(events[0].absenceMin).toBeGreaterThanOrEqual(45);
    expect(events[0].lastSeenAt).toBe(base);
  });

  it('nobody visible for 46 min at 23:00 (overnight) -> no absence event', () => {
    const timer = new AbsenceTimer({ defaultDurationMin: 45, timezone: 'UTC' });
    const base = utcEpoch('2026-11-29T23:00:00Z');

    timer.onPresence(true, 0, base, { lastZone: 'hallway' });
    timer.onPresence(false, 1000, base + 1000);
    const events = timer.onPresence(false, 1000 + 46 * MIN, base + 1000 + 46 * MIN);
    expect(events).toEqual([]);
  });

  it('front_door exit zone uses 240 min (4 h) threshold', () => {
    const timer = new AbsenceTimer({
      defaultDurationMin: 45,
      frontDoorDurationMin: 240,
      timezone: 'UTC',
    });
    const base = utcEpoch('2026-11-29T10:00:00Z');

    timer.onPresence(true, 0, base, { lastZone: 'doorway', lastExitZone: 'front_door' });
    timer.onPresence(false, 1000, base + 1000, { lastExitZone: 'front_door' });

    // 46 min -> not fired
    expect(timer.onPresence(false, 1000 + 46 * MIN, base + 1000 + 46 * MIN)).toEqual([]);
    // 235 min -> not fired
    expect(timer.onPresence(false, 1000 + 235 * MIN, base + 1000 + 235 * MIN)).toEqual([]);

    // 241 min -> fires
    const events = timer.onPresence(false, 1000 + 241 * MIN, base + 1000 + 241 * MIN);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('absence');
    expect(events[0].absenceMin).toBeGreaterThanOrEqual(240);
  });

  it('person returns at 30 min -> resets timer cleanly', () => {
    const timer = new AbsenceTimer({ defaultDurationMin: 45, timezone: 'UTC' });
    const base = utcEpoch('2026-11-29T14:00:00Z');

    timer.onPresence(true, 0, base, { lastZone: 'kitchen' });
    timer.onPresence(false, 1000, base + 1000);
    expect(timer.onPresence(false, 1000 + 30 * MIN, base + 1000 + 30 * MIN)).toEqual([]);

    // Returns at 30 min
    expect(timer.onPresence(true, 1000 + 30 * MIN + 500, base + 1000 + 30 * MIN + 500)).toEqual([]);

    // Leaves again; 30 min later (total 60 min from start, only 30 min since return) -> no alert
    const leave2 = 1000 + 31 * MIN;
    timer.onPresence(false, leave2, base + leave2);
    expect(timer.onPresence(false, leave2 + 30 * MIN, base + leave2 + 30 * MIN)).toEqual([]);

    // 46 min after second leave -> alerts
    const events = timer.onPresence(false, leave2 + 46 * MIN, base + leave2 + 46 * MIN);
    expect(events).toHaveLength(1);
  });

  it('fires once per absence period even if absence continues', () => {
    const timer = new AbsenceTimer({ defaultDurationMin: 45, timezone: 'UTC' });
    const base = utcEpoch('2026-11-29T12:00:00Z');

    timer.onPresence(true, 0, base, { lastZone: 'kitchen' });
    timer.onPresence(false, 1000, base + 1000);

    const first = timer.onPresence(false, 1000 + 46 * MIN, base + 1000 + 46 * MIN);
    expect(first).toHaveLength(1);

    expect(timer.onPresence(false, 1000 + 60 * MIN, base + 1000 + 60 * MIN)).toEqual([]);
    expect(timer.onPresence(false, 1000 + 120 * MIN, base + 1000 + 120 * MIN)).toEqual([]);
  });

  it('pauses after wentToBed until 07:00 next morning', () => {
    const timer = new AbsenceTimer({ defaultDurationMin: 45, timezone: 'UTC' });
    const t2100 = utcEpoch('2026-11-29T21:00:00Z');

    timer.onPresence(true, 0, t2100, { lastZone: 'bedroom', wentToBed: true });
    timer.onPresence(false, 1000, t2100 + 1000);

    // 21:50 (still before 22:00, but wentToBed paused it) -> none
    expect(timer.onPresence(false, 1000 + 50 * MIN, t2100 + 1000 + 50 * MIN)).toEqual([]);

    // 07:00 next morning -> pause lifts, daytime counting starts now
    const t0700 = utcEpoch('2026-11-30T07:00:00Z');
    const dtToMorning = t0700 - t2100;
    expect(timer.onPresence(false, dtToMorning, t0700)).toEqual([]);

    // 07:46 -> 46 min of unpaused daytime absence -> fires
    const events = timer.onPresence(false, dtToMorning + 46 * MIN, t0700 + 46 * MIN);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('absence');
  });
});
