/**
 * Scores the plain-English rule compiler against RULE_CORPUS.
 *
 * `runRuleCompileEval(askText)` runs the real `compileRule` (prompt → model → validator)
 * for every case. Pass the app's router-backed askText to measure a live model; in
 * development builds the sandbox page exposes `window.lookoutEval.rules()` for this.
 */
import { compileRule, type CompileAskTextFn, type CompileRuleResult } from '@/rules/compile';
import { CORPUS_PEOPLE, CORPUS_ZONES, RULE_CORPUS, type RuleCase } from './ruleCorpus';

export interface FieldCheck {
  field: string;
  ok: boolean;
  expected: unknown;
  actual: unknown;
}

export interface RuleCaseScore {
  id: string;
  pass: boolean;
  checks: FieldCheck[];
  route?: string;
  error?: string;
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',');

export function scoreRuleCase(c: RuleCase, res: CompileRuleResult): RuleCaseScore {
  const e = c.expect;
  const compiled = res.compiled;
  const first = compiled.clauses[0];
  const checks: FieldCheck[] = [];
  const check = (field: string, expected: unknown, actual: unknown, ok: boolean) =>
    checks.push({ field, expected, actual, ok });

  check('state', e.state, res.state, res.state === e.state);
  if (e.events) {
    const actual = [...new Set(compiled.clauses.map(cl => cl.event_type))];
    check('events', e.events, actual, sameSet(e.events, actual));
  }
  if (e.zone !== undefined) {
    const actual = first?.zone_name ?? null;
    check('zone', e.zone, actual, (actual ?? '').toLowerCase() === (e.zone ?? '').toLowerCase());
  }
  if (e.allDay !== undefined) check('allDay', e.allDay, first?.schedule.all_day, first?.schedule.all_day === e.allDay);
  if (e.start !== undefined) check('start', e.start, first?.schedule.start_hhmm, first?.schedule.start_hhmm === e.start);
  if (e.end !== undefined) check('end', e.end, first?.schedule.end_hhmm, first?.schedule.end_hhmm === e.end);
  if (e.days !== undefined) {
    const actual = first?.schedule.days ?? [];
    check('days', e.days, actual, sameSet(e.days, actual));
  }
  if (e.durationMin !== undefined) {
    check('durationMin', e.durationMin, first?.duration_min, first?.duration_min === e.durationMin);
  }
  if (e.visual !== undefined) {
    const actual = compiled.clauses.some(cl => Boolean(cl.visual_question?.trim()));
    check('visual', e.visual, actual, actual === e.visual);
  }
  if (e.countOp !== undefined) {
    const actual = compiled.clauses.find(cl => cl.count)?.count?.op ?? null;
    check('countOp', e.countOp, actual, actual === e.countOp);
  }
  if (e.countN !== undefined) {
    const actual = compiled.clauses.find(cl => cl.count)?.count?.n ?? null;
    check('countN', e.countN, actual, actual === e.countN);
  }
  if (e.activity !== undefined) {
    const actual = compiled.clauses.find(cl => cl.activity_kind)?.activity_kind ?? null;
    check('activity', e.activity, actual, actual === e.activity);
  }
  if (e.posture !== undefined) {
    const actual = compiled.clauses.find(cl => cl.posture)?.posture ?? null;
    check('posture', e.posture, actual, actual === e.posture);
  }
  if (e.person !== undefined) {
    const actual = compiled.clauses.find(cl => cl.person)?.person ?? null;
    check('person', e.person, actual, actual === e.person);
  }
  if (e.unsupported !== undefined) {
    const actual = compiled.unsupported.length > 0;
    check('unsupported', e.unsupported, actual, actual === e.unsupported);
  }
  return { id: c.id, pass: checks.every(ch => ch.ok), checks, route: res.route };
}

export interface RuleEvalReport {
  cases: RuleCaseScore[];
  passRate: number;
  fieldAccuracy: number;
  markdown: string;
}

export async function runRuleCompileEval(
  askText: CompileAskTextFn,
  corpus: RuleCase[] = RULE_CORPUS,
): Promise<RuleEvalReport> {
  const cases: RuleCaseScore[] = [];
  for (const c of corpus) {
    try {
      const res = await compileRule({ text: c.text, zones: CORPUS_ZONES, people: CORPUS_PEOPLE, origin: 'hub', askText });
      cases.push(scoreRuleCase(c, res));
    } catch (err) {
      cases.push({ id: c.id, pass: false, checks: [], error: err instanceof Error ? err.message : String(err) });
    }
  }
  const allChecks = cases.flatMap(c => c.checks);
  const passRate = cases.length ? cases.filter(c => c.pass).length / cases.length : 1;
  const fieldAccuracy = allChecks.length ? allChecks.filter(c => c.ok).length / allChecks.length : 1;
  const lines = [
    '## Rule compiler eval',
    '',
    `Cases passed **${(passRate * 100).toFixed(1)}%** (${cases.filter(c => c.pass).length}/${cases.length}) · Field accuracy **${(fieldAccuracy * 100).toFixed(1)}%**`,
    '',
    '| Case | Result | Route | Failed checks |',
    '|---|---|---|---|',
    ...cases.map(c => `| ${c.id} | ${c.pass ? 'pass' : 'FAIL'} | ${c.route ?? '–'} | ${
      c.error ?? (c.checks.filter(ch => !ch.ok).map(ch => `${ch.field}: expected ${JSON.stringify(ch.expected)}, got ${JSON.stringify(ch.actual)}`).join('; ') || '–')
    } |`),
  ];
  return { cases, passRate, fieldAccuracy, markdown: lines.join('\n') };
}

/** askText that replays each case's golden output (for tests of the scorer and validator). */
export function goldenAskText(corpus: RuleCase[] = RULE_CORPUS): CompileAskTextFn {
  return async (_task, input) => {
    const hit = corpus.find(c => input.prompt.includes(c.text.trim()));
    return { value: hit?.golden, route: 'on_device', steps: [] };
  };
}
