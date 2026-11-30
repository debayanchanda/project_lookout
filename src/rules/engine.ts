/**
 * Plain-English and built-in safety rule evaluation engine (§9.2, A5, I3).
 *
 * Key invariants:
 *  - Built-in fall and help rules cannot be scheduled off and are never capped.
 *  - Custom rules enforce zone, home-timezone schedule (with overnight wrap),
 *    per-rule cooldown (default 10 min), and a home-wide cap of 6 info alerts/hour (A5).
 *  - Multiple rules matching the same event produce ONE merged RuleMatch listing
 *    all matchedRuleIds (I3).
 */
import type {
  DetectorEvent,
  DetectorEventType,
  RuleClause,
  RuleDoc,
  RuleEventType,
  RuleMatch,
} from '@/types/app';
import { formatHomeTime } from '@/timeline/timeParse';
import { ALL_DAYS, inSchedule } from './schedule';

export const HOME_INFO_ALERTS_PER_HOUR_CAP = 6;
const ONE_HOUR_MS = 3_600_000;

/**
 * Default shipped safety rules (§9.2 & §18.9):
 *  - Locked (cannot be deleted or scheduled off): Possible fall, Help gesture, Hub offline.
 *  - Editable defaults: Absence (45 min, 07:00–22:00), Still (2 h, 07:00–22:00).
 */
export const BUILT_IN_RULES: RuleDoc[] = [
  {
    id: 'builtin-fall',
    text: 'Alert immediately if a possible fall is detected.',
    compiled: {
      clauses: [
        {
          event_type: 'possible_fall',
          zone_name: null,
          schedule: { all_day: true, start_hhmm: null, end_hhmm: null, days: ALL_DAYS },
          duration_min: null,
          visual_question: null,
        },
      ],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Alert immediately on a possible fall (always on).',
    },
    state: 'active',
    cooldownMin: 0,
    urgent: true,
    builtIn: true,
    locked: true,
    createdBy: 'system',
    updatedAt: 0,
    version: 1,
  },
  {
    id: 'builtin-help',
    text: 'Alert immediately if someone holds both hands up for help.',
    compiled: {
      clauses: [
        {
          event_type: 'help_gesture',
          zone_name: null,
          schedule: { all_day: true, start_hhmm: null, end_hhmm: null, days: ALL_DAYS },
          duration_min: null,
          visual_question: null,
        },
      ],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Alert immediately when a help gesture is seen (always on).',
    },
    state: 'active',
    cooldownMin: 1,
    urgent: true,
    builtIn: true,
    locked: true,
    createdBy: 'system',
    updatedAt: 0,
    version: 1,
  },
  {
    id: 'builtin-hub-offline',
    text: 'Alert if the home computer goes offline for more than 2 minutes.',
    compiled: {
      clauses: [],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Alert when the home computer stops checking in for 2 minutes (always on).',
    },
    state: 'active',
    cooldownMin: 5,
    urgent: false,
    builtIn: true,
    locked: true,
    createdBy: 'system',
    updatedAt: 0,
    version: 1,
  },
  {
    id: 'builtin-absence',
    text: 'Check in if no one is seen for 45 minutes between 07:00 and 22:00.',
    compiled: {
      clauses: [
        {
          event_type: 'absence',
          zone_name: null,
          schedule: { all_day: false, start_hhmm: '07:00', end_hhmm: '22:00', days: ALL_DAYS },
          duration_min: 45,
          visual_question: null,
        },
      ],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Check in if no one is seen for 45 minutes between 07:00 and 22:00.',
    },
    state: 'active',
    cooldownMin: 30,
    urgent: false,
    builtIn: true,
    locked: false,
    createdBy: 'system',
    updatedAt: 0,
    version: 1,
  },
  {
    id: 'builtin-still',
    text: 'Check in if there is no movement for 2 hours between 07:00 and 22:00.',
    compiled: {
      clauses: [
        {
          event_type: 'still_too_long',
          zone_name: null,
          schedule: { all_day: false, start_hhmm: '07:00', end_hhmm: '22:00', days: ALL_DAYS },
          duration_min: 120,
          visual_question: null,
        },
      ],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Check in if there is no movement for 2 hours between 07:00 and 22:00.',
    },
    state: 'active',
    cooldownMin: 60,
    urgent: false,
    builtIn: true,
    locked: false,
    createdBy: 'system',
    updatedAt: 0,
    version: 1,
  },
];

