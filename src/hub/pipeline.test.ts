import { FallDetector } from '@/detect/fall';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AlertDoc,
  HubStatusDoc,
  NoteDoc,
  Zone,
} from '@contract/types';
import type {
  Clock,
  DetectorEvent,
  Episode,
  FallVerdict,
  Policy,
  PoseFrame,
  RuleDoc,
} from '@/types/app';
import type { HybridRouter } from '@/ai/router';
import { createAlertService } from '@/alerts/alertService';
import { CONFIG_DEFAULTS } from '@/data/config';
import { createMemoryRepos, msToTimestamp, type WithId } from '@/data/repos';
import { FIXTURES, replayFixture } from '@/detect/__fixtures__';
import { createPrivacyController } from '@/hub/commandHandler';
import {
  HUB_VERSION,
  computeClockSkewMs,
  createHeartbeat,
  isClockSkewed,
} from '@/hub/heartbeat';
import {
  HUB_ID_STORAGE_KEY,
  acquireHubLeadership,
  getOrCreateHubId,
  isLeaseHeldByOtherHub,
} from '@/hub/leader';
import { createPipeline } from '@/hub/pipeline';
import { createWakeLockController } from '@/hub/wakeLock';
import { NoteWriter } from '@/timeline/notes';
import { clearFeatureCache } from '@/vision/features';

const HOME_ID = 'home-test-1';

const KITCHEN_ZONES: Zone[] = [
  {
    id: 'z-kitchen',
    name: 'kitchen',
    type: 'normal',
    points: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
  },
];

const DEFAULT_POLICY: Policy = {
  cloudFramesAllowed: true,
  privacy: false,
  strictLocal: false,
  cloudCapReached: false,
  frameCapReached: false,
};

function makeFakeClock(initialNow = 0, initialEpoch = 1_764_410_000_000) {
  let nowVal = initialNow;
  let epochVal = initialEpoch;
  return {
    clock: {
      now: () => nowVal,
      epochMs: () => epochVal,
    } satisfies Clock,
    setNow(ms: number) {
      nowVal = ms;
    },
    advance(ms: number) {
      nowVal += ms;
      epochVal += ms;
    },
  };
}

