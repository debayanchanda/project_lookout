import { describe, expect, it, vi } from 'vitest';
import type { AlertDoc, AnswerDoc, NoteDoc, RollupDoc } from '@contract/types';
import { createMemoryRepos } from '@/data/repos';
import { homeWallClockToEpochMs } from './timeParse';
import { REFUSAL_ANSWER, askQuestion, summarizeDay } from './ask';

const tz = 'Asia/Kolkata';
const at = (h: number, m: number) => homeWallClockToEpochMs(2026, 11, 29, h, m, 0, tz);

const SAMPLE_NOTES: NoteDoc[] = [
  {
    detectedAt: at(8, 15),
    untilAt: at(8, 35),
    serverAt: { seconds: Math.floor(at(8, 15) / 1000), nanoseconds: 0 },
    activity: 'making morning tea',
    posture: 'standing',
    zone: 'kitchen',
    concern: 'none',
    summary: 'Making morning tea in the kitchen.',
    source: 'on_device',
  },
  {
    detectedAt: at(12, 35),
    untilAt: at(12, 58),
    serverAt: { seconds: Math.floor(at(12, 35) / 1000), nanoseconds: 0 },
    activity: 'eating at the table',
    posture: 'sitting',
    zone: 'kitchen',
    concern: 'none',
    summary: 'Eating lunch at the kitchen table.',
    source: 'on_device',
  },
  {
    detectedAt: at(14, 10),
    untilAt: at(15, 0),
    serverAt: { seconds: Math.floor(at(14, 10) / 1000), nanoseconds: 0 },
    activity: 'taking a nap',
    posture: 'lying',
    zone: 'sofa',
    concern: 'none',
    summary: 'Taking an afternoon nap on the sofa.',
    source: 'on_device',
  },
];

const SAMPLE_ROLLUPS: RollupDoc[] = [
  { hourStart: at(8, 0), text: 'Up early, made morning tea.', source: 'on_device' },
];

