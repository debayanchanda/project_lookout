/**
 * Scoring for the offline evaluation harness.
 *
 *  - Posture: frame-level accuracy against labeled segments, with a confusion matrix.
 *  - Events: recall / false positives / detection latency for safety events.
 *  - Tracking: identity switches (more than one track id for one labeled person).
 *  - Framing: for AI image requests aimed at a person, whether the crop contains the
 *    person, aims at the right person, and how much it magnifies them.
 */
import type { Posture } from '@contract/types';
import type { DetectorEvent } from '@/types/app';
import { bboxToRect, rectContains } from '@/vision/crop';
import type { ReplayResult, TrackSample } from './replay';
import type { EvalScenario, ExpectedEvent } from './types';

export type Confusion = Partial<Record<Posture, Partial<Record<Posture | 'missing', number>>>>;

export interface EventMatch {
  expected: ExpectedEvent;
  detected?: DetectorEvent;
  latencyMs?: number;
}

export interface FramingScore {
  /** Focused (cropped) image requests. */
  focused: number;
  /** Focused requests whose crop fully contains the target's box. */
  containsTarget: number;
  /** Focused requests aimed at the labeled person of an expected event. */
  rightPerson: number;
  /** Focused requests made for scenarios with an expected event. */
  aimedRequests: number;
  /** Mean magnification of the target vs. the whole frame (1 / crop area). */
  meanZoom: number;
}

export interface ActivityScore {
  /** Labeled frames scored. */
  total: number;
  correct: number;
  /** Frames where an activity was reported but the label says a different one or none. */
  falseReports: number;
  /** Frames where the labeled activity was missing. */
  missed: number;
}

export interface ScenarioScore {
  scenario: string;
  activity: ActivityScore;
  postureCorrect: number;
  postureTotal: number;
  /** Labeled frames where the person had no visible track. */
  postureMissing: number;
  confusion: Confusion;
  events: EventMatch[];
  falsePositives: DetectorEvent[];
  idSwitches: number;
  framing: FramingScore;
}

/** Maps each track id to a labeled person by nearest first-seen hip x. */
export function mapTracksToPeople(scenario: EvalScenario, samples: TrackSample[]): Map<string, string> {
  const first = new Map<string, TrackSample>();
  for (const s of samples) if (!first.has(s.trackId)) first.set(s.trackId, s);
  const mapping = new Map<string, string>();
  const people = scenario.labels.people;
  const ordered = [...first.values()].sort((a, b) => a.t - b.t);
  const taken = new Set<string>();
  for (const s of ordered) {
    const ranked = [...people].sort((a, b) => Math.abs(a.startX - s.hipX) - Math.abs(b.startX - s.hipX));
    const pick = ranked.find(p => !taken.has(p.id)) ?? ranked[0];
    if (!pick) continue;
    mapping.set(s.trackId, pick.id);
    taken.add(pick.id);
  }
  return mapping;
}

function segmentAt(scenario: EvalScenario, person: string, t: number) {
  return scenario.labels.postures.find(s => s.person === person && t >= s.fromMs && t < s.toMs);
}

