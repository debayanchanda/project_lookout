import { describe, expect, it, vi } from 'vitest';
import type { Zone } from '@contract/types';
import type { CompiledRule, RuleClause } from '@/types/app';
import { ALL_DAYS } from './schedule';
import { validateCompiled } from './validate';
import { compileRule } from './compile';

const ZONES: Zone[] = [
  { id: 'z1', name: 'kitchen', type: 'normal', points: [[0, 0], [0.4, 0], [0.4, 0.5], [0, 0.5]] },
  { id: 'z2', name: 'doorway', type: 'normal', points: [[0.8, 0], [1, 0], [1, 0.5], [0.8, 0.5]] },
];

function makeClause(overrides: Partial<RuleClause> = {}): RuleClause {
  return {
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
    ...overrides,
  };
}

describe('rules/validate', () => {
  it('accepts a valid rule and normalizes zone name case', () => {
    const compiled: CompiledRule = {
      clauses: [makeClause({ zone_name: 'Doorway' })],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Alert when someone enters the doorway between 22:00 and 06:00.',
    };

    const result = validateCompiled(compiled, ZONES);
    expect(result.ambiguities).toEqual([]);
    expect(result.unsupported).toEqual([]);
    expect(result.clauses[0]!.zone_name).toBe('doorway');
  });

  it('adds an ambiguity listing available zones when zone_name does not exist', () => {
    const compiled: CompiledRule = {
      clauses: [makeClause({ zone_name: 'porch' })],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Alert at the porch.',
    };

    const result = validateCompiled(compiled, ZONES);
    expect(result.ambiguities).toContain(
      "No zone called 'porch'. Draw it or pick: kitchen, doorway.",
    );
  });

  it('flags invalid schedules and start == end as ambiguities', () => {
    const sameTimes: CompiledRule = {
      clauses: [
        makeClause({
          schedule: { all_day: false, start_hhmm: '10:00', end_hhmm: '10:00', days: ALL_DAYS },
        }),
      ],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Bad schedule',
    };
    expect(validateCompiled(sameTimes, ZONES).ambiguities.length).toBeGreaterThan(0);

    const badFormat: CompiledRule = {
      clauses: [
        makeClause({
          schedule: { all_day: false, start_hhmm: 'night', end_hhmm: '06:00', days: ALL_DAYS },
        }),
      ],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Unparseable schedule',
    };
    expect(validateCompiled(badFormat, ZONES).ambiguities.length).toBeGreaterThan(0);
  });

  it('requires duration_min within [5, 720] for absence and still_too_long', () => {
    const missing: CompiledRule = {
      clauses: [makeClause({ event_type: 'absence', zone_name: null, duration_min: null })],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Absence',
    };
    expect(validateCompiled(missing, ZONES).ambiguities.length).toBeGreaterThan(0);

    const tooShort: CompiledRule = {
      clauses: [makeClause({ event_type: 'still_too_long', zone_name: null, duration_min: 2 })],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Too short',
    };
    expect(validateCompiled(tooShort, ZONES).ambiguities.length).toBeGreaterThan(0);

    const tooLong: CompiledRule = {
      clauses: [makeClause({ event_type: 'absence', zone_name: null, duration_min: 800 })],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Too long',
    };
    expect(validateCompiled(tooLong, ZONES).ambiguities.length).toBeGreaterThan(0);

    const ok: CompiledRule = {
      clauses: [makeClause({ event_type: 'absence', zone_name: null, duration_min: 45 })],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Absence 45 min',
    };
    expect(validateCompiled(ok, ZONES).ambiguities).toEqual([]);
  });

  it('rejects disallowed visual questions (identity, medication, audio, health) and nulls them', () => {
    const disallowedInputs = [
      'Is it Mum at the door?',
      'Who is standing in the kitchen?',
      'Did she take her pills?',
      'Is the person shouting for help?',
      'Does she look depressed?',
    ];

    for (const q of disallowedInputs) {
      const compiled: CompiledRule = {
        clauses: [makeClause({ visual_question: q })],
        ambiguities: [],
        unsupported: [],
        human_summary: 'Check',
      };
      const result = validateCompiled(compiled, ZONES);
      expect(result.clauses[0]!.visual_question).toBeNull();
      expect(result.unsupported.length).toBeGreaterThan(0);
    }
  });

  it('allows valid yes/no visual questions <= 120 chars and flags overly long ones', () => {
    const good: CompiledRule = {
      clauses: [makeClause({ visual_question: 'Is the person holding a large box near the door?' })],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Box check',
    };
    const goodRes = validateCompiled(good, ZONES);
    expect(goodRes.ambiguities).toEqual([]);
    expect(goodRes.unsupported).toEqual([]);
    expect(goodRes.clauses[0]!.visual_question).toBe('Is the person holding a large box near the door?');

    const longQ = 'Is the person '.repeat(12) + '?';
    const longRes = validateCompiled(
      { clauses: [makeClause({ visual_question: longQ })], ambiguities: [], unsupported: [], human_summary: '' },
      ZONES,
    );
    expect(longRes.ambiguities.length).toBeGreaterThan(0);
  });

  it('flags rules with more than 3 clauses', () => {
    const compiled: CompiledRule = {
      clauses: [makeClause(), makeClause(), makeClause(), makeClause()],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Too many clauses',
    };
    const result = validateCompiled(compiled, ZONES);
    expect(result.ambiguities.some((a) => a.toLowerCase().includes('split'))).toBe(true);
  });
});

describe('rules/compile', () => {
  it('compiles a valid single-turn rule to draft and marks ambiguous/unsupported rules as needs_clarification', async () => {
    const askText = vi.fn().mockResolvedValueOnce({
      value: {
        clauses: [makeClause({ zone_name: 'doorway' })],
        ambiguities: [],
        unsupported: [],
        human_summary: 'Alert when someone enters the doorway between 22:00 and 06:00.',
      },
      route: 'on_device',
      steps: [{ task: 'rule_compile', route: 'on_device', latencyMs: 400, at: 1 }],
    });

    const okRes = await compileRule({
      text: 'Alert when someone enters the doorway between 10pm and 6am',
      zones: ZONES,
      askText,
    });
    expect(okRes.state).toBe('draft');
    expect(okRes.route).toBe('on_device');

    // Ambiguous unknown zone + clarification re-sends original text and previousDraft in single prompt
    askText.mockResolvedValueOnce({
      value: {
        clauses: [makeClause({ zone_name: 'balcony' })],
        ambiguities: [],
        unsupported: [],
        human_summary: 'Alert at balcony.',
      },
      route: 'in_cloud',
      steps: [],
    });

    const ambigRes = await compileRule({
      text: 'Alert if someone goes to the balcony at night',
      zones: ZONES,
      previousDraft: okRes.compiled,
      clarification: 'Between 22:00 and 06:00',
      askText,
    });
    expect(ambigRes.state).toBe('needs_clarification');
    expect(ambigRes.compiled.ambiguities[0]).toContain("No zone called 'balcony'");
    expect(askText.mock.calls[1]![1].prompt).toContain('Caregiver clarification');
    expect(askText.mock.calls[1]![1].prompt).toContain('Previous draft JSON');
  });
});
