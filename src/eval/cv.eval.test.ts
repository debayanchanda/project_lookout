/**
 * CV evaluation: replays every labeled scenario through the real pipeline and scores it.
 *
 *   npm run eval                                   # pass/fail against the floors below
 *   $env:EVAL_OUT="eval-report"; npm run eval      # also writes eval-report.<suite>.md
 *
 * The thresholds below are a regression floor taken from the current baseline. When a
 * change improves a score, raise the floor in the same change.
 */
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatReport, scoreScenario, summarize, type ScenarioScore } from './metrics';
import { replayScenario } from './replay';
import { bundledScenarios, realScenarios } from './scenarios';
import { stanceScenarios } from './stanceScenarios';
import { activityScenarios } from './activityScenarios';
import { videoScenarios } from './videoScenarios';
import type { EvalScenario } from './types';

async function runAll(scenarios: EvalScenario[]): Promise<{ scores: ScenarioScore[]; report: string }> {
  const scores: ScenarioScore[] = [];
  for (const scenario of scenarios) {
    scores.push(scoreScenario(scenario, await replayScenario(scenario)));
  }
  return { scores, report: formatReport(scores) };
}

function emit(suite: string, report: string): void {
  if (process.env.EVAL_REPORT) console.info(`\n${report}\n`);
  if (process.env.EVAL_OUT) writeFileSync(`${process.env.EVAL_OUT.replace(/\.md$/, '')}.${suite}.md`, `${report}\n`);
}

const FLOOR = {
  postureAccuracy: 0.9,
  eventRecall: 1,
  maxFalsePositives: 0,
  maxIdSwitches: 0,
  framingContainment: 1,
  framingRightPerson: 1,
};

/** Per-scenario posture floors for real footage (default 0.9). */
const REAL_POSTURE_FLOOR: Record<string, number> = {};

describe('CV eval', () => {
  it('synthetic scenarios meet the regression floor', async () => {
    const { scores, report } = await runAll(bundledScenarios());
    emit('synthetic', report);
    const sum = summarize(scores);
    expect(sum.postureAccuracy, report).toBeGreaterThanOrEqual(FLOOR.postureAccuracy);
    expect(sum.eventRecall, report).toBeGreaterThanOrEqual(FLOOR.eventRecall);
    expect(sum.falsePositives, report).toBeLessThanOrEqual(FLOOR.maxFalsePositives);
    expect(sum.idSwitches, report).toBeLessThanOrEqual(FLOOR.maxIdSwitches);
    expect(sum.framingContainment ?? 1, report).toBeGreaterThanOrEqual(FLOOR.framingContainment);
    expect(sum.framingRightPerson ?? 1, report).toBeGreaterThanOrEqual(FLOOR.framingRightPerson);
  });

  it('everyday stances (synthetic): standing still, reclining, kneeling, squatting, legs hidden, walking toward camera', async () => {
    const { scores, report } = await runAll(stanceScenarios());
    emit('stances', report);
    expect(summarize(scores).falsePositives, report).toBe(0);
    for (const s of scores) {
      const accuracy = s.postureCorrect / Math.max(1, s.postureTotal);
      expect(accuracy, `${s.scenario}
${report}`).toBeGreaterThanOrEqual(0.9);
    }
  });

  it('activities (synthetic): eating, phone call, phone, reading, idle, TV, sleeping', async () => {
    const { scores, report } = await runAll(activityScenarios());
    emit('activities', report);
    expect(summarize(scores).falsePositives, report).toBe(0);
    for (const s of scores) {
      expect(s.activity.correct / Math.max(1, s.activity.total), `${s.scenario}
${report}`).toBeGreaterThanOrEqual(0.9);
    }
  }, 120_000);

  it('demo videos (real MediaPipe landmarks): falls, help, leaving, two people, bed', async () => {
    const { scores, report } = await runAll(videoScenarios());
    emit('videos', report);
    const sum = summarize(scores);
    expect(sum.eventRecall, report).toBe(1);
    expect(sum.falsePositives, report).toBe(0);
    expect(sum.activityFalseReports, report).toBe(0);
    for (const s of scores) {
      const accuracy = s.postureCorrect / Math.max(1, s.postureTotal);
      expect(accuracy, `${s.scenario}
${report}`).toBeGreaterThanOrEqual(0.9);
    }
  }, 120_000);

  it('real footage: seated and lying postures', async () => {
    const { scores, report } = await runAll(realScenarios());
    emit('real', report);
    expect(summarize(scores).falsePositives, report).toBe(0);
    for (const s of scores) {
      const accuracy = s.postureCorrect / Math.max(1, s.postureTotal);
      expect(accuracy, `${s.scenario}\n${report}`).toBeGreaterThanOrEqual(REAL_POSTURE_FLOOR[s.scenario] ?? 0.9);
    }
  });
});
