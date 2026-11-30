import { describe, expect, it, vi } from 'vitest';
import type { NoteDoc, Zone } from '@contract/types';
import type { HybridRouter } from '@/ai/router';
import { createAlertService } from '@/alerts/alertService';
import { CONFIG_DEFAULTS } from '@/data/config';
import { createMemoryRepos, type WithId } from '@/data/repos';
import { renderStream, shiftPose, standing } from '@/eval/synth';
import { createPrivacyController } from '@/hub/commandHandler';
import { createPipeline } from '@/hub/pipeline';
import { ALL_DAYS } from '@/rules/schedule';
import { NoteWriter } from '@/timeline/notes';
import type { Clock, PoseFrame, RuleDoc } from '@/types/app';
import { clearFeatureCache } from '@/vision/features';

const DOOR: Zone = { id: 'z-door', name: 'bathroom door', type: 'exit', points: [[0.78, 0], [1, 0], [1, 1], [0.78, 1]] };

/** Walks to the door, goes out of view for 25 s, comes back: `visits` times. */
function bathroomVisits(visits: number): PoseFrame[] {
  const cycle = 2000 + 2000 + 25_000 + 2000 + 2000;
  return renderStream(() => standing(), visits * cycle, { fps: 10, seed: 3 }).map(frame => {
    const p = frame.t % cycle;
    let x: number | null;
    if (p < 2000) x = 0.5;
    else if (p < 4000) x = 0.5 + 0.4 * ((p - 2000) / 2000);
    else if (p < 29_000) x = null;
    else if (p < 31_000) x = 0.9 - 0.4 * ((p - 29_000) / 2000);
    else x = 0.5;
    if (x === null) return { ...frame, poses: [] };
    const [rendered] = renderStream(() => shiftPose(standing(), x! - 0.5, 0), 1, { seed: frame.t });
    return { ...frame, poses: rendered!.poses };
  });
}

describe('pipeline counting rules', () => {
  it('counts each trip through the bathroom door into the timeline and the hub counters', async () => {
    clearFeatureCache();
    let now = 0;
    const epoch0 = Date.UTC(2026, 10, 30, 9, 0, 0);
    const clock: Clock = { now: () => now, epochMs: () => epoch0 + now };
    const repos = createMemoryRepos();
    const privacy = createPrivacyController(null, clock);
    const router: HybridRouter = {
      checkFall: vi.fn(async () => ({ action: 'watch' as const, decision: 'unconfirmed' as const, steps: [] })),
      checkVisualRule: vi.fn(async () => ({ answer: 'unclear' as const, reason: '', steps: [] })),
      askText: vi.fn() as never,
      writeNote: vi.fn(async () => ({ route: 'pose_only' as const, steps: [], latencyMs: 0 })),
    };
    const rule: RuleDoc = {
      id: 'count-bathroom', text: 'Count bathroom visits', state: 'active', cooldownMin: 10, urgent: false,
      createdBy: 'u', updatedAt: 0, version: 1,
      compiled: {
        clauses: [{
          event_type: 'left_through', zone_name: 'bathroom door', duration_min: null, visual_question: null,
          schedule: { all_day: true, start_hhmm: null, end_hhmm: null, days: [...ALL_DAYS] },
          count: { op: 'track', n: null },
        }],
        ambiguities: [], unsupported: [], human_summary: 'Count bathroom visits',
      },
    };
    let lastCounters: number[] = [];
    const frames = bathroomVisits(3);
    async function* source() { for (const f of frames) { now = f.t; yield f; } }
    const pipeline = createPipeline({
      clock, source: source(), router, repos, config: CONFIG_DEFAULTS, homeId: 'h', privacy,
      alerts: createAlertService({ repos, homeId: 'h', privacy, clock, notifyBrowser: false,
        getSettings: () => ({ cloudFramesAllowed: false, alertImagesEnabled: false, strictLocal: true }) }),
      noteWriter: new NoteWriter({ repos, homeId: 'h', clock }),
      getZones: () => [DOOR],
      getRules: () => [rule],
      getTimezone: () => 'UTC',
      getPolicy: () => ({ cloudFramesAllowed: false, privacy: false, strictLocal: true, cloudCapReached: false, frameCapReached: false }),
      onSnapshot: (s) => { lastCounters = s.ruleCounters.map(c => c.count); },
    });
    await pipeline.start();

    let notes: WithId<NoteDoc>[] = [];
    repos.notes.watchRange('h', 0, Number.MAX_SAFE_INTEGER, list => { notes = list; })();
    const counted = notes.filter(n => n.details?.trigger === 'rule_count').map(n => n.activity);
    expect(counted).toEqual([
      'went through the bathroom door (1st today)',
      'went through the bathroom door (2nd today)',
      'went through the bathroom door (3rd today)',
    ]);
    expect(lastCounters).toEqual([3]);
    // Counting only: no alerts.
    let alerts: unknown[] = [];
    repos.alerts.watch('h', list => { alerts = list; })();
    expect(alerts).toEqual([]);
  }, 60_000);
});
