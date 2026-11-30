import { describe, expect, it } from 'vitest';
import type { Zone } from '@contract/types';
import { ZoneOccupancy } from '@/detect/occupancy';
import type { DetectorEvent, Policy, RuleClause, RuleDoc, RuleSchedule } from '@/types/app';
import { RuleEngine } from './engine';
import { ALL_DAYS } from './schedule';
import { validateCompiled } from './validate';
import { VisualCheckScheduler } from './visualChecks';

const ALL: RuleSchedule = { all_day: true, start_hhmm: null, end_hhmm: null, days: [...ALL_DAYS] };
const COUNTER: Zone = { id: 'c', name: 'cashier counter', type: 'normal', points: [[0, 0], [1, 0], [1, 1]] };
const DOOR: Zone = { id: 'd', name: 'bathroom door', type: 'exit', points: [[0, 0], [1, 0], [1, 1]] };
const POLICY: Policy = { cloudFramesAllowed: false, privacy: false, strictLocal: true, cloudCapReached: false, frameCapReached: false };

const clause = (p: Partial<RuleClause>): RuleClause =>
  ({ event_type: 'person_present', zone_name: null, schedule: ALL, duration_min: null, visual_question: null, ...p });
const rule = (id: string, c: Partial<RuleClause>): RuleDoc => ({
  id, text: id, state: 'active', cooldownMin: 1, urgent: false, createdBy: 'u', updatedAt: 0, version: 1,
  compiled: { clauses: [clause(c)], ambiguities: [], unsupported: [], human_summary: id },
});

describe('ZoneOccupancy', () => {
  it('ignores a few seconds of jitter, then reports minutes vacant and the away span', () => {
    const occ = new ZoneOccupancy();
    const ev: DetectorEvent[] = [];
    const tick = (t: number, inside: boolean) => ev.push(...occ.update(t, 1_000_000 + t, [COUNTER], new Set(inside ? ['cashier counter'] : [])));
    tick(0, true);
    tick(1000, false); tick(3000, true); // 2 s gap: jitter
    expect(ev).toEqual([]);
    for (let t = 4000; t <= 4000 + 150_000; t += 1000) tick(t, false);
    tick(160_000, true);
    expect(ev.filter(e => e.type === 'zone_vacant').map(e => e.vacantMin)).toEqual([1, 2]);
    const back = ev.find(e => e.type === 'zone_reoccupied')!;
    expect(back.awaySince).toBe(1_000_000 + 4000);
    expect(Math.round(back.awayMs! / 1000)).toBe(157);
  });

  it('reports an area empty since startup as vacant, but never as an "away"', () => {
    const occ = new ZoneOccupancy();
    const ev: DetectorEvent[] = [];
    for (let t = 0; t <= 70_000; t += 1000) ev.push(...occ.update(t, t, [COUNTER], new Set()));
    ev.push(...occ.update(71_000, 71_000, [COUNTER], new Set(['cashier counter'])));
    expect(ev.map(e => e.type)).toEqual(['zone_vacant']);
  });

  it('pairs leaving through a doorway with coming back through it', () => {
    const occ = new ZoneOccupancy();
    occ.onPersonLeft(DOOR, 'p1', 0, 5_000);
    expect(occ.onPersonArrived(COUNTER, 'p2', 1000, 6_000)).toEqual([]);
    const [back] = occ.onPersonArrived(DOOR, 'p3', 600_000, 605_000);
    expect(back).toMatchObject({ type: 'zone_reoccupied', zone: 'bathroom door', awayMs: 600_000, awaySince: 5_000, awayThrough: true });
  });
});

