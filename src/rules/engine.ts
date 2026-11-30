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
import { ALL_DAYS, inSchedule, scheduleWindowAt } from './schedule';
import { stanceToPosture } from '@/vision/features';

/** Two matches of a counting rule closer than this (same area) count once:
 *  boundary jitter and brief tracking loss must not inflate a visit count. */
export const COUNT_DEBOUNCE_MS = 20_000;

/** Live state of one counting clause in its current schedule window. */
export interface RuleCounter {
  ruleId: string;
  clauseIndex: number;
  label: string;
  op: NonNullable<RuleClause['count']>['op'];
  n: number | null;
  count: number;
  windowStart: number;
  windowEnd: number;
  /** Epoch ms of the most recent counted match. */
  lastAt: number | null;
  /** Monotonic-free epoch ms when this hub first observed the window. */
  observedFrom: number;
  /** Threshold alert already sent for this window. */
  alerted: boolean;
}

/** Fired whenever a counting clause counts a match (for notes / UI). */
export interface CountUpdate {
  counter: RuleCounter;
  event: DetectorEvent;
}

/** Optional persistence so counts survive a hub reload (e.g. localStorage). */
export interface CounterStore {
  load(): RuleCounter[];
  save(counters: RuleCounter[]): void;
}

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
  clause?: RuleClause,
): boolean {
  if (eventType === (clauseType as string)) return true;
  switch (clauseType) {
    case 'person_present':
      return eventType === 'person_arrived' || eventType === 'zone_entry' || eventType === 'posture_change';
    case 'left_through':
      return eventType === 'person_left';
    case 'arrived_through':
      return eventType === 'person_arrived';
    case 'activity':
      return eventType === 'activity_change';
    case 'posture':
      // Held for a while -> minute-by-minute holds; otherwise the moment it is taken.
      return clause?.duration_min ? eventType === 'posture_hold' : eventType === 'posture_change';
    case 'zone_empty':
      return eventType === 'zone_vacant';
    case 'visual_check':
      return eventType === 'visual_activity';
    default:
      return false;
  }
}

