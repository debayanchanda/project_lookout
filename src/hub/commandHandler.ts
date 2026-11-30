/**
 * Home Hub remote command handler for caregiver portal & mobile commands
 * (`ask` and `privacy` per Spec §9.3, §9.5, CONTRACT §7 & §9).
 */
import type {
  AnswerDoc,
  AskOutput,
  CommandDoc,
  NoteDoc,
  RollupDoc,
  Zone,
} from '@contract/types';
import {
  systemClock,
  type Clock,
  type PrivacyController,
} from '@/types/app';
import type { HybridRouter } from '@/ai/router';
import { COPY } from '@/alerts/copy';
import type { LookoutRepos } from '@/data/repos';
import {
  DEFAULT_ASK_MAX_TOKENS,
  REFUSAL_ANSWER,
  isDisallowedAskQuestion,
} from '@/timeline/ask';
import { buildAskContext } from '@/timeline/askContext';
import { formatHomeTime, parseTimeRange } from '@/timeline/timeParse';

const EN_DASH = '\u2013';

export interface PrivacyStateController extends PrivacyController {
  setUntil(untilMs: number | null): void;
}

/**
 * Lightweight stateful PrivacyController helper for the Hub runtime and tests.
 */
export function createPrivacyController(
  initialUntilMs: number | null = null,
  clock: Clock = systemClock,
): PrivacyStateController {
  let until: number | null = initialUntilMs;

  return {
    active(): boolean {
      if (until === null) return false;
      if (clock.epochMs() >= until) {
        until = null;
        return false;
      }
      return true;
    },
    untilMs(): number | null {
      if (!this.active()) return null;
      return until;
    },
    setUntil(untilMs: number | null): void {
      until = untilMs;
    },
  };
}

export interface CommandHandlerDeps {
  homeId: string;
  repos: LookoutRepos;
  router: HybridRouter;
  getHome: () => { timezone: string; zones: Zone[] };
  getNotesAndRollups: () => Promise<{ notes: NoteDoc[]; rollups: RollupDoc[] }>;
  onPrivacyChange?: (untilMs: number | null) => void;
  clock?: Clock;
  maxTokens?: number;
}

export interface CommandHandlerHandle {
  stop(): void;
  handleCommand(id: string, cmd: CommandDoc): Promise<void>;
}

function coerceAskOutput(raw: unknown): AskOutput {
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<AskOutput>;
    const answer =
      typeof obj.answer === 'string' && obj.answer.trim().length > 0
        ? obj.answer.trim()
        : COPY.askNotFound;
    const noteTimes = Array.isArray(obj.noteTimes)
      ? obj.noteTimes
          .filter((t): t is string => typeof t === 'string' && /^\d{2}:\d{2}$/.test(t.trim()))
          .map((t) => t.trim())
          .slice(0, 10)
      : [];
    const confidence =
      obj.confidence === 'found' ||
      obj.confidence === 'partial' ||
      obj.confidence === 'not_found'
        ? obj.confidence
        : 'not_found';
    return { answer, noteTimes, confidence };
  }

  return {
    answer: COPY.askNotFound,
    noteTimes: [],
    confidence: 'not_found',
  };
}

function findNearestNotes(
  notes: NoteDoc[],
  range: { from: number; to: number },
  limit = 3,
): NoteDoc[] {
  if (notes.length === 0) return [];
  const midpoint = (range.from + range.to) / 2;
  return [...notes]
    .sort((a, b) => {
      const distA = Math.abs((a.detectedAt + a.untilAt) / 2 - midpoint);
      const distB = Math.abs((b.detectedAt + b.untilAt) / 2 - midpoint);
      return distA - distB;
    })
    .slice(0, limit)
    .sort((a, b) => a.detectedAt - b.detectedAt);
}

function enrichNotFoundAnswer(
  output: AskOutput,
  notes: NoteDoc[],
  range: { from: number; to: number },
  tz: string,
): AskOutput {
  if (output.confidence !== 'not_found') return output;

  const nearest = findNearestNotes(notes, range, 3);
  if (nearest.length === 0) return output;

  const nearestTimes = nearest.map((n) => formatHomeTime(n.detectedAt, tz));
  const alreadyMentionsAny = nearestTimes.some((t) => output.answer.includes(t));

  if (alreadyMentionsAny) {
    return {
      ...output,
      noteTimes: output.noteTimes.length > 0 ? output.noteTimes : nearestTimes,
    };
  }

  const moments = nearest
    .map((n) => `${formatHomeTime(n.detectedAt, tz)} (${n.activity})`)
    .join(', ');
  const baseAnswer = output.answer.trim();
  const answer = baseAnswer.endsWith(':')
    ? `${baseAnswer} ${moments}.`
    : `${baseAnswer} Closest moments: ${moments}.`;

  return {
    answer,
    noteTimes: output.noteTimes.length > 0 ? output.noteTimes : nearestTimes,
    confidence: 'not_found',
  };
}

/**
 * Watches `homes/{homeId}/commands` (`status == 'pending'`) and executes incoming
 * `ask` and `privacy` commands on the Home Hub.
 */
