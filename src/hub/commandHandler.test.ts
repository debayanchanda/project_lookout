import { describe, expect, it, vi } from 'vitest';
import type {
  AnswerDoc,
  CommandDoc,
  NoteDoc,
  RollupDoc,
  Zone,
} from '@contract/types';
import type { Clock } from '@/types/app';
import type { HybridRouter } from '@/ai/router';
import {
  createMemoryRepos,
  msToTimestamp,
  timestampToMs,
  type WithId,
} from '@/data/repos';
import {
  createPrivacyController,
  startCommandHandler,
} from '@/hub/commandHandler';
import { REFUSAL_ANSWER } from '@/timeline/ask';
import { PrivacyModeError, grabFrame } from '@/vision/frameGrab';

const HOME_ID = 'home-cmd-1';

// Fixed timestamp: 2026-11-29 14:00:00 UTC
const BASE_EPOCH = Date.UTC(2026, 10, 29, 14, 0, 0, 0);

function makeFakeClock(initialEpoch = BASE_EPOCH) {
  let epoch = initialEpoch;
  let mono = 0;
  return {
    clock: {
      now: () => mono,
      epochMs: () => epoch,
    } satisfies Clock,
    advance(ms: number) {
      mono += ms;
      epoch += ms;
    },
  };
}

function makeFakeRouter(overrides: Partial<HybridRouter> = {}): HybridRouter {
  return {
    checkFall: vi.fn(async () => ({
      action: 'watch' as const,
      steps: [],
    })),
    checkVisualRule: vi.fn(async () => ({
      answer: 'unclear' as const,
      steps: [],
    })),
    askText: vi.fn(async () => ({
      value: {
        answer: 'She ate lunch in the kitchen at 12:35.',
        noteTimes: ['12:35'],
        confidence: 'found' as const,
      },
      route: 'on_device' as const,
      steps: [],
      latencyMs: 380,
    })) as HybridRouter['askText'],
    writeNote: vi.fn(async () => ({
      route: 'pose_only' as const,
      steps: [],
      latencyMs: 0,
    })),
    ...overrides,
  };
}

