import { describe, expect, it } from 'vitest';
import type { Zone } from '@contract/types';
import type { CompiledRule, DetectorEvent, RuleClause, RuleDoc, RuleSchedule } from '@/types/app';
import { ALL_DAYS, scheduleWindowAt } from './schedule';
import { RuleEngine, type CountUpdate, type RuleCounter } from './engine';
import { resolveAreaName, validateCompiled } from './validate';

const TZ = 'UTC';
// 2026-11-30 00:00 UTC (a Monday)
const MIDNIGHT = Date.UTC(2026, 10, 30, 0, 0, 0);
const at = (hh: number, mm = 0) => MIDNIGHT + (hh * 60 + mm) * 60_000;

const ALL: RuleSchedule = { all_day: true, start_hhmm: null, end_hhmm: null, days: [...ALL_DAYS] };
const win = (start: string, end: string): RuleSchedule => ({ all_day: false, start_hhmm: start, end_hhmm: end, days: [...ALL_DAYS] });

function clause(partial: Partial<RuleClause>): RuleClause {
  return { event_type: 'zone_entry', zone_name: null, schedule: ALL, duration_min: null, visual_question: null, ...partial };
}

function rule(id: string, clauses: RuleClause[], extra: Partial<RuleDoc> = {}): RuleDoc {
  const compiled: CompiledRule = { clauses, ambiguities: [], unsupported: [], human_summary: id };
  return { id, text: id, compiled, state: 'active', cooldownMin: 10, urgent: false, createdBy: 'u', updatedAt: 0, version: 1, ...extra };
}

const ev = (type: DetectorEvent['type'], epoch: number, extra: Partial<DetectorEvent> = {}): DetectorEvent =>
  ({ type, trackId: 'T1', t: epoch, detectedAt: epoch, ...extra });

describe('schedule windows', () => {
  it('finds overnight and all-day window instances', () => {
    const night = scheduleWindowAt(win('22:00', '06:00'), at(2), TZ)!;
    expect(night.start).toBe(at(-2));
    expect(night.end).toBe(at(6));
    expect(scheduleWindowAt(win('22:00', '06:00'), at(12), TZ)).toBeNull();
    const day = scheduleWindowAt(ALL, at(15, 30), TZ)!;
    expect([day.start, day.end]).toEqual([at(0), at(24)]);
  });
});

