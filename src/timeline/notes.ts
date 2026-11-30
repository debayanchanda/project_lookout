/**
 * Event-driven & heartbeat activity timeline writer for Lookout (§9.1, I6, I11).
 *
 * Key invariants:
 *  - Consecutive notes with the same normalized activity + zone within 10 minutes
 *    extend the existing note's `untilAt` instead of inserting a duplicate doc.
 *  - Heartbeat notes run every 5 minutes ONLY while someone is visible.
 *  - After 10 seconds with nobody in view, writes ONE "No one in view" note and
 *    emits NO further heartbeats until someone returns.
 *  - AI notes are cross-checked against pose posture (I6) and filtered for kind,
 *    factual wording (I11).
 */
import type {
  Concern,
  InferenceRoute,
  NoteDetails,
  NoteDoc,
  Posture,
} from '@contract/types';
import {
  systemClock,
  type Clock,
  type DetectorEvent,
  type NoteOutput,
} from '@/types/app';
import type { LookoutRepos } from '@/data/repos';
import type { FrameFocus } from '@/vision/crop';
import type { Stance } from '@/types/app';
import { stanceToPosture } from '@/vision/features';
import { ACTIVITY_TEXT, activityLabel, type ActivityState } from '@/activity/types';
import type { RuleClause } from '@/types/app';
import type { CountUpdate } from '@/rules/engine';
import { formatHomeTime } from './timeParse';

const MERGE_MAX_GAP_MS = 10 * 60_000;
const DEFAULT_HEARTBEAT_MS = 5 * 60_000;
const DEFAULT_EMPTY_THRESHOLD_MS = 10_000;

/** Longest gap between ticks still counted as continuous observation (ticks pause
 *  while a note write or on-device AI note is in flight). */
const MAX_TICK_GAP_MS = 15_000;

type NoteTrigger = NonNullable<NoteDetails['trigger']>;

/** "on the sofa", "at the cashier counter", "in the kitchen" (default "in the room"). */
export function placeFor(zone: string | undefined): string {
  const text = zone?.replace(/_/g, ' ').trim();
  if (!text) return 'in the room';
  if (/\b(sofa|couch|bed|chair|armchair|recliner|bench)\b/i.test(text)) return `on the ${text}`;
  if (/\b(counter|desk|door|doorway|table|sink|stove|window|entrance|till|register|station)\b/i.test(text)) return `at the ${text}`;
  return `in the ${text}`;
}