/** New homes have the same defaults as the editor, even before the first edit. */
export function effectiveRules(stored: RuleDoc[]): RuleDoc[] {
  const ids = new Set(BUILT_IN_RULES.map((rule) => rule.id));
  return [
    ...BUILT_IN_RULES.map((base) => ({ ...base,
      ...stored.find((rule) => rule.id === base.id), builtIn: true, locked: base.locked })),
    ...stored.filter((rule) => !ids.has(rule.id)),
  ];
}

function eventMatchesClauseType(
  eventType: DetectorEventType,
  clauseType: RuleEventType,
): boolean {
  if (eventType === clauseType) return true;
  if (
    clauseType === 'person_present' &&
    (eventType === 'person_arrived' || eventType === 'zone_entry' || eventType === 'posture_change')
  ) {
    return true;
  }
  return false;
}

function isAlwaysOnSafetyRule(rule: RuleDoc, clause: RuleClause): boolean {
  return Boolean(
    rule.builtIn &&
      (rule.locked ||
        clause.event_type === 'possible_fall' ||
        clause.event_type === 'help_gesture'),
  );
}

function clauseMatchesEvent(
  rule: RuleDoc,
  clause: RuleClause,
  event: DetectorEvent,
  nowEpochMs: number,
  tz: string,
): boolean {
  if (!eventMatchesClauseType(event.type, clause.event_type)) {
    return false;
  }

  // Zone check (case-insensitive)
  if (clause.zone_name !== null && clause.zone_name.trim() !== '') {
    if (!event.zone) return false;
    if (event.zone.trim().toLowerCase() !== clause.zone_name.trim().toLowerCase()) {
      return false;
    }
  }

  // Schedule check — built-in fall & help rules ignore schedules!
  if (!isAlwaysOnSafetyRule(rule, clause)) {
    if (!inSchedule(clause.schedule, nowEpochMs, tz)) {
      return false;
    }
  }

  // Duration thresholds for absence / still_too_long
  if (
    clause.event_type === 'absence' &&
    clause.duration_min !== null &&
    event.absenceMin !== undefined &&
    event.absenceMin < clause.duration_min
  ) {
    return false;
  }
  if (
    clause.event_type === 'still_too_long' &&
    clause.duration_min !== null &&
    event.stillMin !== undefined &&
    event.stillMin < clause.duration_min
  ) {
    return false;
  }

  return true;
}

export interface RuleEngineEvaluateOptions {
  rules: RuleDoc[];
  tz: string;
  nowEpochMs: number;
}

export class RuleEngine {
  private lastFiredByRule = new Map<string, number>();
  private infoAlertTimestamps: number[] = [];
  private durationEpisodes = new Map<string, number>();

  reset(): void {
    this.lastFiredByRule.clear();
    this.infoAlertTimestamps = [];
    this.durationEpisodes.clear();
  }