describe('counting rules', () => {
  const doorCount = (op: NonNullable<RuleClause['count']>['op'], n: number | null, schedule = ALL) =>
    rule('bathroom', [clause({ event_type: 'left_through', zone_name: 'bathroom door', schedule, count: { op, n } })]);

  it('counts visits through a door, ignoring jitter within 20 s, without alerting', () => {
    const updates: CountUpdate[] = [];
    const engine = new RuleEngine({ onCount: u => updates.push(u) });
    const rules = [doorCount('track', null)];
    const times = [at(8), at(8, 0) + 5_000 /* jitter */, at(10), at(13), at(13, 30)];
    const alerts = times.flatMap(t => engine.onEvent(ev('person_left', t, { zone: 'Bathroom Door' }), { rules, tz: TZ, nowEpochMs: t }));
    expect(alerts).toEqual([]);
    expect(updates.map(u => u.counter.count)).toEqual([1, 2, 3, 4]);
    expect(engine.getCounters()[0]).toMatchObject({ count: 4, windowStart: at(0) });
    // Coming back into view through the door is not a visit.
    engine.onEvent(ev('person_arrived', at(14), { zone: 'bathroom door' }), { rules, tz: TZ, nowEpochMs: at(14) });
    expect(engine.getCounters()[0]!.count).toBe(4);
  });

  it('alerts once when the count goes above the threshold, ignoring the alert cooldown for counting', () => {
    const engine = new RuleEngine();
    const rules = [doorCount('more_than', 2, win('22:00', '06:00'))];
    const fired: number[] = [];
    [at(22, 10), at(23), at(23, 30), at(23, 45)].forEach((t, i) => {
      const m = engine.onEvent(ev('person_left', t, { zone: 'bathroom door' }), { rules, tz: TZ, nowEpochMs: t });
      if (m.length) fired.push(i + 1);
    });
    expect(fired).toEqual([3]);
    expect(engine.getCounters()[0]!.count).toBe(4);
  });

  it('starts a new count each window', () => {
    const engine = new RuleEngine();
    const rules = [doorCount('track', null)];
    engine.onEvent(ev('person_left', at(23), { zone: 'bathroom door' }), { rules, tz: TZ, nowEpochMs: at(23) });
    const nextDay = at(24 + 7);
    engine.tick({ rules, tz: TZ, nowEpochMs: nextDay });
    engine.onEvent(ev('person_left', nextDay, { zone: 'bathroom door' }), { rules, tz: TZ, nowEpochMs: nextDay });
    expect(engine.getCounters()[0]).toMatchObject({ count: 1, windowStart: at(24) });
  });

  it('"not by 11:00" alerts at the end of a fully watched window, and never for a partly watched one', () => {
    const rules = [rule('kitchen-by-11', [clause({ event_type: 'zone_entry', zone_name: 'kitchen', schedule: win('05:00', '11:00'), count: { op: 'fewer_than', n: 1 } })])];
    const watched = new RuleEngine();
    for (let t = at(5); t <= at(11, 1); t += 60_000) {
      const due = watched.tick({ rules, tz: TZ, nowEpochMs: t });
      if (t < at(11)) expect(due).toEqual([]);
      else if (t === at(11)) expect(due[0]!.summary).toContain('only 0 by 11:00');
    }
    const lateStart = new RuleEngine();
    lateStart.tick({ rules, tz: TZ, nowEpochMs: at(9) });
    expect(lateStart.tick({ rules, tz: TZ, nowEpochMs: at(11) })).toEqual([]);

    const visited = new RuleEngine();
    visited.tick({ rules, tz: TZ, nowEpochMs: at(5) });
    visited.onEvent(ev('zone_entry', at(8), { zone: 'kitchen' }), { rules, tz: TZ, nowEpochMs: at(8) });
    expect(visited.tick({ rules, tz: TZ, nowEpochMs: at(11) })).toEqual([]);
  });

  it('restores counters from a store after a reload', () => {
    let saved: RuleCounter[] = [];
    const store = { load: () => saved, save: (c: RuleCounter[]) => { saved = JSON.parse(JSON.stringify(c)); } };
    const rules = [doorCount('track', null)];
    const first = new RuleEngine({ store });
    first.onEvent(ev('person_left', at(9), { zone: 'bathroom door' }), { rules, tz: TZ, nowEpochMs: at(9) });
    const second = new RuleEngine({ store });
    second.onEvent(ev('person_left', at(10), { zone: 'bathroom door' }), { rules, tz: TZ, nowEpochMs: at(10) });
    expect(second.getCounters()[0]!.count).toBe(2);
  });
});

