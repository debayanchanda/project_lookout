import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPipeline } from '@/hub/pipeline';
import { createAlertService } from '@/alerts/alertService';
import { createMemoryRepos, createFirestoreRepos } from '@/data/repos';
import type { Functions } from 'firebase/functions';
import { uploadAlertImageCore } from '../../functions/src/uploadAlertImageLogic';
import { CONFIG_DEFAULTS } from '@/data/config';
import { createPrivacyController } from '@/hub/commandHandler';
import { NoteWriter } from '@/timeline/notes';
import { BUILT_IN_RULES } from '@/rules/engine';
import { replayFixture, FIXTURES } from '@/detect/__fixtures__';
import { clearFeatureCache } from '@/vision/features';
import type { HybridRouter } from '@/ai/router';
import type { PoseFrame, RuleDoc } from '@/types/app';
import { RuleEngine } from '@/rules/engine';
import { buildAskContext } from '@/timeline/askContext';

const callable = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('firebase/functions', async (original) => ({
  ...await original<typeof import('firebase/functions')>(),
  httpsCallable: () => callable.invoke,
}));

const epoch = Date.UTC(2026, 10, 29, 12);
const policy = { privacy: false, strictLocal: false, cloudFramesAllowed: false, cloudCapReached: false, frameCapReached: false };
function harness(source: AsyncIterable<PoseFrame>, rules: RuleDoc[]) {
  const repos = createMemoryRepos();
  const clock = { now: () => 0, epochMs: () => epoch };
  const privacy = createPrivacyController(null, clock);
  const router = {
    checkFall: vi.fn(async () => ({ action: 'alert', decision: 'unconfirmed', steps: [] })),
    checkVisualRule: vi.fn(), askText: vi.fn(), writeNote: vi.fn(),
  } as unknown as HybridRouter;
  const created = vi.fn();
  const alerts = createAlertService({ repos, homeId: 'review', clock, privacy,
    getSettings: () => ({ cloudFramesAllowed: false, strictLocal: false, alertImagesEnabled: false }),
    notifyBrowser: false, onAlertCreated: created });
  const pipeline = createPipeline({ source, clock, repos, alerts, router, homeId: 'review',
    config: CONFIG_DEFAULTS, privacy, getZones: () => [], getRules: () => rules,
    getTimezone: () => 'UTC', getPolicy: () => policy,
    noteWriter: new NoteWriter({ repos, homeId: 'review', clock }) });
  return { repos, pipeline, created };
}
async function* emptyFrames(end: number) {
  for (const t of [0, 10_000, end]) yield { t, poses: [], meanLuma: 128 };
}