  /**
   * Evaluates a detector event against active rules.
   * Returns at most ONE merged `RuleMatch` listing all matching rule IDs,
   * or an empty array if no rules fired (or if throttled by cooldown / info cap).
   */
  onEvent(event: DetectorEvent, opts: RuleEngineEvaluateOptions): RuleMatch[] {
    const { rules, tz, nowEpochMs } = opts;
    const matchedRules: Array<{ rule: RuleDoc; clauses: RuleClause[] }> = [];

    for (const rule of rules) {
      if (rule.state !== 'active') continue;
      const durationKey = `${rule.id}:${rule.version}:${event.type}:${event.trackId}`;
      if (event.durationStartedAt !== undefined
          && this.durationEpisodes.get(durationKey) === event.durationStartedAt) continue;
      if (!rule.compiled?.clauses?.length) continue;

      // Per-rule cooldown (default 10 min for custom rules; built-ins specify their own)
      const cooldownMin = rule.cooldownMin ?? 10;
      const cooldownMs = Math.max(0, cooldownMin) * 60_000;
      const lastFired = this.lastFiredByRule.get(rule.id);
      if (lastFired !== undefined && cooldownMs > 0 && nowEpochMs - lastFired < cooldownMs) {
        continue;
      }

      const matchingClauses = rule.compiled.clauses.filter((clause) =>
        clauseMatchesEvent(rule, clause, event, nowEpochMs, tz),
      );

      if (matchingClauses.length > 0) {
        matchedRules.push({ rule, clauses: matchingClauses });
      }
    }

    if (matchedRules.length === 0) {
      return [];
    }

    const urgent = matchedRules.some(({ rule }) => rule.urgent);
    const hasLockedSafety = matchedRules.some(({ rule }) => rule.builtIn && rule.locked);

    // Home-wide cap of 6 info alerts per rolling hour (spec A5)
    if (!urgent && !hasLockedSafety) {
      this.infoAlertTimestamps = this.infoAlertTimestamps.filter(
        (ts) => nowEpochMs - ts < ONE_HOUR_MS,
      );
      if (this.infoAlertTimestamps.length >= HOME_INFO_ALERTS_PER_HOUR_CAP) {
        return [];
      }
      this.infoAlertTimestamps.push(nowEpochMs);
    }

    const matchedRuleIds: string[] = [];
    const visualQuestions: Array<{ ruleId: string; question: string }> = [];
    const summaryParts: string[] = [];

    for (const { rule, clauses } of matchedRules) {
      if (event.durationStartedAt !== undefined) {
        this.durationEpisodes.set(`${rule.id}:${rule.version}:${event.type}:${event.trackId}`, event.durationStartedAt);
      }
      this.lastFiredByRule.set(rule.id, nowEpochMs);
      matchedRuleIds.push(rule.id);

      const label = rule.compiled.human_summary?.trim() || rule.text.trim();
      if (label) summaryParts.push(label);

      for (const clause of clauses) {
        if (clause.visual_question && clause.visual_question.trim().length > 0) {
          visualQuestions.push({
            ruleId: rule.id,
            question: clause.visual_question.trim(),
          });
        }
      }
    }

    const match: RuleMatch = {
      event,
      matchedRuleIds,
      urgent,
      visualQuestions,
      summary:
        summaryParts.length === 1
          ? summaryParts[0]!
          : `${summaryParts[0] ?? 'Matched rules'} (+${summaryParts.length - 1} more)`,
    };

    return [match];
  }
}

/**
 * Dry-runs a single rule (even while in `draft` state) against historical
 * detector events and reports how many times and at which home times (`HH:MM`)
 * it would have fired (§9.2 Test button).
 */
export function testRuleAgainstEvents(
  rule: RuleDoc,
  events: DetectorEvent[],
  tz: string,
): { count: number; times: string[] } {
  const engine = new RuleEngine();
  const activeCopy: RuleDoc = { ...rule, state: 'active' };
  const sorted = [...events].sort((a, b) => (a.detectedAt ?? a.t) - (b.detectedAt ?? b.t));

  const times: string[] = [];
  for (const event of sorted) {
    const ts = event.detectedAt ?? event.t;
    const matches = engine.onEvent(event, {
      rules: [activeCopy],
      tz,
      nowEpochMs: ts,
    });
    if (matches.length > 0) {
      times.push(formatHomeTime(ts, tz));
    }
  }

  return { count: times.length, times };
}
