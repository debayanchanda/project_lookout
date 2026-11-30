/**
 * Open-vocabulary activities ("knitting", "watering the plants", "on the phone at the
 * counter"): for each `visual_check` rule clause, the on-device model (cloud only when the
 * home's policy allows) answers the clause's yes/no `visual_question` about each person
 * in the clause's area, about once a minute, on a crop around that person.
 *
 *  - Two "yes" answers in a row start the activity; two "no" end it. One-off answers
 *    (model noise, a passing gesture) change nothing. "unclear" keeps the current state.
 *  - At most one check runs at a time, so rules cannot flood the on-device model.
 *  - Results only describe; they never raise or suppress safety alerts by themselves.
 */
import type { HybridRouter } from '@/ai/router';
import type { InferenceRoute } from '@contract/types';
import type { DetectorEvent, Policy, RuleClause, RuleDoc } from '@/types/app';
import type { GrabbedFrame } from '@/vision/frameGrab';
import { inSchedule } from './schedule';
import { detectDisallowedVisualQuestion } from './validate';

export const VISUAL_CHECK_INTERVAL_MS = 60_000;
const CONFIRM_ANSWERS = 2;

export interface VisualCheckSubject {
  trackId: string;
  /** Names of areas the person is in. */
  zones: string[];
}

export interface VisualCheckDeps {
  router: Pick<HybridRouter, 'checkVisualRule'>;
  grabForTarget: (trackId: string) => Promise<GrabbedFrame | null>;
  getPolicy: () => Policy;
  /** Receives activity start/end events (fed back into the pipeline). */
  emit: (event: DetectorEvent) => void;
  intervalMs?: number;
}

interface CheckState {
  lastCheckAt: number;
  yes: number;
  no: number;
  active: boolean;
}

const norm = (v: string | null | undefined) => (v ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');

export class VisualCheckScheduler {
  private states = new Map<string, CheckState>();
  private busy = false;
  private readonly interval: number;

  constructor(private readonly deps: VisualCheckDeps) {
    this.interval = deps.intervalMs ?? VISUAL_CHECK_INTERVAL_MS;
  }

  reset(): void {
    this.states.clear();
  }

  /** A person left: any activity they were doing ends. */
  clearTrack(trackId: string, t: number, epochMs: number): void {
    for (const [key, st] of this.states) {
      if (!key.endsWith(`|${trackId}`)) continue;
      if (st.active) {
        const [label, question] = key.split('|');
        this.deps.emit({ type: 'visual_activity', trackId, t, detectedAt: epochMs,
          visual: { label: label!, question: question!, active: false, route: 'pose_only', reason: 'Person no longer in view.' } });
      }
      this.states.delete(key);
    }
  }

  /** Call every frame; starts at most one due check in the background. */
  step(t: number, epochMs: number, tz: string, rules: RuleDoc[], subjects: VisualCheckSubject[]): void {
    if (this.busy || subjects.length === 0) return;
    const clauses: RuleClause[] = [];
    for (const rule of rules) {
      if (rule.state !== 'active') continue;
      for (const c of rule.compiled?.clauses ?? []) {
        // Re-check stored questions: rules can be written by any client, not only the validator.
        const q = c.visual_question?.trim() ?? '';
        if (c.event_type === 'visual_check' && q && q.length <= 120 && !detectDisallowedVisualQuestion(q) &&
            inSchedule(c.schedule, epochMs, tz)) clauses.push(c);
      }
    }
    // De-duplicate identical questions across rules: one model call serves them all.
    const seen = new Set<string>();
    for (const clause of clauses) {
      const label = norm(clause.activity_kind) || 'activity';
      const question = clause.visual_question!.trim();
      for (const subject of subjects) {
        if (clause.zone_name && !subject.zones.some(z => norm(z) === norm(clause.zone_name))) continue;
        const key = `${label}|${question}|${subject.trackId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const st = this.states.get(key) ?? { lastCheckAt: -Infinity, yes: 0, no: 0, active: false };
        this.states.set(key, st);
        if (t - st.lastCheckAt < this.interval) continue;
        st.lastCheckAt = t;
        this.busy = true;
        void this.run(key, st, label, question, subject.trackId, clause.zone_name, t, epochMs)
          .finally(() => { this.busy = false; });
        return;
      }
    }
  }

  private async run(
    key: string, st: CheckState, label: string, question: string, trackId: string,
    zone: string | null, t: number, epochMs: number,
  ): Promise<void> {
    const policy = this.deps.getPolicy();
    if (policy.privacy) return;
    const frame = await this.deps.grabForTarget(trackId).catch(() => null);
    if (!frame) return;
    let answer: 'yes' | 'no' | 'unclear' = 'unclear';
    let route: InferenceRoute = 'blocked';
    let reason = '';
    try {
      const res = await this.deps.router.checkVisualRule({
        frame: frame.base64,
        question,
        poseContext: frame.focus
          ? 'Images are cropped around the target person, who is outlined with a green box. Judge only the outlined person.'
          : undefined,
        policy,
      });
      answer = res.answer;
      reason = res.reason ?? '';
      route = res.steps?.at(-1)?.route ?? 'on_device';
    } catch {
      return;
    }
    if (!this.states.has(key)) return; // person left meanwhile
    if (answer === 'yes') { st.yes += 1; st.no = 0; }
    else if (answer === 'no') { st.no += 1; st.yes = 0; }
    const start = !st.active && st.yes >= CONFIRM_ANSWERS;
    const stop = st.active && st.no >= CONFIRM_ANSWERS;
    if (!start && !stop) return;
    st.active = start;
    this.deps.emit({
      type: 'visual_activity', trackId, t, detectedAt: epochMs, ...(zone ? { zone } : {}),
      visual: { label, question, active: start, route, ...(reason ? { reason } : {}) },
    });
  }
}