describe('VisualCheckScheduler', () => {
  function setup(answers: Array<'yes' | 'no' | 'unclear'>, policy: Partial<Policy> = {}) {
    const emitted: DetectorEvent[] = [];
    let calls = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const sched = new VisualCheckScheduler({
      router: { checkVisualRule: async () => {
        calls += 1; inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return { answer: answers[Math.min(calls - 1, answers.length - 1)]!, reason: '', steps: [] };
      } },
      grabForTarget: async () => ({ base64: 'x', bytes: 1 }),
      getPolicy: () => ({ ...POLICY, ...policy }),
      emit: e => emitted.push(e),
    });
    const rules = [rule('knit', { event_type: 'visual_check', activity_kind: 'knitting', visual_question: 'Is the person knitting?' })];
    const run = async (minutes: number, subjects = [{ trackId: 'p1', zones: [] as string[] }]) => {
      for (let m = 0; m < minutes; m++) {
        sched.step(m * 60_000, m * 60_000, 'UTC', rules, subjects);
        for (let i = 0; i < 5; i++) await Promise.resolve();
      }
    };
    return { sched, emitted, run, calls: () => calls, maxInFlight: () => maxInFlight };
  }

  it('needs two "yes" in a row to start and two "no" to end; "unclear" changes nothing', async () => {
    const s = setup(['yes', 'no', 'yes', 'unclear', 'yes', 'no', 'no']);
    await s.run(7);
    expect(s.emitted.map(e => `${e.visual!.label}:${e.visual!.active}`)).toEqual(['knitting:true', 'knitting:false']);
    expect(s.calls()).toBe(7);
  });

  it('checks about once a minute per person and never runs two checks at once', async () => {
    const s = setup(['no']);
    await s.run(3, [{ trackId: 'p1', zones: [] }, { trackId: 'p2', zones: [] }]);
    expect(s.maxInFlight()).toBe(1);
    expect(s.calls()).toBeLessThanOrEqual(3);
  });

  it('does not look while privacy mode is on', async () => {
    const s = setup(['yes'], { privacy: true });
    await s.run(4);
    expect(s.calls()).toBe(0);
  });
});

describe('engine and validator for the new rule kinds', () => {
  it('matches unattended areas once per vacancy and AI-checked activities by label', () => {
    const engine = new RuleEngine();
    const unattended = rule('u', { event_type: 'zone_empty', zone_name: 'cashier counter', duration_min: 10 });
    const vacant = (min: number) => ({ type: 'zone_vacant' as const, trackId: 'scene', t: min, detectedAt: min * 60_000, zone: 'cashier counter', vacantMin: min, durationStartedAt: 5 });
    const fired = [9, 10, 11, 12].flatMap(m => engine.onEvent(vacant(m), { rules: [unattended], tz: 'UTC', nowEpochMs: m * 60_000 }));
    expect(fired).toHaveLength(1);

    const knit = rule('k', { event_type: 'visual_check', activity_kind: 'knitting', visual_question: 'Is the person knitting?' });
    const seen = (label: string, active: boolean) => ({ type: 'visual_activity' as const, trackId: 'p1', t: 0, detectedAt: 0,
      visual: { label, question: 'q', active, route: 'on_device' as const } });
    expect(engine.onEvent(seen('knitting', true), { rules: [knit], tz: 'UTC', nowEpochMs: 1 })[0]!.visualQuestions).toEqual([]);
    expect(engine.onEvent(seen('reading', true), { rules: [knit], tz: 'UTC', nowEpochMs: 2 * 3_600_000 })).toEqual([]);
    expect(engine.onEvent(seen('knitting', false), { rules: [knit], tz: 'UTC', nowEpochMs: 3 * 3_600_000 })).toEqual([]);
  });

  it('derives a label from the question, asks for missing pieces, and drops refused questions', () => {
    const out = validateCompiled({
      clauses: [
        clause({ event_type: 'visual_check', activity_kind: null, visual_question: 'Is the person watering the plants?' }),
        clause({ event_type: 'zone_empty', zone_name: 'counter' }),
        clause({ event_type: 'visual_check', activity_kind: 'mood', visual_question: 'Does she look sad?' }),
      ],
      ambiguities: [], unsupported: [], human_summary: '',
    }, [COUNTER]);
    expect(out.clauses[0]!.activity_kind).toBe('watering_the_plants');
    expect(out.clauses[1]!.zone_name).toBe('cashier counter');
    expect(out.ambiguities).toContain('After how many minutes with nobody at cashier counter should this alert?');
    expect(out.clauses).toHaveLength(2);
    expect(out.unsupported.join(' ')).toMatch(/health or emotions/);
  });
});
