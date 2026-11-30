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
import type { FrameFocus } from '@/vision/crop';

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
  const place = zone ? `in the ${zone.replace(/_/g, ' ')}` : 'in the room';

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
  if (eventDetail === 'absence') {
    return {
      activity: 'No one in view',
      summary: zone
        ? `Not seen for a while (last seen near ${zone.replace(/_/g, ' ')}).`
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
  emptyThresholdMs?: number;
  clock?: Clock;
  simulated?: boolean;
  generateAiNote?: (ctx: {
    posture: Posture;
    zone?: string;
    event?: DetectorEvent;
    trackId?: string;
    /** Crop region around the person this note describes, when known. */
    focus?: FrameFocus;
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
  subjects?: Array<{trackId:string;posture:Posture;zone?:string;focus?:FrameFocus}>;
  personVisible?: boolean;
  posture?: Posture;
  zone?: string;
}

export class NoteWriter {
  private readonly repos: LookoutRepos;
  private readonly homeId: string;
  private readonly heartbeatMs: number;
  private readonly emptyThresholdMs: number;
  private readonly clock: Clock;
  private readonly simulated?: boolean;
  private readonly generateAiNote?: NoteWriterOptions['generateAiNote'];

  private personVisible = false;
  private currentTrackId: string | undefined;
  private visibleTrackIds = new Set<string>();
  private currentPosture: Posture = 'unclear';
  private currentZone: string | undefined;
  private lastZone: string | undefined;
  private emptySinceMonotonic: number | null = null;
  private noOneNoteWritten = false;
  private lastHeartbeatMonotonic: number | null = null;
  private lastNotes = new Map<string, { id: string; doc: NoteDoc }>();

  constructor(opts: NoteWriterOptions) {
    this.repos = opts.repos;
    this.homeId = opts.homeId;
    this.heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.emptyThresholdMs = opts.emptyThresholdMs ?? DEFAULT_EMPTY_THRESHOLD_MS;
    this.clock = opts.clock ?? systemClock;
    this.simulated = opts.simulated;
    this.generateAiNote = opts.generateAiNote;
  }

  private async buildDraft(
    posture: Posture,
    zone: string | undefined,
    event?: DetectorEvent,
    subject?: { trackId?: string; focus?: FrameFocus },
  ): Promise<{
    activity: string;
    posture: Posture;
    concern: Concern;
    summary: string;
    source: InferenceRoute;
    latencyMs?: number;
  }> {
    // Safety / absence events always write deterministic calm prose directly
    if (
      event &&
      (event.type === 'possible_fall' ||
        event.type === 'help_gesture' ||
        event.type === 'absence' ||
        event.type === 'fall_resolved' ||
        event.type === 'still_too_long')
    ) {
      const d = poseOnlyNoteDraft(posture, zone, event.type);
      return { ...d, posture, source: 'pose_only' };
    }

    if (!event && this.generateAiNote) {
      try {
        const ai = await this.generateAiNote({
          posture, zone, event,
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
    const posture = opts.posture ?? event.posture ?? this.currentPosture;
    const zone = opts.zone ?? event.zone ?? this.currentZone;

    switch (event.type) {
      case 'person_left': {
        this.visibleTrackIds.delete(event.trackId);
        if (this.visibleTrackIds.size) return null;
        this.personVisible = false;
        this.lastZone = event.zone ?? this.currentZone ?? this.lastZone;
        this.currentZone = undefined;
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
        this.personVisible = true;
        this.emptySinceMonotonic = null;
        this.noOneNoteWritten = false;
        this.currentPosture = posture;
        this.currentZone = event.type === 'zone_exit' ? undefined : zone;
        if (zone) this.lastZone = zone;
        this.lastHeartbeatMonotonic = event.t;

        const draft = await this.buildDraft(posture, this.currentZone ?? zone, event);
        return this.writeOrMerge(epochMs, {
          ...draft,
          trackId: event.trackId,
          zone: this.currentZone ?? zone,
        });
      }

      case 'possible_fall':
      case 'help_gesture':
      case 'fall_resolved':
      case 'still_too_long': {
        this.visibleTrackIds.add(event.trackId);
        this.currentTrackId = event.trackId;
        this.personVisible = true;
        this.emptySinceMonotonic = null;
        this.noOneNoteWritten = false;
        this.currentPosture = posture;
        if (zone) {
          this.currentZone = zone;
          this.lastZone = zone;
        }
        this.lastHeartbeatMonotonic = event.t;

        const draft = await this.buildDraft(posture, zone, event);
        return this.writeOrMerge(epochMs, { ...draft, trackId:event.trackId, zone });
      }

      case 'absence': {
        this.visibleTrackIds.delete(event.trackId);
        this.personVisible = this.visibleTrackIds.size > 0;
        const refZone = event.zone ?? this.lastZone;
        const draft = await this.buildDraft('unclear', refZone, event);
        return this.writeOrMerge(epochMs, { ...draft, trackId: event.trackId, activity: 'person not seen', summary: 'Tracked person not seen for a while.', zone: refZone });
      }

      default:
        return null;
    }
  }

  /**
   * Periodic monotonic tick:
   *  - While someone is visible: writes (or merges) a heartbeat note every `heartbeatMs` (5 min).
   *  - While empty: writes ONE "No one in view" note after `emptyThresholdMs` (10 s) and
   *    NO heartbeats thereafter until someone returns.
   */
  async tick(
    monotonicNow: number,
    epochMs: number,
    opts: NoteTickOptions = {},
  ): Promise<string | null> {
    if (opts.subjects) this.visibleTrackIds = new Set(opts.subjects.map(s => s.trackId));
    if (opts.personVisible !== undefined) {
      if (opts.personVisible && !this.personVisible) {
        this.personVisible = true;
        this.emptySinceMonotonic = null;
        this.noOneNoteWritten = false;
        if (this.lastHeartbeatMonotonic === null) {
          this.lastHeartbeatMonotonic = monotonicNow;
        }
      } else if (!opts.personVisible && this.personVisible) {
        this.personVisible = false;
        this.emptySinceMonotonic = monotonicNow;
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
        return null;
      }
      if (monotonicNow - this.lastHeartbeatMonotonic >= this.heartbeatMs) {
        this.lastHeartbeatMonotonic = monotonicNow;
        if (opts.subjects?.length) {
          let lastId: string | null = null;
          for (const subject of opts.subjects) {
            // Full-frame AI descriptions cannot safely be assigned to one of several people;
            // a crop focused on (and outlining) this person can.
            const draft = opts.subjects.length > 1 && !subject.focus
              ? {...poseOnlyNoteDraft(subject.posture, subject.zone),posture:subject.posture,source:'pose_only' as const}
              : await this.buildDraft(subject.posture, subject.zone, undefined, subject);
            lastId = await this.writeOrMerge(epochMs,{...draft,zone:subject.zone,trackId:subject.trackId});
          }
          return lastId;
        }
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