function makeFakeRouter(overrides: Partial<HybridRouter> = {}): HybridRouter {
  return {
    checkFall: vi.fn(async () => ({
      action: 'alert' as const,
      decision: 'confirmed_on_device' as const,
      steps: [
        {
          task: 'fall_check' as const,
          route: 'on_device' as const,
          result: 'fallen',
          latencyMs: 320,
          at: 1_764_410_005_500,
        },
      ],
      reasonText: 'Person lying on the kitchen floor.',
    })),
    checkVisualRule: vi.fn(async () => ({
      answer: 'no' as const,
      reason: 'Not observed.',
      steps: [],
    })),
    askText: vi.fn(async () => ({
      value: undefined,
      route: 'on_device' as const,
      steps: [],
      latencyMs: 100,
    })),
    writeNote: vi.fn(async () => ({
      route: 'pose_only' as const,
      steps: [],
      latencyMs: 0,
    })),
    ...overrides,
  };
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

describe('Hub Pipeline', () => {
  beforeEach(() => {
    clearFeatureCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('replays fall fixture with fake router -> single confirmed_on_device alert + timeline note', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(0, 1_764_410_000_000);
    const privacy = createPrivacyController(null, clock);
    const router = makeFakeRouter();

    const alerts = createAlertService({
      repos,
      homeId: HOME_ID,
      getSettings: () => ({
        cloudFramesAllowed: true,
        alertImagesEnabled: false,
        strictLocal: false,
      }),
      privacy,
      clock,
      notifyBrowser: false,
    });

    const noteWriter = new NoteWriter({
      repos,
      homeId: HOME_ID,
      clock,
    });

    const openedEpisodes: Episode[] = [];
    const createdAlerts: string[] = [];
    const grabFrame = vi.fn(async () => ({
      base64: 'ZmFrZS1qcGVnLWZyYW1l',
      bytes: 15,
    }));

    const pipeline = createPipeline({
      clock,
      source: replayFixture('fall'),
      router,
      alerts,
      noteWriter,
      repos,
      config: CONFIG_DEFAULTS,
      homeId: HOME_ID,
      getZones: () => KITCHEN_ZONES,
      getPolicy: () => DEFAULT_POLICY,
      getTimezone: () => 'UTC',
      privacy,
      grabFrame,
      onEpisodeOpened: (ep) => openedEpisodes.push(ep),
      onAlertCreated: (alertId) => createdAlerts.push(alertId),
    });

    await pipeline.start();

    expect(openedEpisodes).toHaveLength(1);
    expect(openedEpisodes[0]!.zone).toBe('kitchen');
    expect(openedEpisodes[0]!.poseScore).toBeGreaterThanOrEqual(0.8);

    // Exactly one alert per episode (invariant A4)
    expect(createdAlerts).toHaveLength(1);

    let storedAlerts: WithId<AlertDoc>[] = [];
    const unsubAlerts = repos.alerts.watch(HOME_ID, (list) => {
      storedAlerts = list;
    });
    unsubAlerts();

    expect(storedAlerts).toHaveLength(1);
    expect(storedAlerts[0]!.id).toBe(createdAlerts[0]);
    expect(storedAlerts[0]!.type).toBe('fall');
    expect(storedAlerts[0]!.severity).toBe('urgent');
    expect(storedAlerts[0]!.status).toBe('open');
    expect(storedAlerts[0]!.decision).toBe('confirmed_on_device');
    expect(storedAlerts[0]!.zone).toBe('kitchen');
    expect(storedAlerts[0]!.route.steps).toHaveLength(1);
    expect(storedAlerts[0]!.route.steps[0]!.route).toBe('on_device');

    expect(router.checkFall).toHaveBeenCalledTimes(1);
    expect(grabFrame).toHaveBeenCalled();

    let storedNotes: WithId<NoteDoc>[] = [];
    const unsubNotes = repos.notes.watchRange(
      HOME_ID,
      0,
      Number.MAX_SAFE_INTEGER,
      (list) => {
        storedNotes = list;
      },
    );
    unsubNotes();

    expect(storedNotes.some((n) => n.activity === 'possible fall detected')).toBe(true);
    expect(storedNotes.some((n) => n.concern === 'high')).toBe(true);
  });

  it('Rule A: when router.checkFall throws, fall alert is STILL created with decision unconfirmed', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(0, 1_764_410_000_000);
    const privacy = createPrivacyController(null, clock);
    const router = makeFakeRouter({
      checkFall: vi.fn(async () => {
        throw new Error('On-device model crashed unexpectedly');
      }),
    });

    const alerts = createAlertService({
      repos,
      homeId: HOME_ID,
      getSettings: () => ({
        cloudFramesAllowed: true,
        alertImagesEnabled: false,
        strictLocal: false,
      }),
      privacy,
      clock,
      notifyBrowser: false,
    });

    const noteWriter = new NoteWriter({ repos, homeId: HOME_ID, clock });
    const createdAlerts: string[] = [];

    const pipeline = createPipeline({
      clock,
      source: replayFixture('fall'),
      router,
      alerts,
      noteWriter,
      repos,
      config: CONFIG_DEFAULTS,
      homeId: HOME_ID,
      getZones: () => KITCHEN_ZONES,
      getPolicy: () => DEFAULT_POLICY,
      privacy,
      onAlertCreated: (id) => createdAlerts.push(id),
    });

    await pipeline.start();

    expect(createdAlerts).toHaveLength(1);

    let storedAlerts: WithId<AlertDoc>[] = [];
    repos.alerts.watch(HOME_ID, (list) => {
      storedAlerts = list;
    })();

    expect(storedAlerts).toHaveLength(1);
    expect(storedAlerts[0]!.type).toBe('fall');
    expect(storedAlerts[0]!.severity).toBe('urgent');
    expect(storedAlerts[0]!.decision).toBe('unconfirmed');
  });

  it('Rule A: immediate alert fires BEFORE slow AI finishes, then updates in place', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(0, 1_764_410_000_000);
    const privacy = createPrivacyController(null, clock);

    let resolveAi!: (verdict: FallVerdict) => void;
    const aiDeferred = new Promise<FallVerdict>((res) => {
      resolveAi = res;
    });

    const router = makeFakeRouter({
      checkFall: vi.fn(() => aiDeferred),
    });

    const alerts = createAlertService({
      repos,
      homeId: HOME_ID,
      getSettings: () => ({
        cloudFramesAllowed: true,
        alertImagesEnabled: false,
        strictLocal: false,
      }),
      privacy,
      clock,
      notifyBrowser: false,
    });
    const noteWriter = new NoteWriter({ repos, homeId: HOME_ID, clock });

    let alertExistsBeforeAiResolved = false;
    let initialDecision: string | undefined;

    const pipeline = createPipeline({
      clock,
      source: replayFixture('fall'),
      router,
      alerts,
      noteWriter,
      repos,
      config: CONFIG_DEFAULTS,
      homeId: HOME_ID,
      getZones: () => KITCHEN_ZONES,
      getPolicy: () => DEFAULT_POLICY,
      privacy,
      onAlertCreated: (alertId) => {
        void repos.alerts.get(HOME_ID, alertId).then((doc) => {
          alertExistsBeforeAiResolved = Boolean(doc);
          initialDecision = doc?.decision;
          // Now let the slow cloud check finish
          resolveAi({
            action: 'alert',
            decision: 'confirmed_in_cloud',
            steps: [
              {
                task: 'fall_check',
                route: 'in_cloud',
                reason: 'unclear',
                result: 'fallen',
                latencyMs: 1100,
                imageBytes: 32_000,
                at: clock.epochMs(),
              },
            ],
            reasonText: 'Lying beside the counter.',
          });
        });
      },
    });

    await pipeline.start();

    expect(alertExistsBeforeAiResolved).toBe(true);
    expect(initialDecision).toBe('unconfirmed');

    let storedAlerts: WithId<AlertDoc>[] = [];
    repos.alerts.watch(HOME_ID, (list) => {
      storedAlerts = list;
    })();

    expect(storedAlerts).toHaveLength(1);
    expect(storedAlerts[0]!.decision).toBe('confirmed_in_cloud');
  });

  it('Review Focus #1: tab hidden writes hubStatus.state=limited; after 130 s hidden then visible fires fall_backstop immediately', async () => {
    const repos = createMemoryRepos();
    const { clock, setNow } = makeFakeClock(0, 1_764_410_000_000);
    const privacy = createPrivacyController(null, clock);
    const router = makeFakeRouter();

    const alerts = createAlertService({
      repos,
      homeId: HOME_ID,
      getSettings: () => ({
        cloudFramesAllowed: true,
        alertImagesEnabled: false,
        strictLocal: false,
      }),
      privacy,
      clock,
      notifyBrowser: false,
    });
    const noteWriter = new NoteWriter({ repos, homeId: HOME_ID, clock });

    // Controlled async iterable so we can hold the stream open while tab is hidden
    let releaseStream!: () => void;
    const holdOpen = new Promise<void>((res) => {
      releaseStream = res;
    });
    let reachedMidEpisode!: () => void;
    const midEpisodeReady = new Promise<void>((res) => {
      reachedMidEpisode = res;
    });

    async function* controlledFallSource(): AsyncGenerator<PoseFrame, void, void> {
      for (const frame of FIXTURES.fall) {
        setNow(frame.t);
        yield frame;
        if (frame.t >= 6500) {
          reachedMidEpisode();
          break;
        }
      }
      await holdOpen;
    }

    const events: DetectorEvent[] = [];
    const warnings: boolean[] = [];

    const pipeline = createPipeline({
      clock,
      source: controlledFallSource(),
      router,
      alerts,
      noteWriter,
      repos,
      config: CONFIG_DEFAULTS,
      homeId: HOME_ID,
      hubId: 'hub-living-room',
      getZones: () => KITCHEN_ZONES,
      getPolicy: () => DEFAULT_POLICY,
      privacy,
      onEvent: (ev) => events.push(ev),
      onVisibilityWarning: (hidden) => warnings.push(hidden),
    });

    const runPromise = pipeline.start();
    await midEpisodeReady;
    await flushMicrotasks();

    // Verify episode is currently open
    expect(events.some((e) => e.type === 'possible_fall')).toBe(true);
    expect(events.some((e) => e.type === 'fall_backstop')).toBe(false);

    // 1. Tab becomes hidden -> hubStatus immediately records state: 'limited'
    pipeline.handleVisibilityChange(true);
    await flushMicrotasks();

    expect(warnings).toEqual([true]);
    expect(pipeline.getSnapshot().tabHidden).toBe(true);
    expect(pipeline.getSnapshot().coverage.state).toBe('limited');

    let latestStatus: HubStatusDoc | null = null;
    repos.hubStatus.watch(HOME_ID, (s) => {
      latestStatus = s;
    })();
    expect(latestStatus).not.toBeNull();
    expect(latestStatus!.state).toBe('limited');
    expect(latestStatus!.hubId).toBe('hub-living-room');

    // 2. Simulate 130 seconds passing with ZERO new frames while tab is hidden
    const resumedNow = clock.now() + 130_000;
    setNow(resumedNow);

    // 3. Tab becomes visible again -> fall_backstop fires IMMEDIATELY without new frames
    pipeline.handleVisibilityChange(false);
    await flushMicrotasks();

    expect(warnings).toEqual([true, false]);
    expect(events.some((e) => e.type === 'fall_backstop')).toBe(true);
    expect(events.some((e) => e.type === 'no_movement')).toBe(true);

    releaseStream();
    await runPromise;

    let storedAlerts: WithId<AlertDoc>[] = [];
    repos.alerts.watch(HOME_ID, (list) => {
      storedAlerts = list;
    })();
    expect(storedAlerts).toHaveLength(1);
    expect(storedAlerts[0]!.decision).toBe('backstop_2min');
  });

  it('Privacy mode skips frame capture while Rule A still triggers fall alert', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(0, 1_764_410_000_000);
    const privacy = createPrivacyController(clock.epochMs() + 30 * 60_000, clock);
    const checkFall = vi.fn(async () => ({
      action: 'alert' as const,
      decision: 'unconfirmed' as const,
      steps: [
        {
          task: 'fall_check' as const,
          route: 'pose_only' as const,
          reason: 'policy_blocked' as const,
          result: 'privacy',
          at: clock.epochMs(),
        },
      ],
    }));
    const router = makeFakeRouter({ checkFall });
    const grabFrame = vi.fn(async () => ({ base64: 'SHOULD_NOT_BE_CALLED', bytes: 20 }));

    const alerts = createAlertService({
      repos,
      homeId: HOME_ID,
      getSettings: () => ({
        cloudFramesAllowed: true,
        alertImagesEnabled: true,
        strictLocal: false,
      }),
      privacy,
      clock,
      notifyBrowser: false,
    });
    const noteWriter = new NoteWriter({ repos, homeId: HOME_ID, clock });

    const pipeline = createPipeline({
      clock,
      source: replayFixture('fall'),
      router,
      alerts,
      noteWriter,
      repos,
      config: CONFIG_DEFAULTS,
      homeId: HOME_ID,
      getZones: () => KITCHEN_ZONES,
      getPolicy: () => DEFAULT_POLICY,
      privacy,
      grabFrame,
    });

    await pipeline.start();

    expect(grabFrame).not.toHaveBeenCalled();
    expect(checkFall).toHaveBeenCalledWith(
      expect.objectContaining({
        frames: [],
        policy: expect.objectContaining({ privacy: true }),
      }),
    );

    let storedAlerts: WithId<AlertDoc>[] = [];
    repos.alerts.watch(HOME_ID, (list) => {
      storedAlerts = list;
    })();
    expect(storedAlerts).toHaveLength(1);
    expect(storedAlerts[0]!.type).toBe('fall');
    expect(storedAlerts[0]!.hasImage).toBe(false);
  });

  it('replays help_hold fixture -> immediate help alert without calling AI', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(0, 1_764_410_000_000);
    const privacy = createPrivacyController(null, clock);
    const router = makeFakeRouter();

    const alerts = createAlertService({
      repos,
      homeId: HOME_ID,
      getSettings: () => ({
        cloudFramesAllowed: true,
        alertImagesEnabled: false,
        strictLocal: false,
      }),
      privacy,
      clock,
      notifyBrowser: false,
    });
    const noteWriter = new NoteWriter({ repos, homeId: HOME_ID, clock });

    const pipeline = createPipeline({
      clock,
      source: replayFixture('help_hold'),
      router,
      alerts,
      noteWriter,
      repos,
      config: CONFIG_DEFAULTS,
      homeId: HOME_ID,
      getZones: () => KITCHEN_ZONES,
      getPolicy: () => DEFAULT_POLICY,
      privacy,
    });

    await pipeline.start();

    expect(router.checkFall).not.toHaveBeenCalled();
    let storedAlerts: WithId<AlertDoc>[] = [];
    repos.alerts.watch(HOME_ID, (list) => {
      storedAlerts = list;
    })();
    expect(storedAlerts).toHaveLength(1);
    expect(storedAlerts[0]!.type).toBe('help');
    expect(storedAlerts[0]!.decision).toBe('pose_only');
  });

  it('evaluates custom rule with visual_question through router.checkVisualRule', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(0, 1_764_410_000_000);
    const privacy = createPrivacyController(null, clock);
    const checkVisualRule = vi.fn(async () => ({
      answer: 'yes' as const,
      reason: 'Standing right beside the stove.',
      steps: [
        {
          task: 'visual_rule' as const,
          route: 'on_device' as const,
          result: 'yes',
          latencyMs: 280,
          at: clock.epochMs(),
        },
      ],
    }));
    const router = makeFakeRouter({ checkVisualRule });

    const stoveRule: RuleDoc = {
      id: 'rule-stove',
      text: 'Alert if someone is in the kitchen near the stove',
      compiled: {
        clauses: [
          {
            event_type: 'zone_entry',
            zone_name: 'kitchen',
            schedule: {
              all_day: true,
              start_hhmm: null,
              end_hhmm: null,
              days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
            },
            duration_min: null,
            visual_question: 'Is someone near the stove?',
          },
        ],
        ambiguities: [],
        unsupported: [],
        human_summary: 'Near stove in kitchen',
      },
      state: 'active',
      cooldownMin: 10,
      urgent: false,
      builtIn: false,
      createdBy: 'owner-1',
      updatedAt: clock.epochMs(),
      version: 1,
    };

    const alerts = createAlertService({
      repos,
      homeId: HOME_ID,
      getSettings: () => ({
        cloudFramesAllowed: true,
        alertImagesEnabled: false,
        strictLocal: false,
      }),
      privacy,
      clock,
      notifyBrowser: false,
    });
    const noteWriter = new NoteWriter({ repos, homeId: HOME_ID, clock });

    const pipeline = createPipeline({
      clock,
      source: replayFixture('bend'),
      router,
      alerts,
      noteWriter,
      repos,
      config: CONFIG_DEFAULTS,
      homeId: HOME_ID,
      getZones: () => KITCHEN_ZONES,
      getRules: () => [stoveRule],
      getPolicy: () => DEFAULT_POLICY,
      privacy,
      grabFrame: async () => ({ base64: 'aW1hZ2U=', bytes: 5 }),
    });

    await pipeline.start();

    expect(checkVisualRule).toHaveBeenCalledWith(
      expect.objectContaining({
        question: 'Is someone near the stove?',
      }),
    );

    let storedAlerts: WithId<AlertDoc>[] = [];
    repos.alerts.watch(HOME_ID, (list) => {
      storedAlerts = list;
    })();
    expect(storedAlerts.some((a) => a.type === 'rule' && a.matchedRuleIds?.includes('rule-stove'))).toBe(true);
  });

  it('ignores tracks whose hip center lies inside an ignore zone across detectors and notes', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(0, 1_764_410_000_000);
    const privacy = createPrivacyController(null, clock);
    const router = makeFakeRouter();
    const alerts = createAlertService({
      repos,
      homeId: HOME_ID,
      getSettings: () => ({ cloudFramesAllowed: false, alertImagesEnabled: false, strictLocal: true }),
      privacy,
      clock,
      notifyBrowser: false,
    });
    const noteWriter = new NoteWriter({ repos, homeId: HOME_ID, clock });
    const events: string[] = [];

    // Full-frame ignore zone covering the TV/person in the help_gesture fixture
    const ignoreZones: Zone[] = [
      { id: 'z-tv', name: 'TV screen', type: 'ignore', points: [[0, 0], [1, 0], [1, 1], [0, 1]] },
    ];

    const pipeline = createPipeline({
      clock,
      source: replayFixture('help_hold'),
      router,
      alerts,
      noteWriter,
      repos,
      config: CONFIG_DEFAULTS,
      homeId: HOME_ID,
      getZones: () => ignoreZones,
      getPolicy: () => DEFAULT_POLICY,
      privacy,
      onEvent: (ev) => events.push(ev.type),
    });

    await pipeline.start();

    expect(events).not.toContain('person_arrived');
    expect(events).not.toContain('help_gesture');
    let storedAlerts: WithId<AlertDoc>[] = [];
    repos.alerts.watch(HOME_ID, (list) => { storedAlerts = list; })();
    expect(storedAlerts).toHaveLength(0);
  });

  it('stall watchdog marks coverage offline with fps=0 when frames stop arriving', async () => {
    vi.useFakeTimers();
    try {
      const repos = createMemoryRepos();
      const { clock, setNow } = makeFakeClock(0, 1_764_410_000_000);
      const privacy = createPrivacyController(null, clock);
      const router = makeFakeRouter();
      const alerts = createAlertService({
        repos,
        homeId: HOME_ID,
        getSettings: () => ({ cloudFramesAllowed: false, alertImagesEnabled: false, strictLocal: true }),
        privacy,
        clock,
        notifyBrowser: false,
      });
      const noteWriter = new NoteWriter({ repos, homeId: HOME_ID, clock });

      let releaseStream!: () => void;
      const stalledSource: AsyncIterable<PoseFrame> = {
        async *[Symbol.asyncIterator]() {
          yield { t: 1000, poses: [], meanLuma: 120 };
          await new Promise<void>((resolve) => { releaseStream = resolve; });
        },
      };

      const snapshots: Array<{ state: string; fps: number }> = [];
      const pipeline = createPipeline({
        clock,
        source: stalledSource,
        router,
        alerts,
        noteWriter,
        repos,
        config: CONFIG_DEFAULTS,
        homeId: HOME_ID,
        watchdogIntervalMs: 1000,
        getZones: () => [],
        getPolicy: () => DEFAULT_POLICY,
        privacy,
        onSnapshot: (snap) => snapshots.push({ state: snap.coverage.state, fps: snap.fps }),
      });

      setNow(1000);
      const runPromise = pipeline.start();
      await flushMicrotasks();

      // Advance clock & timers 6 seconds without any new frames
      setNow(7000);
      await vi.advanceTimersByTimeAsync(1500);

      expect(pipeline.getSnapshot().coverage.state).toBe('offline');
      expect(pipeline.getSnapshot().fps).toBe(0);
      expect(snapshots.some((s) => s.state === 'offline' && s.fps === 0)).toBe(true);

      pipeline.stop();
      releaseStream();
      await runPromise;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Hub utilities (leader, wakeLock, heartbeat)', () => {
  beforeEach(() => {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(HUB_ID_STORAGE_KEY);
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('getOrCreateHubId persists stable hubId in localStorage', () => {
    const id1 = getOrCreateHubId();
    const id2 = getOrCreateHubId();
    expect(id1).toMatch(/^hub_/);
    expect(id2).toBe(id1);
    expect(localStorage.getItem(HUB_ID_STORAGE_KEY)).toBe(id1);
  });

  it('acquireHubLeadership falls back gracefully without navigator.locks and arbitrates when present', async () => {
    const fallback = await acquireHubLeadership();
    expect(fallback.acquired).toBe(true);
    expect(() => fallback.release()).not.toThrow();

    // Simulate Web Locks API with exclusive in-memory lock table
    const heldLocks = new Set<string>();
    const fakeLocks = {
      request: async (
        name: string,
        opts: { ifAvailable?: boolean },
        cb: (lock: { name: string } | null) => Promise<void> | void,
      ) => {
        if (heldLocks.has(name)) {
          if (opts.ifAvailable) {
            await cb(null);
            return;
          }
        }
        heldLocks.add(name);
        try {
          await cb({ name });
        } finally {
          heldLocks.delete(name);
        }
      },
    };

    Object.defineProperty(navigator, 'locks', {
      value: fakeLocks,
      configurable: true,
    });

    const first = await acquireHubLeadership('test-lock');
    expect(first.acquired).toBe(true);

    const second = await acquireHubLeadership('test-lock');
    expect(second.acquired).toBe(false);

    first.release();
    await flushMicrotasks();

    const third = await acquireHubLeadership('test-lock');
    expect(third.acquired).toBe(true);
    third.release();

    Object.defineProperty(navigator, 'locks', {
      value: undefined,
      configurable: true,
    });
  });

  it('isLeaseHeldByOtherHub checks hubId and 2-minute TTL', () => {
    const now = 1_764_410_000_000;
    const activeOther: HubStatusDoc = {
      lastBeatAt: msToTimestamp(now - 60_000),
      hubId: 'hub-other',
      state: 'monitoring',
      camera: 'ok',
      ai: { text: 'ready', image: 'ready' },
      fps: 15,
      version: HUB_VERSION,
    };

    expect(isLeaseHeldByOtherHub(null, 'hub-me', now)).toBe(false);
    expect(isLeaseHeldByOtherHub(activeOther, 'hub-other', now)).toBe(false);
    expect(isLeaseHeldByOtherHub(activeOther, 'hub-me', now)).toBe(true);

    const staleOther: HubStatusDoc = {
      ...activeOther,
      lastBeatAt: msToTimestamp(now - 125_000),
    };
    expect(isLeaseHeldByOtherHub(staleOther, 'hub-me', now)).toBe(false);
  });

  it('createWakeLockController handles unsupported browsers and re-acquires on visibilitychange', async () => {
    const ctrlUnsupported = createWakeLockController();
    expect(await ctrlUnsupported.request()).toBe(false);
    expect(ctrlUnsupported.isActive()).toBe(false);
    await ctrlUnsupported.release();

    let released = false;
    const listeners = new Set<() => void>();
    const requestSpy = vi.fn(async () => {
      released = false;
      return {
        get released() {
          return released;
        },
        release: async () => {
          released = true;
          for (const l of listeners) l();
        },
        addEventListener: (_type: string, cb: () => void) => listeners.add(cb),
        removeEventListener: (_type: string, cb: () => void) => listeners.delete(cb),
      };
    });

    Object.defineProperty(navigator, 'wakeLock', {
      value: { request: requestSpy },
      configurable: true,
    });

    const ctrl = createWakeLockController();
    expect(await ctrl.request()).toBe(true);
    expect(ctrl.isActive()).toBe(true);
    expect(requestSpy).toHaveBeenCalledTimes(1);

    // Simulate OS releasing lock while backgrounded, then returning to visible
    released = true;
    for (const l of listeners) l();
    expect(ctrl.isActive()).toBe(false);

    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await flushMicrotasks();

    expect(requestSpy).toHaveBeenCalledTimes(2);
    expect(ctrl.isActive()).toBe(true);

    await ctrl.release();
    expect(ctrl.isActive()).toBe(false);

    Object.defineProperty(navigator, 'wakeLock', {
      value: undefined,
      configurable: true,
    });
  });

  it('heartbeat computes clock skew and writes hubStatus periodically with overrideState support', async () => {
    expect(computeClockSkewMs(1000, 121_000)).toBe(120_000);
    expect(isClockSkewed(1000, 121_000)).toBe(false);
    expect(isClockSkewed(1000, 121_001)).toBe(true);

    vi.useFakeTimers();
    const repos = createMemoryRepos();
    const beatSpy = vi.spyOn(repos.hubStatus, 'beat');

    const hb = createHeartbeat({
      homeId: HOME_ID,
      hubId: 'hub-1',
      repos,
      intervalMs: 30_000,
      getSnapshot: () => ({
        state: 'monitoring',
        camera: 'ok',
        ai: { text: 'ready', image: 'unavailable' },
        fps: 14.7,
      }),
    });

    hb.start();
    await flushMicrotasks();
    expect(beatSpy).toHaveBeenCalledTimes(1);
    expect(beatSpy).toHaveBeenLastCalledWith(
      HOME_ID,
      expect.objectContaining({
        hubId: 'hub-1',
        state: 'monitoring',
        version: HUB_VERSION,
        fps: 14.7,
      }),
    );

    vi.advanceTimersByTime(30_000);
    await flushMicrotasks();
    expect(beatSpy).toHaveBeenCalledTimes(2);

    await hb.beatNow('limited');
    expect(beatSpy).toHaveBeenLastCalledWith(
      HOME_ID,
      expect.objectContaining({
        state: 'limited',
      }),
    );

    hb.stop();
    vi.advanceTimersByTime(90_000);
    await flushMicrotasks();
    expect(beatSpy).toHaveBeenCalledTimes(3);
  });
});

describe('unexplained tracking loss', () => {
  it.each(['watch', 'error', 'seek'] as const)('requests a review without inventing a fall when the result is %s', async mode => {
    clearFeatureCache();
    const repos = createMemoryRepos();
    const {clock} = makeFakeClock();
    const privacy = createPrivacyController(null, clock);
    const router = makeFakeRouter({checkFall: vi.fn(async () => {
      if (mode === 'error') throw new Error('Model unavailable');
      return {action:'watch' as const, steps:[]};
    })});
    const alerts = createAlertService({repos, homeId:HOME_ID, privacy, clock, notifyBrowser:false, getSettings:()=>({cloudFramesAllowed:false, strictLocal:true, alertImagesEnabled:false})});
    const events: DetectorEvent[] = [];
    async function* source() {
      for (const t of [0,600,1200]) yield {...FIXTURES.fall[0]!, t};
      yield {t:3400, poses:[]};
      await flushMicrotasks(20);
      if (mode === 'seek') pipeline.resetTracking?.();
      yield {t:5600, poses:[]};
    }
    const pipeline = createPipeline({clock, source:source(), router, alerts, repos, noteWriter:new NoteWriter({repos,homeId:HOME_ID,clock}), config:CONFIG_DEFAULTS, homeId:HOME_ID, privacy, getZones:()=>[], getRules:()=>[], getPolicy:()=>({...DEFAULT_POLICY,strictLocal:true,cloudFramesAllowed:false}), grabFrame:async()=>({base64:'test',bytes:3}), onEvent: e=>events.push(e)});
    await pipeline.start();
    expect(events.some(e=>e.type==='tracking_lost')).toBe(true);
    expect(router.checkFall).toHaveBeenCalledTimes(1);
    expect(vi.mocked(router.checkFall).mock.calls[0]![0].poseScore).toBeLessThan(.8);
    let stored: WithId<AlertDoc>[] = [];
    repos.alerts.watch(HOME_ID, list=>{stored=list;})();
    expect(stored).toHaveLength(0);
  });
});

it.each(['posture_collapse', 'fast_drop'])('creates one check-in for a sustained %s even when AI is unavailable', async detail => {
  clearFeatureCache();
  const step = vi.spyOn(FallDetector.prototype, 'step').mockReturnValueOnce([{
    type: 'possible_fall', trackId: 'p1', t: 4000, episodeId: 'perspective-test',
    poseScore: 0.75, detail,
  }]).mockReturnValue([]);
  try {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock();
    const privacy = createPrivacyController(null, clock);
    const router = makeFakeRouter({ checkFall: vi.fn(async () => ({ action: 'watch' as const, steps: [] })) });
    const alerts = createAlertService({ repos, homeId: HOME_ID, privacy, clock, notifyBrowser: false,
      getSettings: () => ({ cloudFramesAllowed: false, strictLocal: true, alertImagesEnabled: false }) });
    async function* source() { yield { ...FIXTURES.fall[0]!, t: 4000 }; }
    const created = vi.fn();
    const pipeline = createPipeline({ clock, source: source(), router, alerts, repos,
      noteWriter: new NoteWriter({ repos, homeId: HOME_ID, clock }), config: CONFIG_DEFAULTS,
      homeId: HOME_ID, privacy, getZones: () => [], getPolicy: () => ({ ...DEFAULT_POLICY, strictLocal: true, cloudFramesAllowed: false }),
      onAlertCreated: created });
    await pipeline.start();
    let stored: WithId<AlertDoc>[] = [];
    repos.alerts.watch(HOME_ID, list => { stored = list; })();
    expect(created).toHaveBeenCalledTimes(1);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ decision: 'check_in', severity: 'check_in', hasImage: false });
    expect(stored[0]!.contextLine).not.toContain('AI thinks');
  } finally { step.mockRestore(); }
});
