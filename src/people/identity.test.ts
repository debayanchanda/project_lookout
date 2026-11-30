import { describe, expect, it } from 'vitest';
import type { RuleClause, RuleSchedule } from '@/types/app';
import { ALL_DAYS } from '@/rules/schedule';
import { validateCompiled } from '@/rules/validate';
import { IdentityBinder } from './identity';

const mom = (trackId: string, t: number) => ({ trackId, personId: 'm', name: 'Mom', t });
const dad = (trackId: string, t: number) => ({ trackId, personId: 'd', name: 'Dad', t });

describe('IdentityBinder', () => {
  it('names a track only after two matches within 30 s', () => {
    const b = new IdentityBinder();
    b.observe(mom('p1', 0));
    expect(b.get('p1')).toBeUndefined();
    b.observe(mom('p1', 40_000)); // too late: starts over
    expect(b.get('p1')).toBeUndefined();
    b.observe(mom('p1', 43_000));
    expect(b.get('p1')?.name).toBe('Mom');
  });

  it('unnames a track when a different face is matched on it', () => {
    const b = new IdentityBinder();
    b.observe(mom('p1', 0)); b.observe(mom('p1', 3000));
    b.observe(dad('p1', 6000));
    expect(b.get('p1')).toBeUndefined();
    b.observe(dad('p1', 9000));
    expect(b.get('p1')?.name).toBe('Dad');
  });

  it('keeps one person on one track, and remembers ended tracks briefly', () => {
    const b = new IdentityBinder();
    b.observe(mom('p1', 0)); b.observe(mom('p1', 3000));
    b.observe(mom('p2', 6000)); b.observe(mom('p2', 9000));
    expect(b.get('p1')).toBeUndefined();
    expect(b.get('p2')?.name).toBe('Mom');
    b.clearTrack('p2', 10_000);
    expect(b.get('p2', 15_000)?.name).toBe('Mom'); // "left" events right after still attribute
    expect(b.get('p2', 25_000)).toBeUndefined();
  });
});

describe('person in rules', () => {
  const ALL: RuleSchedule = { all_day: true, start_hhmm: null, end_hhmm: null, days: [...ALL_DAYS] };
  const clause = (p: Partial<RuleClause>): RuleClause =>
    ({ event_type: 'activity', zone_name: null, schedule: ALL, duration_min: null, visual_question: null, activity_kind: 'eating_or_drinking', ...p });

  it('accepts enrolled names (any case), asks about others, and refuses room-level kinds', () => {
    const out = validateCompiled({
      clauses: [
        clause({ person: 'mom' }),
        clause({ person: 'Grandma' }),
        clause({ event_type: 'absence', duration_min: 30, activity_kind: null, person: 'Mom' }),
      ],
      ambiguities: [], unsupported: [], human_summary: '',
    }, [], ['Mom', 'Dad']);
    expect(out.clauses[0]!.person).toBe('Mom');
    expect(out.ambiguities).toEqual(expect.arrayContaining([
      "Nobody called 'Grandma' is enrolled. Pick: Mom, Dad, or enroll their face first.",
      'This kind of rule watches the room, not one person. Should it apply to anyone instead of Mom?',
    ]));
  });

  it('says so when nobody is enrolled', () => {
    const out = validateCompiled({ clauses: [clause({ person: 'Mom' })], ambiguities: [], unsupported: [], human_summary: '' }, [], []);
    expect(out.ambiguities[0]).toMatch(/^Nobody is enrolled yet/);
  });
});
