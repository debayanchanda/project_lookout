import { describe, expect, it, vi } from 'vitest';
import type { AlertDoc, NoteDoc, Zone } from '@contract/types';
import type { CheckVisualRuleInput, HybridRouter } from '@/ai/router';
import { createAlertService } from '@/alerts/alertService';
import { CONFIG_DEFAULTS } from '@/data/config';
import { createMemoryRepos, type WithId } from '@/data/repos';
import { renderStream, shiftPose, standing } from '@/eval/synth';
import { createPrivacyController } from '@/hub/commandHandler';
import { createPipeline } from '@/hub/pipeline';
import { ALL_DAYS } from '@/rules/schedule';
import { NoteWriter } from '@/timeline/notes';
import type { Clock, RuleClause, RuleDoc } from '@/types/app';
import { clearFeatureCache } from '@/vision/features';

const COUNTER: Zone = { id: 'z-counter', name: 'cashier counter', type: 'normal', points: [[0.3, 0.3], [0.7, 0.3], [0.7, 0.95], [0.3, 0.95]] };
const ALL = { all_day: true, start_hhmm: null, end_hhmm: null, days: [...ALL_DAYS] };

const rule = (id: string, text: string, clause: Partial<RuleClause>): RuleDoc => ({
  id, text, state: 'active', cooldownMin: 1, urgent: false, createdBy: 'u', updatedAt: 0, version: 1,
  compiled: {
    clauses: [{ event_type: 'person_present', zone_name: null, schedule: ALL, duration_min: null, visual_question: null, ...clause }],
    ambiguities: [], unsupported: [], human_summary: text,
  },
});

describe('cashier counter: unattended, away time, AI-checked activity', () => {
  it('writes an away span, alerts once when unattended too long, and notes an AI-seen activity', async () => {
    clearFeatureCache();
    let now = 0;
    const epoch0 = Date.UTC(2026, 10, 30, 10, 0, 0);
    const clock: Clock = { now: () => now, epochMs: () => epoch0 + now };
    const repos = createMemoryRepos();
    const privacy = createPrivacyController(null, clock);

    // At the counter 0–60 s, away (visible, off to the side) 60–240 s, back 240–330 s.
    const atCounter = (t: number) => t < 60_000 || t >= 240_000;
    const frames = renderStream(t => (atCounter(t) ? standing(0.5) : shiftPose(standing(0.5), 0.38, 0)), 330_000, { fps: 2, jitter: 0.002 });

    const asked: CheckVisualRuleInput[] = [];
    const router: HybridRouter = {
      checkFall: vi.fn(async () => ({ action: 'watch' as const, decision: 'unconfirmed' as const, steps: [] })),
      // Stub on-device AI: "on the phone" while at the counter.
      checkVisualRule: vi.fn(async (input: CheckVisualRuleInput) => {
        asked.push(input);
        return { answer: atCounter(now) ? 'yes' as const : 'no' as const, reason: 'stub', steps: [{ task: 'visual_rule' as const, route: 'on_device' as const, at: 0 }] };
      }),
      askText: vi.fn() as never,
      writeNote: vi.fn(async () => ({ route: 'pose_only' as const, steps: [], latencyMs: 0 })),
    };
    const rules = [
      rule('unattended', 'Alert if the cashier counter is unattended for more than 2 minutes',
        { event_type: 'zone_empty', zone_name: 'cashier counter', duration_min: 2 }),
      rule('phone', 'Note when the cashier is on the phone at the counter',
        { event_type: 'visual_check', zone_name: 'cashier counter', activity_kind: 'on_the_phone',
          visual_question: 'Is the person talking on a phone?', count: { op: 'track', n: null } }),
    ];

    async function* source() { for (const f of frames) { now = f.t; yield f; await Promise.resolve(); } }
    const pipeline = createPipeline({
      clock, source: source(), router, repos, config: CONFIG_DEFAULTS, homeId: 'h', privacy,
      alerts: createAlertService({ repos, homeId: 'h', privacy, clock, notifyBrowser: false,
        getSettings: () => ({ cloudFramesAllowed: false, alertImagesEnabled: false, strictLocal: true }) }),
      noteWriter: new NoteWriter({ repos, homeId: 'h', clock }),
      getZones: () => [COUNTER],
      getRules: () => rules,
      getTimezone: () => 'UTC',
      getPolicy: () => ({ cloudFramesAllowed: false, privacy: false, strictLocal: true, cloudCapReached: false, frameCapReached: false }),
      grabFrame: async (req) => ({ base64: 'eA==', bytes: 1, ...(req?.focus ? { focus: req.focus } : {}) }),
    });
    await pipeline.start();

    let notes: WithId<NoteDoc>[] = [];
    repos.notes.watchRange('h', 0, Number.MAX_SAFE_INTEGER, list => { notes = list; })();
    let alerts: WithId<AlertDoc>[] = [];
    repos.alerts.watch('h', list => { alerts = list; })();

    // 1. Away span: one note covering the time nobody was at the counter.
    const away = notes.filter(n => n.activity.startsWith('cashier counter unattended'));
    expect(away).toHaveLength(1);
    expect(away[0]!.activity).toBe('cashier counter unattended (3 min)');
    expect(away[0]!.summary).toMatch(/^Nobody at the cashier counter 10:01–10:04 \(3 min\)\.$/);

    // 2. Unattended rule: exactly one alert for that one vacancy.
    const unattended = alerts.filter(a => a.matchedRuleIds?.includes('unattended'));
    expect(unattended).toHaveLength(1);

    // 3. AI-checked activity: asked about once a minute, only while at the counter, with a
    //    crop of the person; two "yes" answers in a row -> a note and a count.
    expect(asked.length).toBeGreaterThanOrEqual(2);
    expect(asked.length).toBeLessThanOrEqual(5);
    expect(asked.every(a => a.question === 'Is the person talking on a phone?')).toBe(true);
    expect(asked[0]!.poseContext).toContain('outlined with a green box');
    const phone = notes.filter(n => n.activity === 'on the phone');
    expect(phone.length).toBeGreaterThanOrEqual(1);
    expect(phone[0]!.summary).toBe('On the phone at the cashier counter (seen by on-device AI).');
    expect(phone[0]!.source).toBe('on_device');
    expect(notes.some(n => n.details?.trigger === 'rule_count' && n.activity.startsWith('on the phone'))).toBe(true);
  }, 60_000);
});
