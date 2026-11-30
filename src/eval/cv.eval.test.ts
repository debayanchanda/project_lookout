/**
 * CV evaluation: replays every labeled scenario through the real pipeline and scores it.
 *
 *   npm run eval            # prints the report
 *   EVAL_OUT=eval-report.md npm run eval   # also writes it to a file
 *
 * The thresholds below are a regression floor taken from the current baseline. When a
 * change improves a score, raise the floor in the same change.
 */
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatReport, scoreScenario, summarize, type ScenarioScore } from './metrics';
import { replayScenario } from './replay';
import { bundledScenarios } from './scenarios';

const FLOOR = {
  postureAccuracy: 0.9,
  eventRecall: 1,
  maxFalsePositives: 0,
  maxIdSwitches: 0,
  framingContainment: 1,
  framingRightPerson: 1,
};

describe('CV eval (bundled scenarios)', () => {
  it('meets the regression floor', async () => {
    const scores: ScenarioScore[] = [];
    for (const scenario of bundledScenarios()) {
      const result = await replayScenario(scenario);
      scores.push(scoreScenario(scenario, result));
    }
    const report = formatReport(scores);
    if (process.env.EVAL_REPORT || process.env.EVAL_OUT) console.info(`\n${report}\n`);
    if (process.env.EVAL_OUT) writeFileSync(process.env.EVAL_OUT, `${report}\n`);

    const sum = summarize(scores);
    expect(sum.postureAccuracy, report).toBeGreaterThanOrEqual(FLOOR.postureAccuracy);
    expect(sum.eventRecall, report).toBeGreaterThanOrEqual(FLOOR.eventRecall);
    expect(sum.falsePositives, report).toBeLessThanOrEqual(FLOOR.maxFalsePositives);
    expect(sum.idSwitches, report).toBeLessThanOrEqual(FLOOR.maxIdSwitches);
    expect(sum.framingContainment ?? 1, report).toBeGreaterThanOrEqual(FLOOR.framingContainment);
    expect(sum.framingRightPerson ?? 1, report).toBeGreaterThanOrEqual(FLOOR.framingRightPerson);
  });
});