export function startCommandHandler(deps: CommandHandlerDeps): CommandHandlerHandle {
  const clock = deps.clock ?? systemClock;
  const maxTokens = deps.maxTokens ?? DEFAULT_ASK_MAX_TOKENS;

  let stopped = false;
  const inFlight = new Set<string>();
  const completed = new Set<string>();

  async function handleAskCommand(
    id: string,
    cmd: Extract<CommandDoc, { kind: 'ask' }>,
  ): Promise<void> {
    const question = cmd.payload.question.trim();
    const nowEpochMs = clock.epochMs();

    if (isDisallowedAskQuestion(question)) {
      const refusalDoc: AnswerDoc = {
        answer: REFUSAL_ANSWER,
        noteTimes: [],
        confidence: 'not_found',
        source: 'blocked',
        latencyMs: 0,
        at: nowEpochMs,
      };
      await deps.repos.answers.put(deps.homeId, id, refusalDoc);
      await deps.repos.commands.markDone(deps.homeId, id, 'done');
      return;
    }

    const { timezone } = deps.getHome();
    const { notes, rollups } = await deps.getNotesAndRollups();

    const parsed = parseTimeRange(question, nowEpochMs, timezone);
    const hasExplicitRange =
      typeof cmd.payload.rangeStart === 'number' &&
      typeof cmd.payload.rangeEnd === 'number' &&
      Number.isFinite(cmd.payload.rangeStart) &&
      Number.isFinite(cmd.payload.rangeEnd) &&
      cmd.payload.rangeEnd >= cmd.payload.rangeStart;

    const range = hasExplicitRange
      ? { from: cmd.payload.rangeStart!, to: cmd.payload.rangeEnd! }
      : { from: parsed.from, to: parsed.to };

    const context = buildAskContext(
      notes,
      rollups,
      range,
      timezone,
      maxTokens,
      nowEpochMs,
    );

    const prompt = [
      context.text,
      '',
      `Question (${parsed.label}): ${question}`,
    ].join('\n');

    const res = await deps.router.askText('ask', {
      prompt,
      origin: 'hub',
    });

    const output = enrichNotFoundAnswer(
      coerceAskOutput(res.value),
      notes,
      range,
      timezone,
    );

    const answerDoc: AnswerDoc = {
      answer: output.answer,
      noteTimes: output.noteTimes,
      confidence: output.confidence,
      source: res.route,
      latencyMs: res.latencyMs,
      at: clock.epochMs(),
    };

    await deps.repos.answers.put(deps.homeId, id, answerDoc);
    await deps.repos.commands.markDone(deps.homeId, id, 'done');
  }

  async function handlePrivacyCommand(
    id: string,
    cmd: Extract<CommandDoc, { kind: 'privacy' }>,
  ): Promise<void> {
    const minutes = cmd.payload.minutes;
    const nowEpochMs = clock.epochMs();
    const untilMs = minutes === 0 ? null : nowEpochMs + minutes * 60_000;

    await deps.repos.homes.setPrivacyUntil(deps.homeId, untilMs);
    deps.onPrivacyChange?.(untilMs);

    const { timezone } = deps.getHome();
    if (untilMs !== null) {
      const startTime = formatHomeTime(nowEpochMs, timezone);
      const endTime = formatHomeTime(untilMs, timezone);
      await deps.repos.notes.create(deps.homeId, {
        detectedAt: nowEpochMs,
        untilAt: untilMs,
        activity: `Privacy mode ${startTime}${EN_DASH}${endTime}`,
        posture: 'unclear',
        concern: 'none',
        summary: `Privacy mode ${startTime}${EN_DASH}${endTime}: video hidden, safety alerts still on.`,
        source: 'pose_only',
      });
    } else {
      const endTime = formatHomeTime(nowEpochMs, timezone);
      await deps.repos.notes.create(deps.homeId, {
        detectedAt: nowEpochMs,
        untilAt: nowEpochMs,
        activity: 'Privacy mode ended',
        posture: 'unclear',
        concern: 'none',
        summary: `Privacy mode ended at ${endTime}.`,
        source: 'pose_only',
      });
    }

    await deps.repos.commands.markDone(deps.homeId, id, 'done');
  }

  async function handleCommand(id: string, cmd: CommandDoc): Promise<void> {
    if (inFlight.has(id) || completed.has(id)) {
      return;
    }

    inFlight.add(id);
    try {
      if (cmd.kind === 'ask') {
        await handleAskCommand(id, cmd);
      } else if (cmd.kind === 'privacy') {
        await handlePrivacyCommand(id, cmd);
      } else {
        await deps.repos.commands.markDone(deps.homeId, id, 'failed');
      }
      completed.add(id);
    } catch {
      completed.add(id);
      try {
        await deps.repos.commands.markDone(deps.homeId, id, 'failed');
      } catch {
        // Ignore secondary write failure when marking command failed.
      }
    } finally {
      inFlight.delete(id);
    }
  }

  const unsubscribe = deps.repos.commands.watchPending(deps.homeId, (cmds) => {
    if (stopped) return;
    for (const cmd of cmds) {
      if (!inFlight.has(cmd.id) && !completed.has(cmd.id)) {
        void handleCommand(cmd.id, cmd);
      }
    }
  });

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      unsubscribe();
    },
    handleCommand,
  };
}
