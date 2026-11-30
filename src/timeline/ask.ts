/**
 * Ask the timeline & Daily Summary orchestration (§9.3, §9.4, CONTRACT §7, I7, I8).
 *
 * Routing order:
 *  - Guardrail first (I8): politely refuses identity or medical/emotional diagnosis questions.
 *  - Hub origin: builds CONTRACT §7.1 context and calls `askText('ask', ...)` directly.
 *  - Caregiver portal origin: enqueues `commands/{id}` (`kind: 'ask'`), waits up to
 *    `hubTimeoutMs` (default 8000 ms) for `answers/{id}` from the Hub; if Hub answers
 *    in time, returns it (`viaHub: true`); otherwise falls back to cloud via
 *    `askText('ask', { prompt, origin: 'caregiver_device' })` and ignores any late Hub answer
 *    (first answer wins).
 */
import type {
  AlertDoc,
  AnswerDoc,
  AskOutput,
  InferenceRoute,
  NoteDoc,
  RollupDoc,
  RouteStep,
} from '@contract/types';
import type { SummaryOutput } from '@/types/app';
import { COPY } from '@/alerts/copy';
import type { LookoutRepos } from '@/data/repos';
import { buildAskContext } from './askContext';
import { formatHomeTime, parseTimeRange } from './timeParse';

export const REFUSAL_ANSWER = 'I can only describe what the camera saw.';
export const DEFAULT_HUB_ASK_TIMEOUT_MS = 8_000;
export const DEFAULT_ASK_MAX_TOKENS = 3_000;

const DISALLOWED_ASK_PATTERNS: RegExp[] = [
  // Identity questions
  /\b(who\s+(is|was)\s+(that|she|he|there|at\s+the\s+door|in\s+the\s+\w+)|is\s+it\s+(mum|mom|dad|grandma|grandpa|my\s+\w+)|what\s+is\s+(her|his|their)\s+name|identify\s+(the\s+person|her|him)|which\s+person)\b/i,
  // Health / medical / emotional diagnosis
  /\b(depress\w*|dement\w*|alzheimer\w*|diagnos\w*|stroke|heart\s+attack|blood\s+pressure|fever|illness|sick|medication|medicine|pills?|tablets?|anxious|anxiety|how\s+is\s+(she|he)\s+feeling|is\s+(she|he)\s+(sad|happy|angry|lonely|confused|okay\s+medically))\b/i,
];

export type AskTextFn = (
  task: 'ask' | 'summary',
  input: { prompt: string; origin: 'hub' | 'caregiver_device' },
) => Promise<{
  value?: unknown;
  route: InferenceRoute;
  steps: RouteStep[];
  latencyMs: number;
}>;

export interface AskQuestionDeps {
  question: string;
  origin: 'hub' | 'caregiver_device';
  homeId: string;
  uid: string;
  tz: string;
  notes: NoteDoc[];
  rollups: RollupDoc[];
  repos: LookoutRepos;
  askText: AskTextFn;
  hubTimeoutMs?: number;
  maxTokens?: number;
  nowEpochMs?: number;
}

export type AskQuestionResult = AnswerDoc & {
  steps: RouteStep[];
  rangeLabel: string;
  defaultedRange: boolean;
  viaHub?: boolean;
};

export interface SummarizeDayDeps {
  notes: NoteDoc[];
  rollups: RollupDoc[];
  alerts: AlertDoc[];
  tz: string;
  askText: AskTextFn;
  origin?: 'hub' | 'caregiver_device';
  maxTokens?: number;
  nowEpochMs?: number;
}

export function isDisallowedAskQuestion(question: string): boolean {
  return DISALLOWED_ASK_PATTERNS.some((re) => re.test(question));
}

function coerceAskOutput(raw: unknown): AskOutput {
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<AskOutput>;
    const answer = typeof obj.answer === 'string' && obj.answer.trim().length > 0
      ? obj.answer.trim()
      : COPY.askNotFound;
    const noteTimes = Array.isArray(obj.noteTimes)
      ? obj.noteTimes
          .filter((t): t is string => typeof t === 'string' && /^\d{2}:\d{2}$/.test(t.trim()))
          .map((t) => t.trim())
          .slice(0, 10)
      : [];
    const confidence =
      obj.confidence === 'found' || obj.confidence === 'partial' || obj.confidence === 'not_found'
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

function waitForHubAnswer(
  repos: LookoutRepos,
  homeId: string,
  commandId: string,
  timeoutMs: number,
): Promise<AnswerDoc | null> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsub: (() => void) | undefined;

    const finish = (answer: AnswerDoc | null) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      unsub?.();
      resolve(answer);
    };

    unsub = repos.answers.watch(homeId, commandId, (ans) => {
      if (ans) {
        finish(ans);
      }
    });

    timer = setTimeout(() => {
      finish(null);
    }, Math.max(0, timeoutMs));
  });
}

/**
 * Answers a plain-English caregiver question about the home's activity timeline.
 */