/** "1st", "2nd", "3rd", "11th"... */
export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${s}`;
}

/** What a counting clause counts, in plain words: "went through the bathroom door". */
export function countedThing(clause: RuleClause): string {
  const area = clause.zone_name ? `the ${clause.zone_name.replace(/_/g, ' ')}` : 'the room';
  switch (clause.event_type) {
    case 'left_through': return `went through ${area}`;
    case 'arrived_through': return `came in through ${area}`;
    case 'zone_entry': return `entered ${area}`;
    case 'zone_exit': return `left ${area}`;
    case 'zone_dwell': return `stayed in ${area}${clause.duration_min ? ` for ${clause.duration_min}+ min` : ''}`;
    case 'activity': return clause.activity_kind
      ? (ACTIVITY_TEXT[clause.activity_kind as ActivityState['kind']]?.activity ?? clause.activity_kind.replace(/_/g, ' '))
      : 'activity seen';
    case 'posture': return `${(clause.posture ?? 'posture').replace(/_/g, ' ')}${clause.zone_name ? ` in ${area}` : ''}`;
    case 'person_present': return clause.zone_name ? `seen in ${area}` : 'seen';
    case 'visual_check': return (clause.activity_kind ?? 'activity').replace(/_/g, ' ');
    case 'zone_empty': return `${area} left unattended${clause.duration_min ? ` ${clause.duration_min}+ min` : ''}`;
    default: return clause.event_type.replace(/_/g, ' ');
  }
}

const TRIGGER_BY_EVENT: Partial<Record<DetectorEvent['type'], NoteTrigger>> = {
  person_arrived: 'arrived',
  zone_entry: 'zone_entry',
  zone_exit: 'zone_exit',
  posture_change: 'posture_change',
  activity_change: 'activity',
  possible_fall: 'safety_event',
  help_gesture: 'safety_event',
  fall_resolved: 'safety_event',
  still_too_long: 'safety_event',
  absence: 'absence',
};

/** Observations gathered between writes for one person's open note. */
interface NoteStats {
  postureMs: Record<string, number>;
  motionSum: number;
  motionN: number;
  peakPeople: number;
  /** People in view at the latest tick. */
  lastPeople: number;
  lastT: number | null;
  lastLabel: string | null;
  stance?: Stance;
  activity?: ActivityState;
  updates: number;
}

function newStats(): NoteStats {
  return { postureMs: {}, motionSum: 0, motionN: 0, peakPeople: 0, lastPeople: 0, lastT: null, lastLabel: null, updates: 0 };
}

/** Typical movement level from mean motion energy (bodyH/s). */
export function motionLevel(meanMotion: number): NonNullable<NoteDetails['motion']> {
  if (meanMotion < 0.1) return 'still';
  if (meanMotion < 0.35) return 'light';
  return 'active';
}

/**
 * Short evidence suffix for Ask/summary contexts, e.g.
 * "cup in hand; sitting 40 min, standing 3 min; very still". Empty when nothing useful.
 */
export function noteDetailText(d: NoteDetails | undefined): string {
  if (!d) return '';
  const parts: string[] = [];
  if (d.evidence?.length) parts.push(d.evidence.slice(0, 2).join('; '));
  const spans = Object.entries(d.postureSec ?? {})
    .filter(([, s]) => s >= 60)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  if (spans.length >= 2) parts.push(spans.map(([p, s]) => `${p} ${Math.round(s / 60)} min`).join(', '));
  if (d.motion === 'still') parts.push('very still');
  if ((d.peopleInView ?? 0) >= 2) parts.push(`${d.peopleInView} people in view`);
  return parts.join('; ');
}

const JUDGEMENTAL_WORDS_RE =
  /\b(lazy|confused|senile|demented|helpless|crazy|stupid|stubborn|careless|weak|frail|pathetic)\b/i;

export interface NoteDraftInput {
  trackId?: string;
  detectedAt: number;
  untilAt: number;
  activity: string;
  posture: Posture;
  zone?: string;
  concern: Concern;
  summary: string;
  source: InferenceRoute;
}

function normalizeText(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Returns true if `next` represents a continuation of `prev` (same normalized
 * activity and zone, and gap <= 10 minutes) so the caller should extend
 * `prev.untilAt` instead of creating a new Firestore document.
 */
export function mergeNote(prev: NoteDoc | null, next: NoteDraftInput): boolean {
  if (!prev || prev.trackId !== next.trackId) return false;
  if (normalizeText(prev.activity) !== normalizeText(next.activity)) return false;
  if (normalizeText(prev.zone) !== normalizeText(next.zone)) return false;
  if (next.untilAt < prev.detectedAt) return false;
  const gapMs = next.detectedAt - prev.untilAt;
  return gapMs <= MERGE_MAX_GAP_MS;
}

/**
 * Generates calm, kind, factual phrasing from pose state alone (no AI required).
 */
export function poseOnlyNoteDraft(
  posture: Posture,
  zone?: string,
  eventDetail?: string,
  extra?: { stance?: Stance; activity?: ActivityState | null },
): { activity: string; summary: string; concern: Concern } {
  const zoneText = zone ? zone.replace(/_/g, ' ') : undefined;
  const place = placeFor(zone);

  if (!eventDetail && extra?.activity) {
    const a = extra.activity;
    const lead = a.confidence === 'possible' && a.kind !== 'resting_possibly_asleep' ? 'Possibly ' : '';
    const text = ACTIVITY_TEXT[a.kind].summary;
    return {
      activity: activityLabel(a),
      summary: `${lead}${lead ? text.charAt(0).toLowerCase() + text.slice(1) : text} ${place}.`,
      concern: 'none',
    };
  }
  if (!eventDetail && extra?.stance === 'reclining') {
    return { activity: 'reclining', summary: `Reclining ${place}.`, concern: 'none' };
  }
  if (!eventDetail && extra?.stance === 'kneeling') {
    return { activity: 'kneeling', summary: `Kneeling ${place}.`, concern: 'none' };
  }
  if (!eventDetail && extra?.stance === 'squatting') {
    return { activity: 'squatting', summary: `Squatting down ${place}.`, concern: 'none' };
  }

  if (eventDetail === 'possible_fall') {
    return {
      activity: 'possible fall detected',
      summary: `Possible fall detected ${place}.`,
      concern: 'high',
    };
  }
  if (eventDetail === 'help_gesture') {
    return {
      activity: 'help gesture seen',
      summary: `Both hands held up for help ${place}.`,
      concern: 'high',
    };
  }
  if (eventDetail === 'fall_resolved') {
    return {
      activity: 'stood back up',
      summary: `Stood back up ${place}.`,
      concern: 'none',
    };
  }
  if (eventDetail === 'no_movement') {
    return {
      activity: 'no movement after fall',
      summary: `No movement observed for 60 seconds ${place}.`,
      concern: 'high',
    };
  }
  if (eventDetail === 'fall_backstop') {
    return {
      activity: 'still on floor after 2 min',
      summary: `Possible fall remains unresolved after 2 minutes ${place}.`,
      concern: 'high',
    };
  }
  if (eventDetail === 'lost_sight_after_drop') {
    return {
      activity: 'lost sight after drop',
      summary: `Person disappeared after a sudden drop ${place}.`,
      concern: 'high',
    };
  }
  if (eventDetail === 'tracking_lost') {
    return {
      activity: 'tracking lost in view',
      summary: `Body landmarks were lost away from a marked exit ${place}.`,
      concern: 'low',
    };
  }
  if (eventDetail === 'tracking_restored') {
    return {
      activity: 'tracking restored',
      summary: `Body landmarks are visible again ${place}.`,
      concern: 'none',
    };
  }
  if (eventDetail === 'zone_entry') {
    return {
      activity: zoneText ? `entered ${zoneText}` : 'entered area',
      summary: zoneText ? `Entered the ${zoneText}.` : 'Entered a marked area.',
      concern: 'none',
    };
  }
  if (eventDetail === 'zone_exit') {
    return {
      activity: zoneText ? `left ${zoneText}` : 'left area',
      summary: zoneText ? `Left the ${zoneText}.` : 'Left a marked area.',
      concern: 'none',
    };
  }
  if (eventDetail === 'absence') {
    return {
      activity: 'not seen for a while',
      summary: zoneText
        ? `Not seen for a while (last seen near ${zoneText}).`
        : 'Not seen for a while.',
      concern: 'low',
    };
  }
  if (eventDetail === 'still_too_long') {
    return {
      activity: 'resting very still',
      summary: `No noticeable movement for a long stretch ${place}.`,
      concern: 'low',
    };
  }

  switch (posture) {
    case 'standing':
      return {
        activity: 'standing',
        summary: `Standing ${place}.`,
        concern: 'none',
      };
    case 'sitting':
      return {
        activity: 'sitting',
        summary: `Sitting ${place}.`,
        concern: 'none',
      };
    case 'lying':
      return {
        activity: 'lying down',
        summary: `Lying down ${place}.`,
        concern: 'none',
      };
    case 'bending':
      return {
        activity: 'bending down',
        summary: `Bending down ${place}.`,
        concern: 'none',
      };
    case 'walking':
      return {
        activity: 'walking around',
        summary: `Walking ${place}.`,
        concern: 'none',
      };
    case 'unclear':
    default:
      return {
        activity: 'visible in view',
        summary: `Present ${place}.`,
        concern: 'none',
      };
  }
}

/**
 * Cross-checks an AI-generated note against MediaPipe pose posture (spec I6)
 * and replaces judgemental wording with calm factual prose (spec I11).
 */
export function crossCheckNoteWithPose(
  note: NoteOutput,
  posePosture: Posture,
): NoteOutput {
  let { activity, posture, concern, summary } = note;

  // I6: if AI claims walking/standing while pose clearly says lying, keep pose posture and raise concern
  if (posePosture === 'lying' && (posture === 'walking' || posture === 'standing')) {
    posture = posePosture;
    const observed = poseOnlyNoteDraft(posePosture);
    activity = observed.activity;
    summary = observed.summary;
    concern = concern === 'high' ? 'high' : 'low';
  }

  // I11: ensure wording stays factual and kind
  if (JUDGEMENTAL_WORDS_RE.test(activity) || JUDGEMENTAL_WORDS_RE.test(summary)) {
    const fallback = poseOnlyNoteDraft(posePosture);
    activity = fallback.activity;
    summary = fallback.summary;
    posture = posePosture;
  }

  return { activity, posture, concern, summary };
}

export interface NoteWriterOptions {
  repos: LookoutRepos;
  homeId: string;
  heartbeatMs?: number;
  /** Delay (ms) before the first AI description after someone appears (default 0). */
  firstAiNoteDelayMs?: number;
  emptyThresholdMs?: number;
  /** AI description refresh while someone is visible (default 60 s). */
  aiNoteMs?: number;
  /** Earliest AI refresh after a posture/activity/area change (default 15 s). */
  aiChangeGapMs?: number;
  clock?: Clock;
  simulated?: boolean;
  generateAiNote?: (ctx: {
    posture: Posture;
    zone?: string;
    event?: DetectorEvent;
    trackId?: string;
    /** What the on-device detectors saw, e.g. "cup in hand", to ground the AI note. */
    localEvidence?: string;
    /** Crop region around the person this note describes, when known. */
    focus?: FrameFocus;
    /** 'change' = posture/activity/area just changed; 'periodic' = routine refresh. */
    reason?: 'change' | 'periodic';
  }) => Promise<{
    note: NoteOutput;
    route: InferenceRoute;
    latencyMs?: number;
  } | null>;
}

export interface NoteEventOptions {
  epochMs?: number;
  posture?: Posture;
  zone?: string;
}

export interface NoteTickOptions {
  subjects?: Array<{trackId:string;posture:Posture;zone?:string;focus?:FrameFocus;stance?:Stance;activity?:ActivityState;motionEnergy?:number;personId?:string;personName?:string}>;
  personVisible?: boolean;
  posture?: Posture;
  zone?: string;
}

const DETERMINISTIC_EVENT_TYPES = new Set<DetectorEvent['type']>([
  'possible_fall',
  'help_gesture',
  'absence',
  'fall_resolved',
  'still_too_long',
  'no_movement',
  'fall_backstop',
  'lost_sight_after_drop',
  'tracking_lost',
  'tracking_restored',
  'zone_entry',
  'zone_exit',
]);

export class NoteWriter {
  private readonly repos: LookoutRepos;
  private readonly homeId: string;
  private readonly heartbeatMs: number;
  private readonly firstAiNoteDelayMs?: number;
  private readonly emptyThresholdMs: number;
  private readonly clock: Clock;
  private readonly simulated?: boolean;
  private readonly generateAiNote?: NoteWriterOptions['generateAiNote'];
  private readonly aiNoteMs: number;
  private readonly aiChangeGapMs: number;
  /** AI descriptions run in the background; a finished one is written on the next tick. */
  private aiInFlight = false;
  private aiLastStart: number | null = null;
  private aiLastSig: string | null = null;
  private aiReady: { trackId: string; zone?: string; draft: NoteOutput & { source: InferenceRoute; latencyMs?: number } } | null = null;

  private personVisible = false;
  private currentTrackId: string | undefined;
  private visibleTrackIds = new Set<string>();
  private postureByTrack = new Map<string, Posture>();
  private zoneByTrack = new Map<string, string | undefined>();
  private lastHeartbeatByTrack = new Map<string, number>();
  private currentPosture: Posture = 'unclear';
  private currentZone: string | undefined;
  private lastZone: string | undefined;
  private emptySinceMonotonic: number | null = null;
  private firstVisibleMonotonic: number | null = null;
  private firstAiNoteAttempted = false;
  private noOneNoteWritten = false;
  private lastHeartbeatMonotonic: number | null = null;
  private lastNotes = new Map<string, { id: string; doc: NoteDoc }>();
  private stats = new Map<string, NoteStats>();
  /** Enrolled person recognized on each track ("Mom"), from events and ticks. */
  private personByTrack = new Map<string, { id?: string; name: string }>();

  constructor(opts: NoteWriterOptions) {
    this.repos = opts.repos;
    this.homeId = opts.homeId;
    this.heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.firstAiNoteDelayMs = opts.firstAiNoteDelayMs;
    this.emptyThresholdMs = opts.emptyThresholdMs ?? DEFAULT_EMPTY_THRESHOLD_MS;
    this.clock = opts.clock ?? systemClock;
    this.simulated = opts.simulated;
    this.generateAiNote = opts.generateAiNote;
    this.aiNoteMs = opts.aiNoteMs ?? 60_000;
    this.aiChangeGapMs = opts.aiChangeGapMs ?? 15_000;
  }

  /**
   * Starts (without waiting) an AI description of one visible person when their
   * posture/activity/area changed or the refresh interval passed. The router tries
   * Gemini Nano first and the cloud only when allowed; nothing here blocks notes.
   */
  private maybeStartAiNote(monotonicNow: number, subjects: NonNullable<NoteTickOptions['subjects']>): void {
    if (!this.generateAiNote || this.aiInFlight || subjects.length === 0) return;
    if (this.aiLastStart === null && this.firstVisibleMonotonic !== null &&
        monotonicNow - this.firstVisibleMonotonic < (this.firstAiNoteDelayMs ?? 0)) return;
    // Several people: only describe someone we can crop to, so the text is about them.
    const pool = subjects.length > 1 ? subjects.filter(s => s.focus) : subjects;
    const subject = pool.find(s => s.activity) ?? pool[0];
    if (!subject) return;
    const sig = `${subject.trackId}|${subject.stance ?? subject.posture}|${subject.activity?.kind ?? ''}|${subject.zone ?? ''}`;
    const since = this.aiLastStart === null ? Infinity : monotonicNow - this.aiLastStart;
    const changed = sig !== this.aiLastSig;
    if (!(since >= this.aiNoteMs || (changed && since >= this.aiChangeGapMs))) return;
    this.aiInFlight = true;
    this.aiLastStart = monotonicNow;
    this.aiLastSig = sig;
    const local = subject.activity
      ? `${activityLabel(subject.activity)} (${subject.activity.evidence.join('; ')})`
      : subject.stance && subject.stance !== subject.posture ? subject.stance : undefined;
    const posture = subject.posture;
    void Promise.resolve()
      .then(() => this.generateAiNote!({
        posture, zone: subject.zone, trackId: subject.trackId, reason: changed ? 'change' : 'periodic',
        ...(local ? { localEvidence: local } : {}),
        ...(subject.focus ? { focus: subject.focus } : {}),
      }))
      .then((ai) => {
        if (!ai) return;
        const checked = crossCheckNoteWithPose(ai.note, posture);
        this.aiReady = { trackId: subject.trackId, zone: subject.zone,
          draft: { ...checked, source: ai.route, ...(ai.latencyMs !== undefined ? { latencyMs: ai.latencyMs } : {}) } };
      })
      .catch(() => { /* pose-only notes already cover this person */ })
      .finally(() => { this.aiInFlight = false; });
  }

  private async buildDraft(
    posture: Posture,
    zone: string | undefined,
    event?: DetectorEvent,
    subject?: { trackId?: string; focus?: FrameFocus; stance?: Stance; activity?: ActivityState },
    useAi = true,
  ): Promise<{
    activity: string;
    posture: Posture;
    concern: Concern;
    summary: string;
    source: InferenceRoute;
    latencyMs?: number;
  }> {
    // Safety, zone-transition, continuity, and absence events always write deterministic calm prose directly
    if (event && DETERMINISTIC_EVENT_TYPES.has(event.type)) {
      const d = poseOnlyNoteDraft(posture, zone, event.type);
      return { ...d, posture, source: 'pose_only' };
    }

    const local = subject?.activity
      ? `${activityLabel(subject.activity)} (${subject.activity.evidence.join('; ')})`
      : subject?.stance && subject.stance !== posture ? subject.stance : undefined;
    if (!event && useAi && this.generateAiNote) {
      try {
        const ai = await this.generateAiNote({
          posture, zone, event,
          ...(local ? { localEvidence: local } : {}),
          ...(subject?.trackId ? { trackId: subject.trackId } : {}),
          ...(subject?.focus ? { focus: subject.focus } : {}),
        });
        if (ai) {
          const checked = crossCheckNoteWithPose(ai.note, posture);
          return {
            ...checked,
            source: ai.route,
            latencyMs: ai.latencyMs,
          };
        }
      } catch {
        // Fall through cleanly to pose-only note
      }
    }

    // Event notes carry the fine stance too ("kneeling", not just "bending down").
    const fallback = poseOnlyNoteDraft(posture, zone, event?.detail,
      subject ?? (event?.stance ? { stance: event.stance } : undefined));
    return { ...fallback, posture, source: 'pose_only' };
  }

  private async writeOrMerge(
    epochMs: number,
    draft: {
      trackId?: string;
      activity: string;
      posture: Posture;
      zone?: string;
      concern: Concern;
      summary: string;
      source: InferenceRoute;
      latencyMs?: number;
    },
    trigger: NoteTrigger = 'heartbeat',
  ): Promise<string> {
    const key = draft.trackId ?? '__scene__';
    const stats = this.stats.get(key) ?? newStats();
    const who = draft.trackId ? this.personByTrack.get(draft.trackId) : undefined;
    const candidate: Omit<NoteDoc, 'serverAt'> = {
      detectedAt: epochMs,
      untilAt: epochMs,
      ...(draft.trackId ? {trackId:draft.trackId} : {}),
      ...(who ? { personName: who.name, ...(who.id ? { personId: who.id } : {}) } : {}),
      activity: draft.activity,
      posture: draft.posture,
      ...(draft.zone ? { zone: draft.zone } : {}),
      concern: draft.concern,
      summary: draft.summary,
      source: draft.source,
      ...(draft.latencyMs !== undefined ? { latencyMs: draft.latencyMs } : {}),
      ...(this.simulated !== undefined ? { simulated: this.simulated } : {}),
    };

    const lastNote = this.lastNotes.get(key);
    if (lastNote && mergeNote(lastNote.doc, candidate)) {
      const nextUntil = Math.max(lastNote.doc.untilAt, epochMs);
      stats.updates += 1;
      const details = this.detailsFor(stats, lastNote.doc.details?.trigger ?? trigger, candidate.posture);
      // A note that started before the face was recognized gets the name once known.
      const naming = who && !lastNote.doc.personName
        ? { personName: who.name, ...(who.id ? { personId: who.id } : {}) } : {};
      await this.repos.notes.extend(this.homeId, lastNote.id, nextUntil, {
        summary: candidate.summary,
        concern: candidate.concern,
        posture: candidate.posture,
        ...(details ? { details } : {}),
        ...naming,
      });
      Object.assign(lastNote.doc, naming);
      lastNote.doc = {
        ...lastNote.doc,
        untilAt: nextUntil,
        summary: candidate.summary,
        concern: candidate.concern,
        posture: candidate.posture,
        ...(details ? { details } : {}),
      };
      return lastNote.id;
    }

    // Close out the previous note for this person: it lasted until now, and its final
    // observations (time per posture, movement) belong to it, not to the new note.
    if (lastNote && lastNote.doc.untilAt < epochMs && epochMs - lastNote.doc.untilAt <= MERGE_MAX_GAP_MS &&
        stats.lastT !== null) {
      const details = this.detailsFor(stats, lastNote.doc.details?.trigger ?? 'heartbeat', lastNote.doc.posture);
      try {
        await this.repos.notes.extend(this.homeId, lastNote.id, epochMs, details ? { details } : {});
      } catch {
        // A failed close-out must not block the new note.
      }
    }

    const fresh = newStats();
    fresh.lastT = stats.lastT;
    fresh.lastLabel = stats.lastLabel;
    fresh.stance = stats.stance;
    fresh.activity = stats.activity;
    fresh.lastPeople = stats.lastPeople;
    fresh.peakPeople = stats.lastPeople;
    this.stats.set(key, fresh);
    const details = this.detailsFor(fresh, trigger, candidate.posture);
    if (details) candidate.details = details;

    const id = await this.repos.notes.create(this.homeId, candidate);
    this.lastNotes.set(key, {
      id,
      doc: {
        ...candidate,
        serverAt: { seconds: Math.floor(epochMs / 1000), nanoseconds: 0 },
      },
    });
    if (this.lastNotes.size > 128) this.lastNotes.delete(this.lastNotes.keys().next().value!);
    return id;
  }

  /** Structured details for a note from the observations gathered so far. */
  private detailsFor(stats: NoteStats, trigger: NoteTrigger, posture: Posture): NoteDetails | undefined {
    const a = stats.activity;
    const postureSec = Object.fromEntries(Object.entries(stats.postureMs)
      .filter(([, ms]) => ms >= 1000)
      .map(([p, ms]) => [p, Math.round(ms / 1000)]));
    const d: NoteDetails = {
      trigger,
      // Only a finer form of this note's posture (e.g. reclining for sitting), never a
      // later, different posture.
      ...(stats.stance && stats.stance !== posture && stanceToPosture(stats.stance) === posture
        ? { stance: stats.stance } : {}),
      ...(a ? { activityKind: a.kind, confidence: a.confidence, evidence: a.evidence.slice(0, 4) } : {}),
      ...(a?.objects?.length ? { objects: a.objects.slice(0, 6) } : {}),
      ...(stats.motionN >= 5 ? { motion: motionLevel(stats.motionSum / stats.motionN) } : {}),
      ...(stats.peakPeople > 0 ? { peopleInView: stats.peakPeople } : {}),
      ...(Object.keys(postureSec).length ? { postureSec } : {}),
      ...(stats.updates > 0 ? { updates: stats.updates } : {}),
    };
    return Object.keys(d).length ? d : undefined;
  }

  /** Accumulates one tick of observation for a person (time per posture, movement, company). */
  private observe(
    key: string,
    now: number,
    subject: { posture: Posture; stance?: Stance; activity?: ActivityState; motionEnergy?: number },
    peopleInView: number,
  ): void {
    const s = this.stats.get(key) ?? newStats();
    if (s.lastT !== null && s.lastLabel) {
      const dt = Math.min(MAX_TICK_GAP_MS, Math.max(0, now - s.lastT));
      s.postureMs[s.lastLabel] = (s.postureMs[s.lastLabel] ?? 0) + dt;
    }
    s.lastT = now;
    s.lastLabel = subject.stance ?? subject.posture;
    s.stance = subject.stance;
    s.activity = subject.activity;
    if (typeof subject.motionEnergy === 'number' && Number.isFinite(subject.motionEnergy)) {
      s.motionSum += subject.motionEnergy;
      s.motionN += 1;
    }
    s.peakPeople = Math.max(s.peakPeople, peopleInView);
    s.lastPeople = peopleInView;
    this.stats.set(key, s);
  }

  /**
   * Timeline note for a counting rule: "went through the bathroom door (3rd since 22:00)".
   * Each count is its own note so the timeline and Ask can list every occurrence.
   */
  async onCount(update: CountUpdate, clause: RuleClause, epochMs: number, tz: string): Promise<string> {
    const { counter, event } = update;
    const thing = countedThing(clause);
    const since = clause.schedule.all_day ? 'today' : `since ${formatHomeTime(counter.windowStart, tz)}`;
    const target = counter.n !== null && counter.op !== 'track'
      ? `; rule ${counter.op.replace('_', ' ')} ${counter.n}` : '';
    const posture = event.posture ?? 'unclear';
    const note: Omit<NoteDoc, 'serverAt'> = {
      detectedAt: epochMs,
      untilAt: epochMs,
      ...(event.trackId && event.trackId !== 'scene' ? { trackId: event.trackId } : {}),
      ...(event.personName ? { personName: event.personName, ...(event.personId ? { personId: event.personId } : {}) } : {}),
      activity: `${thing} (${ordinal(counter.count)} ${since})`.slice(0, 160),
      posture,
      ...(clause.zone_name ? { zone: clause.zone_name } : event.zone ? { zone: event.zone } : {}),
      concern: 'none',
      summary: `Counted ${counter.count} ${since} for "${counter.label}".`.slice(0, 500),
      source: 'pose_only',
      details: {
        trigger: 'rule_count',
        evidence: [`count ${counter.count} ${since}${target}`.slice(0, 80)],
        ...(event.stance && event.stance !== posture ? { stance: event.stance } : {}),
      },
      ...(this.simulated !== undefined ? { simulated: this.simulated } : {}),
    };
    return this.repos.notes.create(this.homeId, note);
  }

  /**
   * "Cashier counter unattended 10:02–10:15 (13 min)" / "Away through the bathroom door
   * 10:02–10:15 (13 min)": one note spanning the time an area was left.
   */
  async onAway(event: DetectorEvent, tz: string): Promise<string | null> {
    if (!event.zone || event.awayMs === undefined || event.awaySince === undefined) return null;
    const until = event.detectedAt ?? event.awaySince + event.awayMs;
    const area = event.zone.replace(/_/g, ' ');
    const span = `${formatHomeTime(event.awaySince, tz)}–${formatHomeTime(until, tz)}`;
    const minutes = Math.max(1, Math.round(event.awayMs / 60_000));
    const activity = event.awayThrough ? `away through the ${area}` : `${area} unattended`;
    const summary = event.awayThrough
      ? `Went through the ${area} at ${formatHomeTime(event.awaySince, tz)} and came back at ${formatHomeTime(until, tz)} (${minutes} min).`
      : `Nobody at the ${area} ${span} (${minutes} min).`;
    const note: Omit<NoteDoc, 'serverAt'> = {
      detectedAt: event.awaySince,
      untilAt: Math.max(event.awaySince, until),
      ...(event.trackId && event.trackId !== 'scene' ? { trackId: event.trackId } : {}),
      ...(event.personName ? { personName: event.personName, ...(event.personId ? { personId: event.personId } : {}) } : {}),
      activity: `${activity} (${minutes} min)`.slice(0, 160),
      posture: 'unclear',
      zone: event.zone,
      concern: 'none',
      summary: summary.slice(0, 500),
      source: 'pose_only',
      details: { trigger: 'zone_entry', evidence: [`away ${span}`.slice(0, 80)] },
      ...(this.simulated !== undefined ? { simulated: this.simulated } : {}),
    };
    return this.repos.notes.create(this.homeId, note);
  }

  async onEvent(
    event: DetectorEvent,
    opts: NoteEventOptions = {},
  ): Promise<string | null> {
    const epochMs = opts.epochMs ?? event.detectedAt ?? this.clock.epochMs();
    if (event.personName && event.trackId) {
      this.personByTrack.set(event.trackId, { name: event.personName, ...(event.personId ? { id: event.personId } : {}) });
    }
    const prevTrackPosture = this.postureByTrack.get(event.trackId);
    const prevTrackZone = this.zoneByTrack.has(event.trackId)
      ? this.zoneByTrack.get(event.trackId)
      : undefined;
    const posture = opts.posture ?? event.posture ?? prevTrackPosture ?? this.currentPosture;
    const zone = opts.zone ?? event.zone ?? prevTrackZone;

    switch (event.type) {
      case 'person_left': {
        this.visibleTrackIds.delete(event.trackId);
        const departedZone = opts.zone ?? event.zone ?? prevTrackZone ?? this.currentZone;
        this.postureByTrack.delete(event.trackId);
        this.zoneByTrack.delete(event.trackId);
        this.lastHeartbeatByTrack.delete(event.trackId);
        if (departedZone) this.lastZone = departedZone;
        if (this.visibleTrackIds.size) return null;
        this.personVisible = false;
        this.currentZone = undefined;
        this.firstVisibleMonotonic = null;
        this.firstAiNoteAttempted = false;
        if (this.emptySinceMonotonic === null) {
          this.emptySinceMonotonic = event.t;
        }
        return null;
      }

      case 'person_arrived':
      case 'posture_change':
      case 'zone_entry':
      case 'zone_exit': {
        this.visibleTrackIds.add(event.trackId);
        this.currentTrackId = event.trackId;
        if (!this.personVisible || this.firstVisibleMonotonic === null) {
          this.firstVisibleMonotonic = event.t;
          this.firstAiNoteAttempted = false;
        }
        this.personVisible = true;
        this.emptySinceMonotonic = null;
        this.noOneNoteWritten = false;
        this.postureByTrack.set(event.trackId, posture);
        this.currentPosture = posture;
        if (event.type === 'zone_exit') {
          this.zoneByTrack.set(event.trackId, undefined);
          this.currentZone = undefined;
        } else {
          this.zoneByTrack.set(event.trackId, zone);
          this.currentZone = zone;
        }
        if (zone) this.lastZone = zone;
        this.lastHeartbeatByTrack.set(event.trackId, event.t);
        this.lastHeartbeatMonotonic = event.t;

        const draftZone = event.type === 'zone_exit' ? zone : this.zoneByTrack.get(event.trackId);
        const draft = await this.buildDraft(posture, draftZone, event);
        return this.writeOrMerge(epochMs, {
          ...draft,
          trackId: event.trackId,
          zone: draftZone,
        }, TRIGGER_BY_EVENT[event.type]);
      }

      case 'possible_fall':
      case 'help_gesture':
      case 'fall_resolved':
      case 'still_too_long':
      case 'tracking_restored': {
        this.visibleTrackIds.add(event.trackId);
        this.currentTrackId = event.trackId;
        if (!this.personVisible || this.firstVisibleMonotonic === null) {
          this.firstVisibleMonotonic = event.t;
          this.firstAiNoteAttempted = false;
        }
        this.personVisible = true;
        this.emptySinceMonotonic = null;
        this.noOneNoteWritten = false;
        this.postureByTrack.set(event.trackId, posture);
        this.currentPosture = posture;
        if (zone) {
          this.zoneByTrack.set(event.trackId, zone);
          this.currentZone = zone;
          this.lastZone = zone;
        }
        this.lastHeartbeatByTrack.set(event.trackId, event.t);
        this.lastHeartbeatMonotonic = event.t;

        const draft = await this.buildDraft(posture, zone, event);
        return this.writeOrMerge(epochMs, { ...draft, trackId:event.trackId, zone }, TRIGGER_BY_EVENT[event.type]);
      }

      case 'visual_activity': {
        // An activity judged by the AI visual check ("knitting"); ending it is not news.
        const v = event.visual;
        if (!v?.active) return null;
        this.lastHeartbeatMonotonic = event.t;
        const label = v.label.replace(/_/g, ' ');
        const where = zone ? ` ${placeFor(zone)}` : '';
        return this.writeOrMerge(epochMs, {
          trackId: event.trackId,
          activity: label,
          posture,
          zone,
          concern: 'none',
          summary: `${label.charAt(0).toUpperCase()}${label.slice(1)}${where} (seen by ${v.route === 'in_cloud' ? 'cloud' : 'on-device'} AI).`,
          source: v.route === 'in_cloud' ? 'in_cloud' : v.route === 'on_device' ? 'on_device' : 'pose_only',
        }, 'activity');
      }

      case 'activity_change': {
        this.visibleTrackIds.add(event.trackId);
        this.personVisible = true;
        this.emptySinceMonotonic = null;
        this.noOneNoteWritten = false;
        // An activity ending is not news; the next posture/heartbeat note covers it.
        if (!event.activity) return null;
        this.lastHeartbeatMonotonic = event.t;
        const d = poseOnlyNoteDraft(posture, zone, undefined, { activity: event.activity });
        return this.writeOrMerge(epochMs, { ...d, posture, source: 'pose_only', trackId: event.trackId, zone }, 'activity');
      }

      case 'no_movement':
      case 'fall_backstop':
      case 'lost_sight_after_drop':
      case 'tracking_lost': {
        const refZone = zone ?? this.lastZone;
        const draft = await this.buildDraft(posture, refZone, event);
        return this.writeOrMerge(epochMs, {
          ...draft,
          trackId: event.trackId && event.trackId.toLowerCase() !== 'home' ? event.trackId : undefined,
          zone: refZone,
        }, 'safety_event');
      }

      case 'absence': {
        const isSceneAbsence = !event.trackId || event.trackId.toLowerCase() === 'home';
        if (!isSceneAbsence) {
          this.visibleTrackIds.delete(event.trackId);
          this.postureByTrack.delete(event.trackId);
          this.zoneByTrack.delete(event.trackId);
          this.lastHeartbeatByTrack.delete(event.trackId);
        }
        this.personVisible = this.visibleTrackIds.size > 0;
        const refZone = opts.zone ?? event.zone ?? this.lastZone;
        const draft = await this.buildDraft('unclear', refZone, event);
        return this.writeOrMerge(epochMs, {
          ...draft,
          ...(isSceneAbsence ? {} : { trackId: event.trackId }),
          zone: refZone,
        }, 'absence');
      }

      default:
        return null;
    }
  }

  /**
   * Periodic monotonic tick:
   *  - While someone is visible: writes (or merges) a heartbeat note every `heartbeatMs` (5 min),
   *    plus background AI descriptions (Nano first, cloud fallback) on changes and every `aiNoteMs`.
   *  - While empty: writes ONE "No one in view" note after `emptyThresholdMs` (10 s) and
   *    NO heartbeats thereafter until someone returns.
   */
  async tick(
    monotonicNow: number,
    epochMs: number,
    opts: NoteTickOptions = {},
  ): Promise<string | null> {
    if (opts.subjects) {
      this.visibleTrackIds = new Set(opts.subjects.map(s => s.trackId));
      for (const subject of opts.subjects) {
        this.observe(subject.trackId, monotonicNow, subject, opts.subjects.length);
        if (subject.personName) this.personByTrack.set(subject.trackId, { name: subject.personName, ...(subject.personId ? { id: subject.personId } : {}) });
        else this.personByTrack.delete(subject.trackId);
        this.postureByTrack.set(subject.trackId, subject.posture);
        this.zoneByTrack.set(subject.trackId, subject.zone);
        if (subject.zone) this.lastZone = subject.zone;
        if (!this.lastHeartbeatByTrack.has(subject.trackId)) {
          this.lastHeartbeatByTrack.set(subject.trackId, this.lastHeartbeatMonotonic ?? monotonicNow);
        }
      }
      // People out of view are not accumulating time in their last posture.
      for (const [key, st] of this.stats) if (!this.visibleTrackIds.has(key)) st.lastT = null;
    }

    if (opts.personVisible !== undefined) {
      if (opts.personVisible && !this.personVisible) {
        this.personVisible = true;
        this.emptySinceMonotonic = null;
        this.noOneNoteWritten = false;
        this.firstVisibleMonotonic = monotonicNow;
        this.firstAiNoteAttempted = false;
        if (this.lastHeartbeatMonotonic === null) {
          this.lastHeartbeatMonotonic = monotonicNow;
        }
      } else if (!opts.personVisible && this.personVisible) {
        this.personVisible = false;
        this.emptySinceMonotonic = monotonicNow;
        this.firstVisibleMonotonic = null;
        this.firstAiNoteAttempted = false;
        // Whoever comes in next gets a fresh description.
        this.aiLastStart = null;
        this.aiLastSig = null;
      }
    }

    let aiNoteId: string | null = null;
    if (this.aiReady) {
      const ready = this.aiReady;
      this.aiReady = null;
      // Only if that person is still here; the description is of a moment ago.
      if (this.visibleTrackIds.has(ready.trackId)) {
        aiNoteId = await this.writeOrMerge(epochMs, { ...ready.draft, trackId: ready.trackId, zone: ready.zone }, 'activity');
        this.lastHeartbeatMonotonic = monotonicNow;
      }
    }
    if (opts.subjects && opts.personVisible !== false) this.maybeStartAiNote(monotonicNow, opts.subjects);
    if (aiNoteId) return aiNoteId;

    if (opts.posture !== undefined) this.currentPosture = opts.posture;
    if (opts.zone !== undefined) {
      this.currentZone = opts.zone;
      this.lastZone = opts.zone;
    }

    if (this.personVisible) {
      if (this.lastHeartbeatMonotonic === null) {
        this.lastHeartbeatMonotonic = monotonicNow;
        if (this.firstVisibleMonotonic === null) this.firstVisibleMonotonic = monotonicNow;
        return null;
      }

      if (opts.subjects?.length) {
        let lastId: string | null = null;
        for (const subject of opts.subjects) {
          const lastBeat = this.lastHeartbeatByTrack.get(subject.trackId) ?? this.lastHeartbeatMonotonic;
          if (monotonicNow - lastBeat < this.heartbeatMs) continue;
          this.lastHeartbeatByTrack.set(subject.trackId, monotonicNow);
          this.lastHeartbeatMonotonic = monotonicNow;
          // Heartbeats are pose-only; AI descriptions come from the background refresh.
          const draft = { ...poseOnlyNoteDraft(subject.posture, subject.zone, undefined, subject), posture: subject.posture, source: 'pose_only' as const };
          lastId = await this.writeOrMerge(epochMs, { ...draft, zone: subject.zone, trackId: subject.trackId });
        }
        return lastId;
      }

      if (monotonicNow - this.lastHeartbeatMonotonic >= this.heartbeatMs) {
        this.lastHeartbeatMonotonic = monotonicNow;
        const draft = await this.buildDraft(this.currentPosture, this.currentZone);
        return this.writeOrMerge(epochMs, {
          ...draft,
          trackId: this.currentTrackId,
          zone: this.currentZone,
        });
      }
      return null;
    }

    // Nobody in view: NO heartbeats, only ONE "No one in view" note after 10 s empty
    if (this.emptySinceMonotonic === null) {
      this.emptySinceMonotonic = monotonicNow;
      return null;
    }

    if (!this.noOneNoteWritten && monotonicNow - this.emptySinceMonotonic >= this.emptyThresholdMs) {
      this.noOneNoteWritten = true;
      const lastZoneLabel = this.lastZone
        ? `No one in view (last seen near ${this.lastZone.replace(/_/g, ' ')}).`
        : 'No one in view.';
      return this.writeOrMerge(epochMs, {
        activity: 'No one in view',
        posture: 'unclear',
        zone: this.lastZone,
        concern: 'none',
        summary: lastZoneLabel,
        source: 'pose_only',
      }, 'empty');
    }

    return null;
  }
}