describe('timeline/ask', () => {
  const now = at(16, 0);

  it('refuses identity and health diagnosis questions politely without calling AI (I8)', async () => {
    const repos = createMemoryRepos();
    const askText = vi.fn();

    for (const q of [
      'Does she seem depressed today?',
      'Who is that in the kitchen?',
      'Did she take her medication?',
    ]) {
      const res = await askQuestion({
        question: q,
        origin: 'hub',
        homeId: 'h1',
        uid: 'u1',
        tz,
        notes: SAMPLE_NOTES,
        rollups: SAMPLE_ROLLUPS,
        repos,
        askText,
        nowEpochMs: now,
      });
      expect(res.answer).toBe(REFUSAL_ANSWER);
      expect(res.source).toBe('blocked');
      expect(res.confidence).toBe('not_found');
    }

    expect(askText).not.toHaveBeenCalled();
  });

  it('hub origin answers directly via askText with parsed range and CONTRACT §7.1 context', async () => {
    const repos = createMemoryRepos();
    const askText = vi.fn().mockResolvedValue({
      value: {
        answer: 'She ate at the kitchen table from 12:35 to 12:58.',
        noteTimes: ['12:35'],
        confidence: 'found',
      },
      route: 'on_device',
      steps: [{ task: 'ask', route: 'on_device', latencyMs: 620, at: now }],
      latencyMs: 620,
    });

    const res = await askQuestion({
      question: 'When did she last eat?',
      origin: 'hub',
      homeId: 'h1',
      uid: 'u1',
      tz,
      notes: SAMPLE_NOTES,
      rollups: SAMPLE_ROLLUPS,
      repos,
      askText,
      nowEpochMs: now,
    });

    expect(askText).toHaveBeenCalledWith(
      'ask',
      expect.objectContaining({
        origin: 'hub',
        prompt: expect.stringContaining('12:35\u201312:58 | kitchen | eating at the table | none'),
      }),
    );
    expect(res.answer).toContain('12:35');
    expect(res.source).toBe('on_device');
    expect(res.defaultedRange).toBe(true);
    expect(res.viaHub).toBe(false);
  });

  it('caregiver_device origin returns Hub answer when Hub responds before timeout', async () => {
    const repos = createMemoryRepos();
    const askText = vi.fn();

    // Simulate Hub watching pending commands and answering immediately
    const unsub = repos.commands.watchPending('h1', (cmds) => {
      for (const cmd of cmds) {
        if (cmd.kind === 'ask') {
          const ans: AnswerDoc = {
            answer: 'She had lunch at 12:35 in the kitchen.',
            noteTimes: ['12:35'],
            confidence: 'found',
            source: 'on_device',
            latencyMs: 410,
            at: now + 50,
          };
          void repos.answers.put('h1', cmd.id, ans);
          void repos.commands.markDone('h1', cmd.id, 'done');
        }
      }
    });

    try {
      const res = await askQuestion({
        question: 'When did she last eat?',
        origin: 'caregiver_device',
        homeId: 'h1',
        uid: 'u-caregiver',
        tz,
        notes: SAMPLE_NOTES,
        rollups: SAMPLE_ROLLUPS,
        repos,
        askText,
        hubTimeoutMs: 500,
        nowEpochMs: now,
      });

      expect(res.viaHub).toBe(true);
      expect(res.source).toBe('on_device');
      expect(res.answer).toContain('12:35');
      expect(askText).not.toHaveBeenCalled();
    } finally {
      unsub();
    }
  });

  it('caregiver_device origin falls back to cloud after timeout and ignores late Hub answer (first answer wins)', async () => {
    const repos = createMemoryRepos();
    let capturedCmdId: string | null = null;
    const unsub = repos.commands.watchPending('h1', (cmds) => {
      if (cmds[0]) capturedCmdId = cmds[0].id;
    });

    const askText = vi.fn().mockImplementation(async () => {
      // Simulate Hub answering late AFTER timeout triggered cloud call
      if (capturedCmdId) {
        await repos.answers.put('h1', capturedCmdId, {
          answer: 'Late Hub answer that must be ignored.',
          noteTimes: ['08:15'],
          confidence: 'found',
          source: 'on_device',
          latencyMs: 9000,
          at: now + 9000,
        });
      }
      return {
        value: {
          answer: 'Cloud answer: she had lunch around 12:35.',
          noteTimes: ['12:35'],
          confidence: 'found',
        },
        route: 'in_cloud',
        steps: [{ task: 'ask', route: 'in_cloud', reason: 'caregiver_device', latencyMs: 850, at: now }],
        latencyMs: 850,
      };
    });

    try {
      const res = await askQuestion({
        question: 'When did she last eat?',
        origin: 'caregiver_device',
        homeId: 'h1',
        uid: 'u-caregiver',
        tz,
        notes: SAMPLE_NOTES,
        rollups: SAMPLE_ROLLUPS,
        repos,
        askText,
        hubTimeoutMs: 25,
        nowEpochMs: now,
      });

      expect(res.viaHub).toBe(false);
      expect(res.source).toBe('in_cloud');
      expect(res.answer).toContain('Cloud answer');
      expect(res.answer).not.toContain('Late Hub');
      expect(askText).toHaveBeenCalledTimes(1);
    } finally {
      unsub();
    }
  });

  it('appends nearest 3 notes context when confidence is not_found (I7)', async () => {
    const repos = createMemoryRepos();
    const askText = vi.fn().mockResolvedValue({
      value: {
        answer: "I didn't see anyone gardening today.",
        noteTimes: [],
        confidence: 'not_found',
      },
      route: 'on_device',
      steps: [],
      latencyMs: 300,
    });

    const res = await askQuestion({
      question: 'Did she do any gardening today?',
      origin: 'hub',
      homeId: 'h1',
      uid: 'u1',
      tz,
      notes: SAMPLE_NOTES,
      rollups: SAMPLE_ROLLUPS,
      repos,
      askText,
      nowEpochMs: now,
    });

    expect(res.confidence).toBe('not_found');
    expect(res.answer).toContain('Closest moments:');
    expect(res.answer).toContain('12:35');
    expect(res.noteTimes).toEqual(['08:15', '12:35', '14:10']);
  });

  it('summarizeDay builds summary prompt with notes and alerts', async () => {
    const alerts: AlertDoc[] = [
      {
        type: 'fall',
        severity: 'urgent',
        status: 'acknowledged',
        title: 'Possible fall in the kitchen',
        contextLine: 'Confirmed on-device',
        detectedAt: at(10, 15),
        serverAt: { seconds: Math.floor(at(10, 15) / 1000), nanoseconds: 0 },
        route: { steps: [] },
        hasImage: false,
        escalationLevel: 0,
        ackOutcome: 'real',
      },
    ];

    const askText = vi.fn().mockResolvedValue({
      value: {
        headline: 'Active morning and restful afternoon, with one acknowledged alert.',
        bullets: ['Made morning tea at 08:15', 'Had lunch at 12:35', 'Napped on the sofa 14:10–15:00'],
        concerns: ['Possible fall in the kitchen at 10:15 (acknowledged)'],
      },
      route: 'on_device',
      steps: [{ task: 'summary', route: 'on_device', latencyMs: 500, at: now }],
      latencyMs: 500,
    });

    const res = await summarizeDay({
      notes: SAMPLE_NOTES,
      rollups: SAMPLE_ROLLUPS,
      alerts,
      tz,
      askText,
      nowEpochMs: now,
    });

    expect(res.route).toBe('on_device');
    expect(res.value.bullets).toHaveLength(3);
    expect(res.value.concerns).toHaveLength(1);
    expect(askText).toHaveBeenCalledWith(
      'summary',
      expect.objectContaining({
        prompt: expect.stringContaining('Possible fall in the kitchen'),
      }),
    );
  });
});