export function scoreScenario(scenario: EvalScenario, result: ReplayResult): ScenarioScore {
  const mapping = mapTracksToPeople(scenario, result.samples);
  const confusion: Confusion = {};
  let correct = 0;
  let total = 0;
  let missing = 0;

  const byTime = new Map<number, TrackSample[]>();
  for (const s of result.samples) {
    const list = byTime.get(s.t) ?? [];
    list.push(s);
    byTime.set(s.t, list);
  }

  for (const frame of scenario.frames) {
    for (const person of scenario.labels.people) {
      const seg = segmentAt(scenario, person.id, frame.t);
      if (!seg) continue;
      total += 1;
      const sample = (byTime.get(frame.t) ?? []).find(s => mapping.get(s.trackId) === person.id);
      const predicted: Posture | 'missing' = sample?.posture ?? 'missing';
      const label = (seg.stance ?? seg.posture) as Posture;
      const shown = (seg.stance ? sample?.stance ?? predicted : predicted) as Posture | 'missing';
      const row = (confusion[label] ??= {});
      row[shown] = (row[shown] ?? 0) + 1;
      const stanceOk = !seg.stance || sample?.stance === seg.stance;
      if (predicted === 'missing') missing += 1;
      else if ((predicted === seg.posture && stanceOk) || seg.accept?.includes(predicted)) correct += 1;
    }
  }

  const used = new Set<DetectorEvent>();
  const events: EventMatch[] = scenario.labels.expectedEvents.map(expected => {
    const detected = result.events.find(ev =>
      !used.has(ev) && ev.type === expected.type && mapping.get(ev.trackId) === expected.person &&
      ev.t >= expected.onsetMs && ev.t <= expected.deadlineMs);
    if (detected) used.add(detected);
    return detected ? { expected, detected, latencyMs: detected.t - expected.onsetMs } : { expected };
  });

  const forbidden = new Set(scenario.labels.forbiddenEvents ?? []);
  const falsePositives = result.events.filter(ev => forbidden.has(ev.type) && !used.has(ev));

  const tracksPerPerson = new Map<string, number>();
  for (const person of mapping.values()) tracksPerPerson.set(person, (tracksPerPerson.get(person) ?? 0) + 1);
  const idSwitches = [...tracksPerPerson.values()].reduce((n, c) => n + Math.max(0, c - 1), 0);

  const framing = scoreFraming(scenario, result, mapping);

  const activity: ActivityScore = { total: 0, correct: 0, falseReports: 0, missed: 0 };
  for (const seg of scenario.activities ?? []) {
    for (const frame of scenario.frames) {
      if (frame.t < seg.fromMs || frame.t >= seg.toMs) continue;
      const sample = (byTime.get(frame.t) ?? []).find(s => mapping.get(s.trackId) === seg.person);
      activity.total += 1;
      const got = sample?.activity ?? null;
      if (got === seg.kind) activity.correct += 1;
      else if (got !== null) activity.falseReports += 1;
      else activity.missed += 1;
    }
  }

  return {
    scenario: scenario.name,
    activity,
    postureCorrect: correct,
    postureTotal: total,
    postureMissing: missing,
    confusion,
    events,
    falsePositives,
    idSwitches,
    framing,
  };
}

function scoreFraming(scenario: EvalScenario, result: ReplayResult, mapping: Map<string, string>): FramingScore {
  const focused = result.imageRequests.filter(r => r.focus);
  const targetPeople = new Set(scenario.labels.expectedEvents.map(e => e.person));
  let containsTarget = 0;
  let rightPerson = 0;
  let aimed = 0;
  let zoomSum = 0;
  for (const req of focused) {
    const focus = req.focus!;
    zoomSum += 1 / Math.max(1e-6, focus.rect.w * focus.rect.h);
    // Target box at (or just before) the request time.
    const target = [...result.samples]
      .filter(s => s.trackId === req.trackId && s.t <= req.t && s.bbox)
      .pop();
    if (target?.bbox && rectContains(focus.rect, bboxToRect(target.bbox))) containsTarget += 1;
    if (targetPeople.size > 0) {
      aimed += 1;
      if (req.trackId && targetPeople.has(mapping.get(req.trackId) ?? '')) rightPerson += 1;
    }
  }
  return {
    focused: focused.length,
    containsTarget,
    rightPerson,
    aimedRequests: aimed,
    meanZoom: focused.length ? zoomSum / focused.length : 1,
  };
}

export interface EvalSummary {
  postureAccuracy: number;
  /** Share of labeled activity frames reported correctly (null if none labeled). */
  activityAccuracy: number | null;
  /** Frames with a wrong or unwarranted activity report. */
  activityFalseReports: number;
  eventRecall: number;
  falsePositives: number;
  meanLatencyMs: number | null;
  idSwitches: number;
  framingContainment: number | null;
  framingRightPerson: number | null;
}