const norm = (v: string | null | undefined) => (v ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');

/** Does the event's posture/stance satisfy the clause's posture ("lying", "reclining", "sitting"...)? */
function postureMatches(want: string, event: DetectorEvent): boolean {
  const w = norm(want).replace(/ /g, '_');
  if (event.stance && norm(event.stance) === norm(w)) return true;
  if (event.posture && norm(event.posture) === norm(w)) return true;
  // "sitting" also covers reclining; "bending" covers kneeling/squatting.
  return Boolean(event.stance && stanceToPosture(event.stance) === w);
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
  if (!eventMatchesClauseType(event.type, clause.event_type, clause)) {
    return false;
  }

  // Zone check (case/spacing-insensitive)
  if (clause.zone_name !== null && clause.zone_name.trim() !== '') {
    if (!event.zone) return false;
    if (norm(event.zone) !== norm(clause.zone_name)) {
      return false;
    }
  }

  // A rule for a named person matches only events attributed to that person by face
  // recognition; unrecognized people never match it (they still trigger "anyone" rules).
  if (clause.person && clause.person.trim()) {
    if (!event.personName || norm(event.personName) !== norm(clause.person)) return false;
  }

  if (clause.event_type === 'activity') {
    if (!event.activity) return false; // an activity ending is not a match
    if (clause.activity_kind && norm(event.activity.kind) !== norm(clause.activity_kind)) return false;
  }
  if (clause.event_type === 'posture' && clause.posture && !postureMatches(clause.posture, event)) {
    return false;
  }
  if (clause.event_type === 'zone_dwell' &&
      (event.dwellMin === undefined || event.dwellMin < (clause.duration_min ?? 1))) {
    return false;
  }
  if (clause.event_type === 'posture' && clause.duration_min &&
      (event.holdMin === undefined || event.holdMin < clause.duration_min)) {
    return false;
  }
  if (clause.event_type === 'zone_empty' &&
      (event.vacantMin === undefined || event.vacantMin < (clause.duration_min ?? 1))) {
    return false;
  }
  if (clause.event_type === 'visual_check') {
    // Only the start of an AI-confirmed activity matches, and only for this clause's label.
    if (!event.visual?.active) return false;
    if (clause.activity_kind && norm(event.visual.label) !== norm(clause.activity_kind)) return false;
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

export interface RuleEngineOptions {
  onCount?: (update: CountUpdate) => void;
  store?: CounterStore;
}

export class RuleEngine {
  private lastFiredByRule = new Map<string, number>();
  private infoAlertTimestamps: number[] = [];
  private durationEpisodes = new Map<string, number>();
  private counters = new Map<string, RuleCounter>();
  /** "Went through <area> and not back within N min": rule:clause -> departure event. */
  private awayPending = new Map<string, DetectorEvent & { detectedAt: number }>();
  private lastCountedAt = new Map<string, number>();
  private readonly onCount?: (update: CountUpdate) => void;
  private readonly store?: CounterStore;

  constructor(opts: RuleEngineOptions = {}) {
    this.onCount = opts.onCount;
    this.store = opts.store;
    try {
      for (const c of opts.store?.load() ?? []) this.counters.set(`${c.ruleId}:${c.clauseIndex}`, c);
    } catch {
      // Corrupt stored counters start fresh.
    }
  }

  reset(): void {
    this.lastFiredByRule.clear();
    this.infoAlertTimestamps = [];
    this.durationEpisodes.clear();
    this.counters.clear();
    this.lastCountedAt.clear();
    this.awayPending.clear();
  }

  /** A timed left_through clause waits for the person to come back instead of matching now. */
  private static isTimedAway(clause: RuleClause): boolean {
    return clause.event_type === 'left_through' && Boolean(clause.duration_min);
  }

  /** Counters for the current windows (for hub UI). */
  getCounters(): RuleCounter[] {
    return [...this.counters.values()].map(c => ({ ...c }));
  }

  private persist(): void {
    try {
      this.store?.save([...this.counters.values()]);
    } catch {
      // Storage full/unavailable: counting continues in memory.
    }
  }

  /** Counter for a clause's window containing `now`, created (or rolled over) as needed. */
  private counterFor(rule: RuleDoc, index: number, clause: RuleClause, now: number, tz: string): RuleCounter | null {
    const window = scheduleWindowAt(clause.schedule, now, tz);
    if (!window || !clause.count) return null;
    const key = `${rule.id}:${index}`;
    const existing = this.counters.get(key);
    if (existing && existing.windowStart === window.start) return existing;
    const counter: RuleCounter = {
      ruleId: rule.id,
      clauseIndex: index,
      label: rule.compiled.human_summary?.trim() || rule.text.trim(),
      op: clause.count.op,
      n: clause.count.n,
      count: 0,
      windowStart: window.start,
      windowEnd: window.end,
      lastAt: null,
      observedFrom: now,
      alerted: false,
    };
    this.counters.set(key, counter);
    return counter;
  }

  /**
   * Periodic check (call every few seconds): keeps counters on their current windows
   * and, for "fewer than" rules, alerts when a window this hub watched from its start
   * ends below the threshold. Windows the hub did not fully observe never alert.
   */
  tick(opts: RuleEngineEvaluateOptions): RuleMatch[] {
    const { rules, tz, nowEpochMs } = opts;
    const matches: RuleMatch[] = [];
    let changed = false;
    for (const rule of rules) {
      if (rule.state !== 'active') continue;
      rule.compiled?.clauses?.forEach((clause, index) => {
        const awayKey = `${rule.id}:${index}`;
        const away = this.awayPending.get(awayKey);
        if (away && RuleEngine.isTimedAway(clause) && nowEpochMs - away.detectedAt >= clause.duration_min! * 60_000) {
          this.awayPending.delete(awayKey);
          const minutes = Math.round((nowEpochMs - away.detectedAt) / 60_000);
          const event: DetectorEvent = { ...away, type: 'person_left', t: nowEpochMs, detectedAt: nowEpochMs,
            detail: `Went through ${clause.zone_name ?? 'an area'} at ${formatHomeTime(away.detectedAt, tz)} and has not come back into view for ${minutes} min.` };
          if (clause.count) {
            const crossed = this.countMatch(rule, index, clause, event, nowEpochMs, tz);
            if (crossed) matches.push(crossed);
          } else {
            const label = rule.compiled.human_summary?.trim() || rule.text.trim();
            this.lastFiredByRule.set(rule.id, nowEpochMs);
            matches.push({ event, matchedRuleIds: [rule.id], urgent: rule.urgent, visualQuestions: [],
              summary: `${label} — not back after ${minutes} min` });
          }
        }
        if (!clause.count) return;
        const key = `${rule.id}:${index}`;
        const prev = this.counters.get(key);
        if (prev && nowEpochMs >= prev.windowEnd) {
          const fullyObserved = prev.observedFrom - prev.windowStart <= 2 * 60_000;
          if (prev.op === 'fewer_than' && prev.n !== null && fullyObserved && !prev.alerted && prev.count < prev.n) {
            prev.alerted = true;
            const event: DetectorEvent = {
              type: 'rule_window_end', trackId: 'scene', t: nowEpochMs, detectedAt: nowEpochMs,
              ...(clause.zone_name ? { zone: clause.zone_name } : {}),
              detail: `Counted ${prev.count} (expected at least ${prev.n}) between ${formatHomeTime(prev.windowStart, tz)} and ${formatHomeTime(prev.windowEnd, tz)}.`,
            };
            matches.push({
              event, matchedRuleIds: [rule.id], urgent: rule.urgent, visualQuestions: [],
              summary: `${prev.label} — only ${prev.count} by ${formatHomeTime(prev.windowEnd, tz)}`,
            });
          }
          this.counters.delete(key);
          changed = true;
        }
        if (this.counterFor(rule, index, clause, nowEpochMs, tz) && !prev) changed = true;
      });
    }
    if (changed) this.persist();
    return matches;
  }

  /** Counts a match for a counting clause; returns an alert when a threshold is crossed. */
  private countMatch(rule: RuleDoc, index: number, clause: RuleClause, event: DetectorEvent, now: number, tz: string): RuleMatch | null {
    const counter = this.counterFor(rule, index, clause, now, tz);
    if (!counter) return null;
    // Minute-by-minute duration events (dwell, posture holds) count once per stay.
    if (event.durationStartedAt !== undefined) {
      const stayKey = `${rule.id}:${index}:stay:${event.trackId}:${event.durationStartedAt}`;
      if (this.lastCountedAt.has(stayKey)) return null;
      this.lastCountedAt.set(stayKey, now);
    } else {
      const debounceKey = `${rule.id}:${index}:${norm(event.zone)}`;
      const last = this.lastCountedAt.get(debounceKey);
      if (last !== undefined && now - last < COUNT_DEBOUNCE_MS) return null;
      this.lastCountedAt.set(debounceKey, now);
    }
    if (this.lastCountedAt.size > 2000) this.lastCountedAt.delete(this.lastCountedAt.keys().next().value!);
    counter.count += 1;
    counter.lastAt = now;
    this.persist();
    this.onCount?.({ counter: { ...counter }, event });

    const n = counter.n ?? 0;
    const crossed = (counter.op === 'more_than' && counter.count > n) || (counter.op === 'at_least' && counter.count >= n);
    if (!crossed || counter.alerted) return null;
    counter.alerted = true;
    this.persist();
    return {
      event, matchedRuleIds: [rule.id], urgent: rule.urgent, visualQuestions: [],
      summary: `${counter.label} — ${counter.count} since ${formatHomeTime(counter.windowStart, tz)}`,
    };
  }

  /**
   * Evaluates a detector event against active rules.
   * Returns at most ONE merged `RuleMatch` listing all matching rule IDs,
   * or an empty array if no rules fired (or if throttled by cooldown / info cap).
   */
  onEvent(event: DetectorEvent, opts: RuleEngineEvaluateOptions): RuleMatch[] {
    const { rules, tz, nowEpochMs } = opts;
    const matchedRules: Array<{ rule: RuleDoc; clauses: RuleClause[] }> = [];
    const countAlerts: RuleMatch[] = [];

    // Anyone coming back into view ends every "not back yet" wait.
    if (event.type === 'person_arrived') this.awayPending.clear();
    for (const rule of rules) {
      if (rule.state !== 'active') continue;
      rule.compiled?.clauses?.forEach((clause, index) => {
        if (RuleEngine.isTimedAway(clause) && event.type === 'person_left' &&
            clauseMatchesEvent(rule, clause, event, nowEpochMs, tz)) {
          this.awayPending.set(`${rule.id}:${index}`, { ...event, detectedAt: nowEpochMs });
        }
      });
    }

    for (const rule of rules) {
      if (rule.state !== 'active') continue;
      const durationKey = `${rule.id}:${rule.version}:${event.type}:${event.trackId}`;
      if (event.durationStartedAt !== undefined
          && this.durationEpisodes.get(durationKey) === event.durationStartedAt) continue;
      if (!rule.compiled?.clauses?.length) continue;

      // Counting clauses never alert per event: they count (regardless of alert cooldown)
      // and alert once when a threshold is crossed.
      rule.compiled.clauses.forEach((clause, index) => {
        if (!clause.count || RuleEngine.isTimedAway(clause) || !clauseMatchesEvent(rule, clause, event, nowEpochMs, tz)) return;
        const crossed = this.countMatch(rule, index, clause, event, nowEpochMs, tz);
        if (crossed) countAlerts.push(crossed);
      });

      // Per-rule cooldown (default 10 min for custom rules; built-ins specify their own)
      const cooldownMin = rule.cooldownMin ?? 10;
      const cooldownMs = Math.max(0, cooldownMin) * 60_000;
      const lastFired = this.lastFiredByRule.get(rule.id);
      if (lastFired !== undefined && cooldownMs > 0 && nowEpochMs - lastFired < cooldownMs) {
        continue;
      }

      const matchingClauses = rule.compiled.clauses.filter((clause) =>
        !clause.count && !RuleEngine.isTimedAway(clause) && clauseMatchesEvent(rule, clause, event, nowEpochMs, tz),
      );

      if (matchingClauses.length > 0) {
        matchedRules.push({ rule, clauses: matchingClauses });
      }
    }

    if (matchedRules.length === 0) {
      return countAlerts;
    }

    const urgent = matchedRules.some(({ rule }) => rule.urgent);
    const hasLockedSafety = matchedRules.some(({ rule }) => rule.builtIn && rule.locked);

    // Home-wide cap of 6 info alerts per rolling hour (spec A5)
    if (!urgent && !hasLockedSafety) {
      this.infoAlertTimestamps = this.infoAlertTimestamps.filter(
        (ts) => nowEpochMs - ts < ONE_HOUR_MS,
      );
      if (this.infoAlertTimestamps.length >= HOME_INFO_ALERTS_PER_HOUR_CAP) {
        return countAlerts;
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
        // visual_check clauses were already answered by the periodic AI check.
        if (clause.event_type !== 'visual_check' && clause.visual_question && clause.visual_question.trim().length > 0) {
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

    return [...countAlerts, match];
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
