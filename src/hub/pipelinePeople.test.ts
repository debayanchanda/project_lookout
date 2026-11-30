import { describe, expect, it, vi } from 'vitest';
import type { AlertDoc, NoteDoc, Zone } from '@contract/types';
import type { HybridRouter } from '@/ai/router';
import { createAlertService } from '@/alerts/alertService';
import { CONFIG_DEFAULTS } from '@/data/config';
import { createMemoryRepos, type WithId } from '@/data/repos';
import { lerpPose, renderStream, shiftPose, standing } from '@/eval/synth';
import { createPrivacyController } from '@/hub/commandHandler';
import { createPipeline, type PipelineController } from '@/hub/pipeline';
import { ALL_DAYS } from '@/rules/schedule';
import { buildAskContext } from '@/timeline/askContext';
import { NoteWriter } from '@/timeline/notes';
import type { Clock, RuleClause, RuleDoc } from '@/types/app';
import { clearFeatureCache } from '@/vision/features';

const KITCHEN: Zone = { id: 'k', name: 'kitchen', type: 'normal', points: [[0.6, 0], [1, 0], [1, 1], [0.6, 1]] };
const ALL = { all_day: true, start_hhmm: null, end_hhmm: null, days: [...ALL_DAYS] };
const rule = (id: string, c: Partial<RuleClause>): RuleDoc => ({
  id, text: id, state: 'active', cooldownMin: 1, urgent: false, createdBy: 'u', updatedAt: 0, version: 1,
  compiled: { clauses: [{ event_type: 'person_present', zone_name: null, schedule: ALL, duration_min: null, visual_question: null, ...c }],
    ambiguities: [], unsupported: [], human_summary: id },
});

describe('named people in notes and rules', () => {
  it('attributes events to a recognized person and only fires that person\'s rules for them', async () => {
    clearFeatureCache();
    let now = 0;
    const epoch0 = Date.UTC(2026, 10, 30, 12, 0, 0);
    const clock: Clock = { now: () => now, epochMs: () => epoch0 + now };
    const repos = createMemoryRepos();
    const privacy = createPrivacyController(null, clock);

    // Mom (left) walks into the kitchen at 80–83 s (after the "anyone" rule's 1-minute
    // cooldown from the other person's entry); an unrecognized person stands in it all along.
    const mom = (t: number) => (t < 80_000 ? standing(0.25) : t < 83_000
      ? lerpPose(standing(0.25), shiftPose(standing(0.25), 0.47, 0), (t - 80_000) / 3000) : shiftPose(standing(0.25), 0.47, 0));
    const frames = renderStream(t => [mom(t), standing(0.88)], 95_000, { fps: 5 });

    const router: HybridRouter = {
      checkFall: vi.fn(async () => ({ action: 'watch' as const, decision: 'unconfirmed' as const, steps: [] })),
      checkVisualRule: vi.fn(async () => ({ answer: 'unclear' as const, reason: '', steps: [] })),
      askText: vi.fn() as never,
      writeNote: vi.fn(async () => ({ route: 'pose_only' as const, steps: [], latencyMs: 0 })),
    };
    const rules = [
      rule('mom-kitchen', { event_type: 'zone_entry', zone_name: 'kitchen', person: 'Mom' }),
      rule('anyone-kitchen', { event_type: 'zone_entry', zone_name: 'kitchen' }),
    ];

    let pipeline: PipelineController;
    let momTrack: string | undefined;
    async function* source() {
      for (const f of frames) {
        now = f.t;
        // The face recognizer matches Mom's face twice, a few seconds apart.
        if (momTrack && (f.t === 8000 || f.t === 11000)) pipeline.observeIdentity!({ trackId: momTrack, personId: 'person-1', name: 'Mom' });
        yield f;
      }
    }
    pipeline = createPipeline({
      clock, source: source(), router, repos, config: CONFIG_DEFAULTS, homeId: 'h', privacy,
      alerts: createAlertService({ repos, homeId: 'h', privacy, clock, notifyBrowser: false,
        getSettings: () => ({ cloudFramesAllowed: false, alertImagesEnabled: false, strictLocal: true }) }),
      noteWriter: new NoteWriter({ repos, homeId: 'h', clock, heartbeatMs: 5000 }),
      getZones: () => [KITCHEN],
      getRules: () => rules,
      getTimezone: () => 'UTC',
      getPolicy: () => ({ cloudFramesAllowed: false, privacy: false, strictLocal: true, cloudCapReached: false, frameCapReached: false }),
      onSnapshot: (s) => {
        momTrack ??= s.tracks.find(t => t.hipCenter[0] < 0.5)?.id;
      },
    });
    let lastLabels: Record<string, string> = {};
    const origSnap = pipeline.getSnapshot;
    await pipeline.start();
    lastLabels = Object.fromEntries(Object.entries(origSnap().identitiesByTrack).map(([k, v]) => [k, v.name]));

    let alerts: WithId<AlertDoc>[] = [];
    repos.alerts.watch('h', list => { alerts = list; })();
    let notes: WithId<NoteDoc>[] = [];
    repos.notes.watchRange('h', 0, Number.MAX_SAFE_INTEGER, list => { notes = list; })();

    // Mom's rule fires once (when she walks in); "anyone" fires for both people.
    expect(alerts.filter(a => a.matchedRuleIds?.includes('mom-kitchen'))).toHaveLength(1);
    expect(alerts.filter(a => a.matchedRuleIds?.includes('anyone-kitchen'))).toHaveLength(2);

    // Mom's notes carry her name; the other person's never do.
    const momNotes = notes.filter(n => n.trackId === momTrack);
    const otherNotes = notes.filter(n => n.trackId && n.trackId !== momTrack);
    expect(momNotes.length).toBeGreaterThan(0);
    expect(momNotes.every(n => n.personName === 'Mom')).toBe(true); // includes the back-filled arrival note
    expect(otherNotes.length).toBeGreaterThan(0);
    expect(otherNotes.some(n => n.personName)).toBe(false);
    expect(lastLabels[momTrack!]).toBe('Mom');

    // Ask sees who did what.
    const ctx = buildAskContext(notes, [], { from: 0, to: Number.MAX_SAFE_INTEGER }, 'UTC', 3000, epoch0);
    expect(ctx.text).toContain('Mom: ');
  }, 60_000);
});