export function summarize(scores: ScenarioScore[]): EvalSummary {
  const pc = scores.reduce((n, s) => n + s.postureCorrect, 0);
  const pt = scores.reduce((n, s) => n + s.postureTotal, 0);
  const evs = scores.flatMap(s => s.events);
  const hits = evs.filter(e => e.detected);
  const lat = hits.map(e => e.latencyMs!).filter(n => Number.isFinite(n));
  const focused = scores.reduce((n, s) => n + s.framing.focused, 0);
  const contained = scores.reduce((n, s) => n + s.framing.containsTarget, 0);
  const aimed = scores.reduce((n, s) => n + s.framing.aimedRequests, 0);
  const right = scores.reduce((n, s) => n + s.framing.rightPerson, 0);
  const at = scores.reduce((n, s) => n + s.activity.total, 0);
  const ac = scores.reduce((n, s) => n + s.activity.correct, 0);
  return {
    postureAccuracy: pt ? pc / pt : 1,
    activityAccuracy: at ? ac / at : null,
    activityFalseReports: scores.reduce((n, s) => n + s.activity.falseReports, 0),
    eventRecall: evs.length ? hits.length / evs.length : 1,
    falsePositives: scores.reduce((n, s) => n + s.falsePositives.length, 0),
    meanLatencyMs: lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : null,
    idSwitches: scores.reduce((n, s) => n + s.idSwitches, 0),
    framingContainment: focused ? contained / focused : null,
    framingRightPerson: aimed ? right / aimed : null,
  };
}

const pct = (v: number | null) => (v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`);

/** Markdown report for terminals, PR descriptions and docs. */
export function formatReport(scores: ScenarioScore[]): string {
  const sum = summarize(scores);
  const lines: string[] = [
    '## Lookout CV eval',
    '',
    `Posture accuracy **${pct(sum.postureAccuracy)}** · Activity accuracy **${pct(sum.activityAccuracy)}** (false reports ${sum.activityFalseReports} frames) · Safety-event recall **${pct(sum.eventRecall)}** · ` +
      `False positives **${sum.falsePositives}** · Mean latency **${sum.meanLatencyMs === null ? 'n/a' : `${Math.round(sum.meanLatencyMs)} ms`}** · ` +
      `ID switches **${sum.idSwitches}** · Crop contains target **${pct(sum.framingContainment)}** · Crop aimed at right person **${pct(sum.framingRightPerson)}**`,
    '',
    '| Scenario | Posture | Activity (correct / false / missed frames) | Events (hit/expected) | Latency | False positives | ID switches | Crops (zoom) |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const s of scores) {
    const hits = s.events.filter(e => e.detected);
    const lat = hits.map(e => `${e.latencyMs} ms`).join(', ') || '–';
    const fp = s.falsePositives.map(e => `${e.type}@${e.t}`).join(', ') || '0';
    const crops = s.framing.focused ? `${s.framing.focused} (${s.framing.meanZoom.toFixed(1)}×)` : '0';
    const act = s.activity.total ? `${pct(s.activity.correct / s.activity.total)} (${s.activity.correct}/${s.activity.falseReports}/${s.activity.missed})` : '–';
    lines.push(`| ${s.scenario} | ${pct(s.postureTotal ? s.postureCorrect / s.postureTotal : 1)} | ${act} | ${hits.length}/${s.events.length} | ${lat} | ${fp} | ${s.idSwitches} | ${crops} |`);
  }
  lines.push('', '### Posture confusion (label → predicted frames)', '');
  const merged: Confusion = {};
  for (const s of scores) {
    for (const [label, row] of Object.entries(s.confusion) as [Posture, Record<string, number>][]) {
      const m = (merged[label] ??= {});
      for (const [pred, n] of Object.entries(row)) m[pred as Posture] = (m[pred as Posture] ?? 0) + n;
    }
  }
  for (const [label, row] of Object.entries(merged)) {
    lines.push(`- **${label}**: ${Object.entries(row!).map(([p, n]) => `${p} ${n}`).join(', ')}`);
  }
  return lines.join('\n');
}