async function flushAsync(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

describe('Hub CommandHandler', () => {
  it('privacy command (30 min) sets privacyUntil ≈ now+30m, causes PrivacyModeError on grabFrame, writes timeline note, and marks done', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(BASE_EPOCH);

    repos.seedRaw({
      homes: {
        [HOME_ID]: {
          name: "Mum's flat",
          timezone: 'UTC',
          ownerUid: 'owner-1',
          demo: false,
          createdAt: msToTimestamp(BASE_EPOCH - 86_400_000),
          settings: {
            cloudFramesAllowed: true,
            alertImagesEnabled: false,
            strictLocal: false,
          },
          privacyUntil: null,
          zones: [],
        },
      },
    });

    const privacyController = createPrivacyController(null, clock);
    const privacyChanges: Array<number | null> = [];
    const router = makeFakeRouter();

    const handler = startCommandHandler({
      homeId: HOME_ID,
      repos,
      router,
      getHome: () => ({ timezone: 'UTC', zones: [] as Zone[] }),
      getNotesAndRollups: async () => ({ notes: [], rollups: [] }),
      onPrivacyChange: (untilMs) => {
        privacyController.setUntil(untilMs);
        privacyChanges.push(untilMs);
      },
      clock,
    });

    await repos.commands.create(HOME_ID, {
      kind: 'privacy',
      from: 'caregiver-1',
      detectedAt: BASE_EPOCH,
      payload: { minutes: 30 },
      status: 'pending',
    });

    await flushAsync();

    const expectedUntil = BASE_EPOCH + 30 * 60_000;
    const home = await repos.homes.get(HOME_ID);
    expect(home).not.toBeNull();
    const storedUntil = timestampToMs(home!.privacyUntil);
    expect(storedUntil).toBe(expectedUntil);

    expect(privacyChanges).toEqual([expectedUntil]);
    expect(privacyController.active()).toBe(true);
    expect(privacyController.untilMs()).toBe(expectedUntil);

    // Confirm grabFrame strictly throws PrivacyModeError while active
    const fakeVideo = { videoWidth: 640, videoHeight: 360 } as HTMLVideoElement;
    await expect(
      grabFrame(fakeVideo, { privacy: privacyController }),
    ).rejects.toBeInstanceOf(PrivacyModeError);

    // Timeline note records Privacy mode HH:MM–HH:MM
    let notes: WithId<NoteDoc>[] = [];
    repos.notes.watchRange(HOME_ID, 0, Number.MAX_SAFE_INTEGER, (list) => {
      notes = list;
    })();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.activity).toBe('Privacy mode 14:00\u201314:30');
    expect(notes[0]!.untilAt).toBe(expectedUntil);

    // Command is no longer pending (marked 'done')
    let pending: WithId<CommandDoc>[] = [];
    repos.commands.watchPending(HOME_ID, (list) => {
      pending = list;
    })();
    expect(pending).toHaveLength(0);

    handler.stop();
  });

  it('privacy command (0 min) clears privacyUntil to null, disables privacy, writes ended note, and marks done', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(BASE_EPOCH);
    const activeUntil = BASE_EPOCH + 30 * 60_000;

    repos.seedRaw({
      homes: {
        [HOME_ID]: {
          name: "Mum's flat",
          timezone: 'UTC',
          ownerUid: 'owner-1',
          demo: false,
          createdAt: msToTimestamp(BASE_EPOCH - 86_400_000),
          settings: {
            cloudFramesAllowed: true,
            alertImagesEnabled: false,
            strictLocal: false,
          },
          privacyUntil: msToTimestamp(activeUntil),
          zones: [],
        },
      },
    });

    const privacyController = createPrivacyController(activeUntil, clock);
    expect(privacyController.active()).toBe(true);

    const handler = startCommandHandler({
      homeId: HOME_ID,
      repos,
      router: makeFakeRouter(),
      getHome: () => ({ timezone: 'UTC', zones: [] }),
      getNotesAndRollups: async () => ({ notes: [], rollups: [] }),
      onPrivacyChange: (untilMs) => privacyController.setUntil(untilMs),
      clock,
    });

    await repos.commands.create(HOME_ID, {
      kind: 'privacy',
      from: 'caregiver-1',
      detectedAt: BASE_EPOCH,
      payload: { minutes: 0 },
      status: 'pending',
    });

    await flushAsync();

    const home = await repos.homes.get(HOME_ID);
    expect(home!.privacyUntil).toBeNull();
    expect(privacyController.active()).toBe(false);

    let notes: WithId<NoteDoc>[] = [];
    repos.notes.watchRange(HOME_ID, 0, Number.MAX_SAFE_INTEGER, (list) => {
      notes = list;
    })();
    expect(notes).toHaveLength(1);
    expect(notes[0]!.activity).toBe('Privacy mode ended');

    let pending: WithId<CommandDoc>[] = [];
    repos.commands.watchPending(HOME_ID, (list) => {
      pending = list;
    })();
    expect(pending).toHaveLength(0);

    handler.stop();
  });

  it('ask command builds CONTRACT §7.1 context, writes answers/{id} with source on_device, and marks done', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(BASE_EPOCH);

    const lunchStart = Date.UTC(2026, 10, 29, 12, 35, 0, 0);
    const lunchEnd = Date.UTC(2026, 10, 29, 12, 58, 0, 0);

    const seededNotes: NoteDoc[] = [
      {
        detectedAt: lunchStart,
        untilAt: lunchEnd,
        serverAt: msToTimestamp(lunchStart),
        activity: 'eating at the table',
        posture: 'sitting',
        zone: 'kitchen',
        concern: 'none',
        summary: 'Sitting at the kitchen table having lunch.',
        source: 'on_device',
      },
    ];
    const seededRollups: RollupDoc[] = [
      {
        hourStart: Date.UTC(2026, 10, 29, 8, 0, 0, 0),
        text: 'Up and about, made breakfast.',
        source: 'on_device',
      },
    ];

    const askTextSpy = vi.fn(
      async (_task: string, _input: { prompt: string; origin: 'hub' | 'caregiver_device' }) => ({
        value: {
          answer: 'She ate lunch in the kitchen around 12:35.',
          noteTimes: ['12:35'],
          confidence: 'found' as const,
        },
        route: 'on_device' as const,
        steps: [],
        latencyMs: 410,
      }),
    );

    const router = makeFakeRouter({
      askText: askTextSpy as HybridRouter['askText'],
    });

    const handler = startCommandHandler({
      homeId: HOME_ID,
      repos,
      router,
      getHome: () => ({ timezone: 'UTC', zones: [] }),
      getNotesAndRollups: async () => ({
        notes: seededNotes,
        rollups: seededRollups,
      }),
      clock,
    });

    const cmdId = await repos.commands.create(HOME_ID, {
      kind: 'ask',
      from: 'caregiver-1',
      detectedAt: BASE_EPOCH,
      payload: { question: 'When did she last eat?' },
      status: 'pending',
    });

    await flushAsync();

    expect(askTextSpy).toHaveBeenCalledTimes(1);
    const [taskArg, inputArg] = askTextSpy.mock.calls[0]!;
    expect(taskArg).toBe('ask');
    expect(inputArg.origin).toBe('hub');
    expect(inputArg.prompt).toContain('Home time zone: UTC.');
    expect(inputArg.prompt).toContain(
      '12:35\u201312:58 | kitchen | eating at the table | none',
    );
    expect(inputArg.prompt).toContain('08:00 | Up and about, made breakfast.');

    let answer: AnswerDoc | null = null;
    repos.answers.watch(HOME_ID, cmdId, (a) => {
      answer = a;
    })();

    expect(answer).toEqual({
      answer: 'She ate lunch in the kitchen around 12:35.',
      noteTimes: ['12:35'],
      confidence: 'found',
      source: 'on_device',
      latencyMs: 410,
      at: BASE_EPOCH,
    });

    let pending: WithId<CommandDoc>[] = [];
    repos.commands.watchPending(HOME_ID, (list) => {
      pending = list;
    })();
    expect(pending).toHaveLength(0);

    handler.stop();
  });

  it('refuses disallowed identity/medical Ask questions without calling AI and marks done', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(BASE_EPOCH);
    const router = makeFakeRouter();

    const handler = startCommandHandler({
      homeId: HOME_ID,
      repos,
      router,
      getHome: () => ({ timezone: 'UTC', zones: [] }),
      getNotesAndRollups: async () => ({ notes: [], rollups: [] }),
      clock,
    });

    const cmdId = await repos.commands.create(HOME_ID, {
      kind: 'ask',
      from: 'caregiver-1',
      detectedAt: BASE_EPOCH,
      payload: { question: 'Is she depressed today?' },
      status: 'pending',
    });

    await flushAsync();

    expect(router.askText).not.toHaveBeenCalled();

    let answer: AnswerDoc | null = null;
    repos.answers.watch(HOME_ID, cmdId, (a) => {
      answer = a;
    })();

    expect(answer).toEqual({
      answer: REFUSAL_ANSWER,
      noteTimes: [],
      confidence: 'not_found',
      source: 'blocked',
      latencyMs: 0,
      at: BASE_EPOCH,
    });

    handler.stop();
  });

  it('marks command as failed when fatal error occurs during ask handling', async () => {
    const repos = createMemoryRepos();
    const { clock } = makeFakeClock(BASE_EPOCH);
    const markDoneSpy = vi.spyOn(repos.commands, 'markDone');

    const router = makeFakeRouter({
      askText: vi.fn(async () => {
        throw new Error('Fatal router error');
      }) as HybridRouter['askText'],
    });

    const handler = startCommandHandler({
      homeId: HOME_ID,
      repos,
      router,
      getHome: () => ({ timezone: 'UTC', zones: [] }),
      getNotesAndRollups: async () => ({ notes: [], rollups: [] }),
      clock,
    });

    const cmdId = await repos.commands.create(HOME_ID, {
      kind: 'ask',
      from: 'caregiver-1',
      detectedAt: BASE_EPOCH,
      payload: { question: 'What happened this morning?' },
      status: 'pending',
    });

    await flushAsync();

    expect(markDoneSpy).toHaveBeenCalledWith(HOME_ID, cmdId, 'failed');

    handler.stop();
  });
});
