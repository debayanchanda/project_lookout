import { describe, expect, it } from 'vitest';
import type { DetectorEvent, RuleDoc } from '@/types/app';
import { homeWallClockToEpochMs } from '@/timeline/timeParse';
import { ALL_DAYS } from './schedule';
import { BUILT_IN_RULES, RuleEngine, testRuleAgainstEvents } from './engine';

function makeDoorwayNightRule(overrides: Partial<RuleDoc> = {}): RuleDoc {
  return {
    id: 'rule-doorway-night',
    text: 'Alert when someone enters the doorway between 22:00 and 06:00',
    compiled: {
      clauses: [
        {
          event_type: 'zone_entry',
          zone_name: 'doorway',
          schedule: {
            all_day: false,
            start_hhmm: '22:00',
            end_hhmm: '06:00',
            days: ALL_DAYS,
          },
          duration_min: null,
          visual_question: null,
        },
      ],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Alert when someone enters the doorway between 22:00 and 06:00.',
    },
    state: 'active',
    cooldownMin: 10,
    urgent: false,
    createdBy: 'owner-1',
    updatedAt: 0,
    version: 1,
    ...overrides,
  };
}

describe('rules/engine', () => {
  const tz = 'Asia/Kolkata';

  it('exports the 5 built-in safety rules with correct lock flags', () => {
    const ids = BUILT_IN_RULES.map((r) => r.id);
    expect(ids).toEqual([
      'builtin-fall',
      'builtin-help',
      'builtin-hub-offline',
      'builtin-absence',
      'builtin-still',
    ]);
    expect(BUILT_IN_RULES.find((r) => r.id === 'builtin-fall')?.locked).toBe(true);
    expect(BUILT_IN_RULES.find((r) => r.id === 'builtin-help')?.locked).toBe(true);
    expect(BUILT_IN_RULES.find((r) => r.id === 'builtin-hub-offline')?.locked).toBe(true);
    expect(BUILT_IN_RULES.find((r) => r.id === 'builtin-absence')?.locked).toBe(false);
    expect(BUILT_IN_RULES.find((r) => r.id === 'builtin-still')?.locked).toBe(false);
  });

  it('built-in fall and help rules ignore schedules and fire anytime', () => {
    const engine = new RuleEngine();
    // Even if someone tried to attach a restrictive daytime schedule on a built-in fall rule
    const tamperedFall: RuleDoc = {
      ...BUILT_IN_RULES[0]!,
      compiled: {
        ...BUILT_IN_RULES[0]!.compiled,
        clauses: [
          {
            ...BUILT_IN_RULES[0]!.compiled.clauses[0]!,
            schedule: { all_day: false, start_hhmm: '09:00', end_hhmm: '10:00', days: ['mon'] },
          },
        ],
      },
    };

    const at3am = homeWallClockToEpochMs(2026, 11, 29, 3, 0, 0, tz);
    const fallEvent: DetectorEvent = { type: 'possible_fall', trackId: 't1', t: 1000, detectedAt: at3am };
    const matches = engine.onEvent(fallEvent, { rules: [tamperedFall], tz, nowEpochMs: at3am });

    expect(matches).toHaveLength(1);
    expect(matches[0]!.matchedRuleIds).toEqual(['builtin-fall']);
    expect(matches[0]!.urgent).toBe(true);
  });

  it('custom doorway night rule matches 00:30, ignores 12:00, and enforces cooldown', () => {
    const engine = new RuleEngine();
    const rule = makeDoorwayNightRule();

    const noon = homeWallClockToEpochMs(2026, 11, 29, 12, 0, 0, tz);
    const evNoon: DetectorEvent = { type: 'zone_entry', trackId: 't1', t: 1000, zone: 'doorway', detectedAt: noon };
    expect(engine.onEvent(evNoon, { rules: [rule], tz, nowEpochMs: noon })).toEqual([]);

    const night1 = homeWallClockToEpochMs(2026, 11, 30, 0, 30, 0, tz);
    const evNight1: DetectorEvent = { type: 'zone_entry', trackId: 't1', t: 2000, zone: 'doorway', detectedAt: night1 };
    const m1 = engine.onEvent(evNight1, { rules: [rule], tz, nowEpochMs: night1 });
    expect(m1).toHaveLength(1);
    expect(m1[0]!.matchedRuleIds).toEqual(['rule-doorway-night']);

    // Within 10-min cooldown (5 min later) -> suppressed
    const night2 = night1 + 5 * 60_000;
    expect(engine.onEvent({ ...evNight1, detectedAt: night2 }, { rules: [rule], tz, nowEpochMs: night2 })).toEqual([]);

    // After 10-min cooldown (11 min later) -> fires again
    const night3 = night1 + 11 * 60_000;
    const m3 = engine.onEvent({ ...evNight1, detectedAt: night3 }, { rules: [rule], tz, nowEpochMs: night3 });
    expect(m3).toHaveLength(1);
  });

  it('merges overlapping rules matching the same event into ONE RuleMatch (I3)', () => {
    const engine = new RuleEngine();
    const r1 = makeDoorwayNightRule({ id: 'r1', urgent: false });
    const r2 = makeDoorwayNightRule({
      id: 'r2',
      urgent: true,
      compiled: {
        ...r1.compiled,
        clauses: [{ ...r1.compiled.clauses[0]!, visual_question: 'Is the person holding a bag?' }],
      },
    });

    const night = homeWallClockToEpochMs(2026, 11, 30, 1, 15, 0, tz);
    const ev: DetectorEvent = { type: 'zone_entry', trackId: 't1', t: 100, zone: 'doorway', detectedAt: night };
    const matches = engine.onEvent(ev, { rules: [r1, r2], tz, nowEpochMs: night });

    expect(matches).toHaveLength(1);
    expect(matches[0]!.matchedRuleIds).toEqual(['r1', 'r2']);
    expect(matches[0]!.urgent).toBe(true);
    expect(matches[0]!.visualQuestions).toEqual([
      { ruleId: 'r2', question: 'Is the person holding a bag?' },
    ]);
  });

  it('enforces the home-wide cap of 6 info alerts per hour (A5) without blocking urgent alerts', () => {
    const engine = new RuleEngine();
    const baseRule = makeDoorwayNightRule({ cooldownMin: 0, urgent: false });
    const start = homeWallClockToEpochMs(2026, 11, 30, 0, 5, 0, tz);

    for (let i = 0; i < 6; i++) {
      const ts = start + i * 60_000;
      const m = engine.onEvent(
        { type: 'zone_entry', trackId: 't1', t: i, zone: 'doorway', detectedAt: ts },
        { rules: [baseRule], tz, nowEpochMs: ts },
      );
      expect(m).toHaveLength(1);
    }

    // 7th info alert within the same hour is capped
    const ts7 = start + 7 * 60_000;
    expect(
      engine.onEvent(
        { type: 'zone_entry', trackId: 't1', t: 7, zone: 'doorway', detectedAt: ts7 },
        { rules: [baseRule], tz, nowEpochMs: ts7 },
      ),
    ).toEqual([]);

    // Urgent alert is NOT capped by the info cap!
    const urgentMatch = engine.onEvent(
      { type: 'possible_fall', trackId: 't1', t: 8, detectedAt: ts7 },
      { rules: BUILT_IN_RULES, tz, nowEpochMs: ts7 },
    );
    expect(urgentMatch).toHaveLength(1);

    // After 1 hour passes, info alerts work again
    const afterHour = start + 61 * 60_000;
    expect(
      engine.onEvent(
        { type: 'zone_entry', trackId: 't1', t: 9, zone: 'doorway', detectedAt: afterHour },
        { rules: [baseRule], tz, nowEpochMs: afterHour },
      ),
    ).toHaveLength(1);
  });

  it('testRuleAgainstEvents dry-runs a draft rule and formats matched HH:MM times', () => {
    const draftRule = makeDoorwayNightRule({ state: 'draft', cooldownMin: 10 });
    const t1 = homeWallClockToEpochMs(2026, 11, 29, 13, 2, 0, tz); // noon -> excluded
    const t2 = homeWallClockToEpochMs(2026, 11, 29, 22, 15, 0, tz); // matches
    const t3 = homeWallClockToEpochMs(2026, 11, 29, 22, 20, 0, tz); // cooldown -> skipped
    const t4 = homeWallClockToEpochMs(2026, 11, 30, 0, 40, 0, tz); // matches

    const events: DetectorEvent[] = [
      { type: 'zone_entry', trackId: 't1', t: 1, zone: 'doorway', detectedAt: t1 },
      { type: 'zone_entry', trackId: 't1', t: 2, zone: 'doorway', detectedAt: t2 },
      { type: 'zone_entry', trackId: 't1', t: 3, zone: 'doorway', detectedAt: t3 },
      { type: 'zone_entry', trackId: 't1', t: 4, zone: 'doorway', detectedAt: t4 },
    ];

    const res = testRuleAgainstEvents(draftRule, events, tz);
    expect(res).toEqual({ count: 2, times: ['22:15', '00:40'] });
  });
});