describe('Live-home integration regressions', () => {
  beforeEach(() => clearFeatureCache());
  it('removes members through the privileged callable, not a forbidden document delete', async () => {
    callable.invoke.mockResolvedValue({ data: { ok: true } });
    const repos = createFirestoreRepos(null, {} as Functions, null);
    await repos.members.removeMember('review', 'caregiver');
    expect(callable.invoke).toHaveBeenCalledWith({ homeId: 'review', targetUid: 'caregiver' });
  });
  it('evaluates longer absence thresholds later without repeating a shorter rule', () => {
    const base = structuredClone(BUILT_IN_RULES.find(r => r.id === 'builtin-absence')!);
    const rules = [5, 60].map(duration => ({ ...base, id: `duration-${duration}`, builtIn: false,
      compiled: { ...base.compiled, clauses: base.compiled.clauses.map(c => ({ ...c, duration_min: duration })) } }));
    const engine = new RuleEngine();
    const evaluate = (minute: number) => engine.onEvent({ type: 'absence', trackId: 'home',
      t: minute * 60_000, absenceMin: minute, durationStartedAt: 0 },
      { rules, tz: 'UTC', nowEpochMs: epoch + minute * 60_000 });
    expect(evaluate(5)[0]?.matchedRuleIds).toEqual(['duration-5']);
    expect(evaluate(46)).toEqual([]);
    expect(evaluate(60)[0]?.matchedRuleIds).toEqual(['duration-60']);
    expect(evaluate(120)).toEqual([]);
  });
  it('retains recorded facts when Ask has no rollups and exceeds the local token budget', () => {
    const note = { detectedAt: epoch, untilAt: epoch, serverAt: { seconds: epoch / 1000, nanoseconds: 0 },
      activity: 'eating lunch', posture: 'sitting' as const, concern: 'none' as const,
      summary: 'Eating lunch', source: 'on_device' as const };
    const result = buildAskContext([note], [], { from: epoch - 1, to: epoch + 1 }, 'UTC', 1, epoch);
    expect(result.text).toContain('eating lunch');
    expect(result.overBudget).toBe(true);
    expect(result.usedRollupsOnly).toBe(false);
  });
  it('uploads an alert snapshot using the actual backend input and output contract', async () => {
    const jpeg = Buffer.from([255,216,255,224,0,4,0,0,255,192,0,9,8,0,1,0,1,1,17,255,217]).toString('base64');
    const deps = {
      getHome: async () => ({ timezone: 'UTC', settings: { cloudFramesAllowed: true, strictLocal: false, alertImagesEnabled: true }, privacyUntil: null }),
      getMemberRole: async () => 'hub' as const, alertExists: async () => true,
      savePrivateJpeg: vi.fn(async () => {}), markAlertHasImageAndRecordUsage: vi.fn(async () => {}), now: () => epoch,
    };
    // Sanity-check the backend accepts this JPEG under its documented contract.
    const valid = await uploadAlertImageCore(deps, { uid: 'hub' }, { homeId: 'review', alertId: 'fall', imageBase64: jpeg });
    expect(valid.hasImage).toBe(true);
    callable.invoke.mockImplementation(async (input) => ({ data: await uploadAlertImageCore(deps, { uid: 'hub' }, input) }));
    const repos = createFirestoreRepos(null, {} as Functions, null);
    expect(await repos.storage.uploadAlertImage('review', 'fall', jpeg)).toBe(true);
  });
  it('pausing the built-in absence rule stops absence alerts', async () => {
    const rules = structuredClone(BUILT_IN_RULES).map(r => ({ ...r, state: 'paused' as const }));
    const h = harness(emptyFrames(46 * 60_000), rules);
    await h.pipeline.start();
    expect(h.created.mock.calls.filter(([a]) => a.type === 'absence')).toHaveLength(0);
  });
  it('activates default absence protection before a new home has saved any rule overrides', async () => {
    const h = harness(emptyFrames(46 * 60_000), []);
    await h.pipeline.start();
    expect(h.created.mock.calls.filter(([a]) => a.type === 'absence')).toHaveLength(1);
  });
  it('an active five-minute absence rule fires at its configured threshold', async () => {
    const base = structuredClone(BUILT_IN_RULES.find(r => r.compiled.clauses.some(c => c.event_type === 'absence'))!);
    const custom: RuleDoc = { ...base, id: 'custom-five-minutes', builtIn: false, locked: false,
      compiled: { ...base.compiled, clauses: base.compiled.clauses.map(c => ({ ...c, duration_min: 5 })) } };
    const h = harness(emptyFrames(6 * 60_000), [custom]);
    await h.pipeline.start();
    expect(h.created).toHaveBeenCalled();
  });
  it('keeps processing frames and announces a fall before a queued database write resolves', async () => {
    let consumed = 0;
    async function* frames() { for await (const f of replayFixture('fall')) { consumed++; yield f; } }
    const h = harness(frames(), []);
    const create = h.repos.alerts.create.bind(h.repos.alerts);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let queued!: () => void;
    const queueReached = new Promise<void>(resolve => { queued = resolve; });
    h.repos.alerts.create = async (...args) => { queued(); await pending; return create(...args); };
    const run = h.pipeline.start();
    await queueReached;
    await new Promise(resolve => setTimeout(resolve, 30));
    const beforeRelease = { consumed, announced: h.created.mock.calls.length };
    release();
    await run;
    expect(beforeRelease).toEqual({ consumed: FIXTURES.fall.length, announced: 1 });
  });
});