export async function askQuestion(deps: AskQuestionDeps): Promise<AskQuestionResult> {
  const nowEpochMs = deps.nowEpochMs ?? Date.now();
  const maxTokens = deps.maxTokens ?? DEFAULT_ASK_MAX_TOKENS;
  const hubTimeoutMs = deps.hubTimeoutMs ?? DEFAULT_HUB_ASK_TIMEOUT_MS;

  const range = parseTimeRange(deps.question, nowEpochMs, deps.tz);

  // I8 guardrail: refuse identity or health diagnosis questions politely
  if (isDisallowedAskQuestion(deps.question)) {
    return {
      answer: REFUSAL_ANSWER,
      noteTimes: [],
      confidence: 'not_found',
      source: 'blocked',
      latencyMs: 0,
      at: nowEpochMs,
      steps: [],
      rangeLabel: range.label,
      defaultedRange: range.defaulted,
    };
  }

  const context = buildAskContext(
    deps.notes,
    deps.rollups,
    { from: range.from, to: range.to },
    deps.tz,
    maxTokens,
    nowEpochMs,
  );

  const prompt = [
    context.text,
    '',
    `Question (${range.label}): ${deps.question.trim()}`,
  ].join('\n');

  // Caregiver portal/phone origin: try Home Hub via commands/{id} first (8 s timeout)
  if (deps.origin === 'caregiver_device') {
    let hubAnswer: AnswerDoc | null = null;
    try {
      const commandId = await deps.repos.commands.create(deps.homeId, {
        kind: 'ask',
        from: deps.uid,
        detectedAt: nowEpochMs,
        payload: {
          question: deps.question.trim(),
          rangeStart: range.from,
          rangeEnd: range.to,
        },
        status: 'pending',
      });
      hubAnswer = await waitForHubAnswer(
        deps.repos,
        deps.homeId,
        commandId,
        hubTimeoutMs,
      );
    } catch {
      // If command creation fails (e.g. offline/permissions), fall through to cloud askText
      hubAnswer = null;
    }

    if (hubAnswer) {
      const enriched = enrichNotFoundAnswer(
        {
          answer: hubAnswer.answer,
          noteTimes: hubAnswer.noteTimes,
          confidence: hubAnswer.confidence,
        },
        deps.notes,
        range,
        deps.tz,
      );
      return {
        ...hubAnswer,
        ...enriched,
        steps: [
          {
            task: 'ask',
            route: hubAnswer.source,
            result: enriched.confidence,
            latencyMs: hubAnswer.latencyMs,
            at: hubAnswer.at,
          },
        ],
        rangeLabel: range.label,
        defaultedRange: range.defaulted,
        viaHub: true,
      };
    }

    // Hub did not answer within timeout -> fall back to cloud (late Hub answers are ignored)
    const cloudRes = await deps.askText('ask', {
      prompt,
      origin: 'caregiver_device',
    });
    const output = enrichNotFoundAnswer(
      coerceAskOutput(cloudRes.value),
      deps.notes,
      range,
      deps.tz,
    );

    return {
      answer: output.answer,
      noteTimes: output.noteTimes,
      confidence: output.confidence,
      source: cloudRes.route,
      latencyMs: cloudRes.latencyMs,
      at: nowEpochMs,
      steps: cloudRes.steps ?? [],
      rangeLabel: range.label,
      defaultedRange: range.defaulted,
      viaHub: false,
    };
  }

  // Hub origin: run directly via hybrid AI router (on-device first -> cloud fallback)
  const hubRes = await deps.askText('ask', {
    prompt,
    origin: 'hub',
  });
  const output = enrichNotFoundAnswer(
    coerceAskOutput(hubRes.value),
    deps.notes,
    range,
    deps.tz,
  );

  return {
    answer: output.answer,
    noteTimes: output.noteTimes,
    confidence: output.confidence,
    source: hubRes.route,
    latencyMs: hubRes.latencyMs,
    at: nowEpochMs,
    steps: hubRes.steps ?? [],
    rangeLabel: range.label,
    defaultedRange: range.defaulted,
    viaHub: false,
  };
}

function coerceSummaryOutput(raw: unknown, alerts: AlertDoc[]): SummaryOutput {
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<SummaryOutput>;
    if (typeof obj.headline === 'string' && obj.headline.trim().length > 0) {
      return {
        headline: obj.headline.trim(),
        bullets: Array.isArray(obj.bullets)
          ? obj.bullets.filter((b): b is string => typeof b === 'string').slice(0, 6)
          : [],
        concerns: Array.isArray(obj.concerns)
          ? obj.concerns.filter((c): c is string => typeof c === 'string')
          : [],
      };
    }
  }

  return {
    headline: alerts.length > 0 ? `${alerts.length} safety alert(s) logged today.` : 'A calm day on the timeline.',
    bullets: [],
    concerns: alerts.map((a) => `${a.title} (${a.status})`),
  };
}

/**
 * Generates a brief, kind daily summary from today's notes, hourly rollups, and alerts (§9.4).
 */
export async function summarizeDay(deps: SummarizeDayDeps): Promise<{
  value: SummaryOutput;
  route: InferenceRoute;
  latencyMs: number;
  steps: RouteStep[];
}> {
  const nowEpochMs = deps.nowEpochMs ?? Date.now();
  const range = parseTimeRange('today', nowEpochMs, deps.tz);
  const context = buildAskContext(
    deps.notes,
    deps.rollups,
    { from: range.from, to: range.to },
    deps.tz,
    deps.maxTokens ?? DEFAULT_ASK_MAX_TOKENS,
    nowEpochMs,
  );

  const alertLines =
    deps.alerts.length > 0
      ? deps.alerts.map((a) => {
          const time = formatHomeTime(a.detectedAt, deps.tz);
          const outcome = a.ackOutcome ? `, outcome: ${a.ackOutcome}` : '';
          return `${time} | ${a.type} | ${a.status}${outcome} | ${a.title}`;
        })
      : ['(no alerts today)'];

  const prompt = [
    context.text,
    '',
    'Alerts today:',
    ...alertLines,
    '',
    'Summarise the day briefly and kindly: headline, up to 6 bullets, and any concerns.',
  ].join('\n');

  const res = await deps.askText('summary', {
    prompt,
    origin: deps.origin ?? 'hub',
  });

  return {
    value: coerceSummaryOutput(res.value, deps.alerts),
    route: res.route,
    latencyMs: res.latencyMs,
    steps: res.steps ?? [],
  };
}
