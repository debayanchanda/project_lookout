import { describe, expect, it } from 'vitest';
import { RULE_CORPUS } from './ruleCorpus';
import { goldenAskText, runRuleCompileEval } from './ruleEval';

describe('rule compiler eval', () => {
  it('golden outputs score 100% through the real validator', async () => {
    const report = await runRuleCompileEval(goldenAskText());
    expect(report.passRate, report.markdown).toBe(1);
    expect(report.cases).toHaveLength(RULE_CORPUS.length);
  });

  it('flags a compiler that returns nothing', async () => {
    const report = await runRuleCompileEval(async () => ({ value: undefined, route: 'on_device', steps: [] }));
    // Only cases expecting clarification can pass when the model returns nothing.
    const draftCases = RULE_CORPUS.filter(c => c.expect.state === 'draft').length;
    expect(report.cases.filter(c => !c.pass).length).toBeGreaterThanOrEqual(draftCases);
    expect(report.markdown).toContain('FAIL');
  });

  it('flags a wrong schedule and zone', async () => {
    const report = await runRuleCompileEval(async (_t, input) => ({
      value: input.prompt.includes('front door between 10pm')
        ? { ...RULE_CORPUS[0]!.golden, clauses: [{ ...RULE_CORPUS[0]!.golden.clauses[0]!, zone_name: 'kitchen', schedule: { all_day: true, start_hhmm: null, end_hhmm: null, days: [] } }] }
        : undefined,
      route: 'in_cloud',
      steps: [],
    }), [RULE_CORPUS[0]!]);
    const failed = report.cases[0]!.checks.filter(c => !c.ok).map(c => c.field);
    expect(failed).toEqual(expect.arrayContaining(['zone', 'allDay', 'start', 'end']));
  });
});