describe('time, posture and activity rules', () => {
  it('"went through the bathroom door and not back within 30 min"', () => {
    const rules = [rule('away', [clause({ event_type: 'left_through', zone_name: 'bathroom door', duration_min: 30 })])];
    const engine = new RuleEngine();
    expect(engine.onEvent(ev('person_left', at(9), { zone: 'bathroom door' }), { rules, tz: TZ, nowEpochMs: at(9) })).toEqual([]);
    expect(engine.tick({ rules, tz: TZ, nowEpochMs: at(9, 29) })).toEqual([]);
    const due = engine.tick({ rules, tz: TZ, nowEpochMs: at(9, 30) });
    expect(due[0]!.summary).toContain('not back after 30 min');

    // Coming back in time cancels it.
    const back = new RuleEngine();
    back.onEvent(ev('person_left', at(9), { zone: 'bathroom door' }), { rules, tz: TZ, nowEpochMs: at(9) });
    back.onEvent(ev('person_arrived', at(9, 10), { zone: 'bathroom door' }), { rules, tz: TZ, nowEpochMs: at(9, 10) });
    expect(back.tick({ rules, tz: TZ, nowEpochMs: at(10) })).toEqual([]);
  });

  it('time in an area fires once per stay', () => {
    const rules = [rule('dwell', [clause({ event_type: 'zone_dwell', zone_name: 'kitchen', duration_min: 3 })])];
    const engine = new RuleEngine();
    const fired = [1, 2, 3, 4, 5].flatMap(min => engine.onEvent(
      ev('zone_dwell', at(9, min), { zone: 'kitchen', dwellMin: min, durationStartedAt: 111 }),
      { rules, tz: TZ, nowEpochMs: at(9, min) }));
    expect(fired).toHaveLength(1);
  });

  it('posture rules match stances and durations', () => {
    const lyingSofa = rule('sofa', [clause({ event_type: 'posture', posture: 'lying', zone_name: 'sofa', duration_min: 120 })]);
    const engine = new RuleEngine();
    const hold = (min: number) => ev('posture_hold', at(14, 0) + min * 60_000, { zone: 'sofa', posture: 'lying', holdMin: min, durationStartedAt: 7 });
    expect(engine.onEvent(hold(119), { rules: [lyingSofa], tz: TZ, nowEpochMs: at(16) })).toEqual([]);
    expect(engine.onEvent(hold(120), { rules: [lyingSofa], tz: TZ, nowEpochMs: at(16) })).toHaveLength(1);

    const reclines = rule('recline', [clause({ event_type: 'posture', posture: 'reclining' })]);
    const e2 = new RuleEngine();
    expect(e2.onEvent(ev('posture_change', at(15), { posture: 'sitting', stance: 'reclining' }), { rules: [reclines], tz: TZ, nowEpochMs: at(15) })).toHaveLength(1);
    expect(e2.onEvent(ev('posture_change', at(16), { posture: 'sitting' }), { rules: [reclines], tz: TZ, nowEpochMs: at(16) })).toEqual([]);
  });

  it('activity rules: alert on a phone call; "no eating seen by 13:00"', () => {
    const call = rule('call', [clause({ event_type: 'activity', activity_kind: 'phone_call' })]);
    const engine = new RuleEngine();
    const activity = { kind: 'phone_call' as const, confidence: 'possible' as const, since: 0, evidence: [] };
    expect(engine.onEvent(ev('activity_change', at(10), { activity }), { rules: [call], tz: TZ, nowEpochMs: at(10) })).toHaveLength(1);
    expect(engine.onEvent(ev('activity_change', at(11), { activity: null }), { rules: [call], tz: TZ, nowEpochMs: at(11) })).toEqual([]);

    const lunch = rule('lunch', [clause({ event_type: 'activity', activity_kind: 'eating_or_drinking', schedule: win('06:00', '13:00'), count: { op: 'fewer_than', n: 1 } })]);
    const e2 = new RuleEngine();
    e2.tick({ rules: [lunch], tz: TZ, nowEpochMs: at(6) });
    expect(e2.tick({ rules: [lunch], tz: TZ, nowEpochMs: at(13) })).toHaveLength(1);
  });
});

describe('area names in rules', () => {
  const zones: Zone[] = [
    { id: 'a', name: 'bathroom door', type: 'exit', points: [[0, 0], [1, 0], [1, 1]] },
    { id: 'b', name: 'front door', type: 'exit', points: [[0, 0], [1, 0], [1, 1]] },
    { id: 'c', name: 'Kitchen', type: 'normal', points: [[0, 0], [1, 0], [1, 1]] },
  ];

  it('resolves loose names and lists choices when ambiguous', () => {
    expect(resolveAreaName('bathroom', zones).match).toBe('bathroom door');
    expect(resolveAreaName('the kitchens', zones).match).toBe('Kitchen');
    expect(resolveAreaName('door', zones)).toEqual({ match: null, candidates: ['bathroom door', 'front door'] });
  });

  it('validates the new clause kinds', () => {
    const compiled = validateCompiled({
      clauses: [
        clause({ event_type: 'left_through', zone_name: 'bathroom', count: { op: 'more_than', n: 4 } }),
        clause({ event_type: 'zone_dwell', zone_name: 'door' }),
        clause({ event_type: 'posture', posture: 'Flying' }),
      ],
      ambiguities: [], unsupported: [], human_summary: '',
    }, zones);
    expect(compiled.clauses[0]!.zone_name).toBe('bathroom door');
    expect(compiled.ambiguities).toEqual(expect.arrayContaining([
      "Which area did you mean by 'door': bathroom door or front door?",
      'How many minutes in door should count?',
      expect.stringMatching(/^Which posture/),
    ]));
  });
});
