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

const MERGE_MAX_GAP_MS = 10 * 60_000;
const DEFAULT_HEARTBEAT_MS = 5 * 60_000;
const DEFAULT_EMPTY_THRESHOLD_MS = 10_000;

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
): { activity: string; summary: string; concern: Concern } {
  const zoneText = zone ? zone.replace(/_/g, ' ') : undefined;
  const place = zoneText ? `in the ${zoneText}` : 'in the room';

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
  /** Optional earlier delay (ms) for the first on-device AI note after someone arrives. */
  firstAiNoteDelayMs?: number;
  emptyThresholdMs?: number;
  clock?: Clock;
  simulated?: boolean;
  generateAiNote?: (ctx: {
    posture: Posture;
    zone?: string;
    event?: DetectorEvent;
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
  subjects?: Array<{trackId:string;posture:Posture;zone?:string}>;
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

  constructor(opts: NoteWriterOptions) {
    this.repos = opts.repos;
    this.homeId = opts.homeId;
    this.heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.firstAiNoteDelayMs = opts.firstAiNoteDelayMs;
    this.emptyThresholdMs = opts.emptyThresholdMs ?? DEFAULT_EMPTY_THRESHOLD_MS;
    this.clock = opts.clock ?? systemClock;
    this.simulated = opts.simulated;
    this.generateAiNote = opts.generateAiNote;
  }

  private async buildDraft(
    posture: Posture,
    zone: string | undefined,
    event?: DetectorEvent,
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

    if (!event && this.generateAiNote) {
      try {
        const ai = await this.generateAiNote({ posture, zone, event });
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

    const fallback = poseOnlyNoteDraft(posture, zone, event?.detail);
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
  ): Promise<string> {
    const candidate: Omit<NoteDoc, 'serverAt'> = {
      detectedAt: epochMs,
      untilAt: epochMs,
      ...(draft.trackId ? {trackId:draft.trackId} : {}),
      activity: draft.activity,
      posture: draft.posture,
      ...(draft.zone ? { zone: draft.zone } : {}),
      concern: draft.concern,
      summary: draft.summary,
      source: draft.source,
      ...(draft.latencyMs !== undefined ? { latencyMs: draft.latencyMs } : {}),
      ...(this.simulated !== undefined ? { simulated: this.simulated } : {}),
    };

    const key = draft.trackId ?? '__scene__';
    const lastNote = this.lastNotes.get(key);
    if (lastNote && mergeNote(lastNote.doc, candidate)) {
      const nextUntil = Math.max(lastNote.doc.untilAt, epochMs);
      await this.repos.notes.extend(this.homeId, lastNote.id, nextUntil, {
        summary: candidate.summary,
        concern: candidate.concern,
        posture: candidate.posture,
      });
      lastNote.doc = {
        ...lastNote.doc,
        untilAt: nextUntil,
        summary: candidate.summary,
        concern: candidate.concern,
        posture: candidate.posture,
      };
      return lastNote.id;
    }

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

  async onEvent(
    event: DetectorEvent,
    opts: NoteEventOptions = {},
  ): Promise<string | null> {
    const epochMs = opts.epochMs ?? event.detectedAt ?? this.clock.epochMs();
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
        });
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
        return this.writeOrMerge(epochMs, { ...draft, trackId: event.trackId, zone });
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
        });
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
        });
      }

      default:
        return null;
    }
  }

  /**
   * Periodic monotonic tick:
   *  - While someone is visible: writes (or merges) a heartbeat note every `heartbeatMs` (5 min),
   *    plus an optional single early on-device AI note after `firstAiNoteDelayMs`.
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
      for (const s of opts.subjects) {
        this.postureByTrack.set(s.trackId, s.posture);
        this.zoneByTrack.set(s.trackId, s.zone);
        if (s.zone) this.lastZone = s.zone;
        if (!this.lastHeartbeatByTrack.has(s.trackId)) {
          this.lastHeartbeatByTrack.set(s.trackId, this.lastHeartbeatMonotonic ?? monotonicNow);
        }
      }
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
      }
    }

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

      // Optional single early on-device AI enrichment for a solo visible person
      if (
        this.firstAiNoteDelayMs !== undefined &&
        !this.firstAiNoteAttempted &&
        this.generateAiNote &&
        this.firstVisibleMonotonic !== null &&
        monotonicNow - this.firstVisibleMonotonic >= this.firstAiNoteDelayMs &&
        (!opts.subjects || opts.subjects.length === 1)
      ) {
        this.firstAiNoteAttempted = true;
        const subject = opts.subjects?.[0];
        const posture = subject?.posture ?? this.currentPosture;
        const zone = subject ? subject.zone : this.currentZone;
        const trackId = subject?.trackId ?? this.currentTrackId;
        try {
          const ai = await this.generateAiNote({ posture, zone });
          if (ai) {
            const checked = crossCheckNoteWithPose(ai.note, posture);
            this.lastHeartbeatMonotonic = monotonicNow;
            if (trackId) this.lastHeartbeatByTrack.set(trackId, monotonicNow);
            return this.writeOrMerge(epochMs, {
              ...checked,
              source: ai.route,
              latencyMs: ai.latencyMs,
              trackId,
              zone,
            });
          }
        } catch {
          // Ignore transient AI errors; standard heartbeat cadence continues
        }
      }

      if (opts.subjects?.length) {
        let lastId: string | null = null;
        for (const subject of opts.subjects) {
          const lastBeat = this.lastHeartbeatByTrack.get(subject.trackId) ?? this.lastHeartbeatMonotonic;
          if (monotonicNow - lastBeat < this.heartbeatMs) continue;
          this.lastHeartbeatByTrack.set(subject.trackId, monotonicNow);
          this.lastHeartbeatMonotonic = monotonicNow;
          // Full-frame AI descriptions cannot safely be assigned to one of several people.
          const draft = opts.subjects.length > 1
            ? { ...poseOnlyNoteDraft(subject.posture, subject.zone), posture: subject.posture, source: 'pose_only' as const }
            : await this.buildDraft(subject.posture, subject.zone);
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
      });
    }

    return null;
  }
}
