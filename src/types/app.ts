/**
 * Web-internal types for Lookout, strictly building on contract/types.ts v1.0.
 * Shared Firestore wire formats always import from @contract/types.
 */
import type {
  AiReadiness,
  AskOutput,
  Concern,
  Decision,
  EscalationReason,
  HubState,
  InferenceRoute,
  Posture,
  RouteStep,
  Timestamp,
  Zone,
} from '@contract/types';

export type { AskOutput };
import type { ActivityState } from '@/activity/types';

export interface Clock {
  /** Monotonic milliseconds (performance.now()). Use for all durations. */
  now(): number;
  /** Wall-clock epoch milliseconds (Date.now()). Use for stored detectedAt. */
  epochMs(): number;
}

export const systemClock: Clock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  epochMs: () => Date.now(),
};

export interface AppConfig {
  detect: {
    fallDropVel: number;
    lowTorsoDeg: number;
    lowHoldSec: number;
    slowFloorSec: number;
    noMoveSec: number;
    backstopSec: number;
    helpHoldSec: number;
    stillMin: number;
    minPoseConfidence: number;
  };
  notes: {
    heartbeatMin: number;
  };
  ai: {
    cloudFastModel: string;
    cloudStrongModel: string;
    onDeviceMaxTokens: number;
    onDeviceMaxTokensAndroid: number;
    onDeviceMaxTokensIos: number;
    askHubTimeoutSec: number;
  };
  caps: {
    cloudCallsPerHomePerDay: number;
    cloudFramesPerHomePerDay: number;
    demoCloudCallsPerSession: number;
  };
  escalation: {
    repeatMin: number;
    backupMin: number;
    maxMin: number;
  };
  demo: {
    enabled: boolean;
  };
  app: {
    minVersion: string;
  };
  hub: {
    minVersion: string;
  };
}

// ---------- Vision & Tracking ----------

export interface Landmark {
  x: number;
  y: number;
  z?: number;
  visibility: number;
}

export interface PoseFrame {
  /** Monotonic timestamp in ms (performance.now()). */
  t: number;
  poses: Landmark[][];
  /** Optional average frame luminance 0..255 for coverage monitoring. */
  meanLuma?: number;
  /** Video frame width / height ratio (defaults to 1 when omitted). */
  aspectRatio?: number;
}

export interface BoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Track {
  id: string;
  landmarks: Landmark[];
  hipCenter: [number, number];
  bbox: BoundingBox;
  lostForMs: number;
  lastSeenAt: number;
}

/**
 * Fine-grained body stance used inside the hub. Stored notes keep the contract's
 * coarse `Posture` (Firestore rules accept only those values); see `stanceToPosture`.
 */
export type Stance = Posture | 'reclining' | 'kneeling' | 'squatting';

export interface FeatureSample {
  t: number;
  bodyH: number;
  hipX: number;
  hipY: number;
  /** Vertical downward hip velocity in bodyH/s (+ = moving downward). */
  hipVy: number;
  /** Angle between shoulder-mid->hip-mid and vertical in degrees (0 upright, 90 horizontal). */
  torsoAngle: number;
  /** Bounding box width / height. */
  aspect: number;
  headBelowHips: boolean;
  low: boolean;
  visibility: number;
  /** Normalized landmark motion energy per second. */
  motionEnergy: number;
  posture: Posture;
  /** Finer stance (reclining / kneeling / squatting) when the legs show it. */
  stance?: Stance;
}

export interface CoverageHealth {
  state: HubState;
  fps: number;
  frameAgeMs: number;
  meanLuma: number;
  visibility: number;
  reason?: string;
}

export interface PrivacyController {
  active(): boolean;
  untilMs(): number | null;
}

// ---------- Detectors & Episodes ----------

export type DetectorEventType =
  | 'possible_fall'
  | 'fall_backstop'
  | 'no_movement'
  | 'lost_sight_after_drop'
  | 'fall_resolved'
  | 'help_gesture'
  | 'posture_change'
  | 'activity_change'
  /** Each whole minute a person stays inside an area (zone + dwellMin). */
  | 'zone_dwell'
  /** Each whole minute a person holds a posture (posture/stance + holdMin). */
  | 'posture_hold'
  /** A counting rule's window ended (used for "fewer than" / "not by" checks). */
  | 'rule_window_end'
  /** Each whole minute an area stays empty (zone + vacantMin). */
  | 'zone_vacant'
  /** Someone is back in an area after it was left (zone + awayMs + awaySince). */
  | 'zone_reoccupied'
  /** An open-vocabulary activity started or ended, as judged by AI visual checks. */
  | 'visual_activity'
  | 'zone_entry'
  | 'zone_exit'
  | 'person_arrived'
  | 'person_left'
  | 'tracking_lost'
  | 'tracking_restored'
  | 'absence'
  | 'still_too_long';

export interface DetectorEvent {
  type: DetectorEventType;
  trackId: string;
  episodeId?: string;
  /** Monotonic timestamp ms. */
  t: number;
  /** Optional epoch ms when generated. */
  detectedAt?: number;
  poseScore?: number;
  zone?: string;
  posture?: Posture;
  lastSeenAt?: number;
  absenceMin?: number;
  stillMin?: number;
  /** Stable monotonic start of a duration condition, for per-episode rule deduplication. */
  durationStartedAt?: number;
  detail?: string;
  /** For activity_change: the activity that started (null when it ended). */
  activity?: ActivityState | null;
  /** Fine stance at the time of the event (reclining, kneeling, ...). */
  stance?: Stance;
  dwellMin?: number;
  holdMin?: number;
  vacantMin?: number;
  /** zone_reoccupied: how long the area was left, and when it was left (epoch ms). */
  awayMs?: number;
  awaySince?: number;
  /** zone_reoccupied: the person left the view through this area (a doorway). */
  awayThrough?: boolean;
  /** Name of the enrolled person on this track, when their face was recognized. */
  personId?: string;
  personName?: string;
  /** visual_activity: what the AI check saw. */
  visual?: { label: string; question: string; active: boolean; route: InferenceRoute; reason?: string };
}

export type EpisodeStatus = 'open' | 'alerted' | 'watching' | 'resolved';

export interface Episode {
  id: string;
  trackId: string;
  openedAt: number;
  detectedAt: number;
  lastPosition: [number, number];
  zone?: string;
  poseScore: number;
  poseContext: string;
  status: EpisodeStatus;
  alertId?: string;
  reason: 'posture_collapse' | 'fast_drop' | 'slow_floor' | 'lost_sight_after_drop' | 'tracking_lost';
}

// ---------- AI Tasks & Router ----------

export type AiTaskName =
  | 'zoneSuggestion'
  | 'fallCheck'
  | 'visualRule'
  | 'note'
  | 'ruleCompile'
  | 'ask'
  | 'summary';

export type FallScene =
  | 'fallen'
  | 'sat_down_on_purpose'
  | 'lying_in_bed_or_sofa'
  | 'unclear'
  | 'no_person';

export interface FallCheckOutput {
  scene: FallScene;
  reason: string;
}

export interface VisualRuleOutput {
  answer: 'yes' | 'no' | 'unclear';
  reason: string;
}

export interface NoteOutput {
  activity: string;
  posture: Posture;
  concern: Concern;
  summary: string;
}

export type DayOfWeek = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export type RuleEventType =
  | 'person_present'
  | 'zone_entry'
  | 'zone_exit'
  | 'possible_fall'
  | 'help_gesture'
  | 'absence'
  | 'still_too_long'
  /** Stayed continuously inside an area for `duration_min`. */
  | 'zone_dwell'
  /** Left the camera's view through an area (e.g. went through the bathroom door). */
  | 'left_through'
  /** Came into view through an area (e.g. came back out of the bathroom). */
  | 'arrived_through'
  /** An activity was seen (`activity_kind`). */
  | 'activity'
  /** Took (`duration_min` null) or held (`duration_min` set) a posture/stance (`posture`). */
  | 'posture'
  /** Nobody has been in an area for `duration_min` ("counter unattended 10 min"). */
  | 'zone_empty'
  /** Open-vocabulary activity: on-device AI answers `visual_question` about each person
   *  about once a minute; `activity_kind` is its short snake_case label ("knitting"). */
  | 'visual_check';

/**
 * Counting: instead of alerting on every match, count matches inside each schedule
 * window (the whole day when all_day). `track` only counts (timeline notes + counters);
 * `more_than` / `at_least` alert once when the count crosses `n`; `fewer_than` alerts at
 * the end of a fully observed window whose count stayed below `n` ("not by 10:00").
 */
export type RuleCountOp = 'track' | 'more_than' | 'at_least' | 'fewer_than';

export interface RuleCount {
  op: RuleCountOp;
  n: number | null;
}

export interface RuleSchedule {
  all_day: boolean;
  start_hhmm: string | null;
  end_hhmm: string | null;
  days: DayOfWeek[];
}

export interface RuleClause {
  event_type: RuleEventType;
  zone_name: string | null;
  schedule: RuleSchedule;
  duration_min: number | null;
  visual_question: string | null;
  /** For event_type 'activity': e.g. 'eating_or_drinking', 'phone_call'. */
  activity_kind?: string | null;
  /** For event_type 'posture': a posture or stance, e.g. 'lying', 'reclining'. */
  posture?: string | null;
  /** Count matches instead of alerting on each one. */
  count?: RuleCount | null;
  /** Only for this enrolled person (face recognition); null = anyone. */
  person?: string | null;
}

export interface CompiledRule {
  clauses: RuleClause[];
  ambiguities: string[];
  unsupported: string[];
  human_summary: string;
}

export type RuleState = 'draft' | 'needs_clarification' | 'active' | 'paused' | 'error';

export interface RuleDoc {
  id: string;
  text: string;
  compiled: CompiledRule;
  state: RuleState;
  cooldownMin: number;
  urgent: boolean;
  builtIn?: boolean;
  locked?: boolean;
  createdBy: string;
  updatedAt: number;
  version: number;
}

export interface RuleMatch {
  event: DetectorEvent;
  matchedRuleIds: string[];
  urgent: boolean;
  visualQuestions: Array<{ ruleId: string; question: string }>;
  summary: string;
}

export interface SummaryOutput {
  headline: string;
  bullets: string[];
  concerns: string[];
}

export interface Policy {
  /** Second-opinion frames to cloud on uncertain fall / visual rule. */
  cloudFramesAllowed: boolean;
  /** Active privacy mode (no frame capture, pose-only). */
  privacy: boolean;
  /** Strict local AI (no cloud frames; text cloud fallback remains allowed & labeled). */
  strictLocal?: boolean;
  cloudCapReached: boolean;
  frameCapReached: boolean;
}

export interface FallVerdict {
  action: 'alert' | 'watch';
  decision?: Decision;
  steps: RouteStep[];
  reasonText?: string;
}

export interface Availability {
  text: AiReadiness;
  image: AiReadiness;
}

export interface AiLogEntry extends RouteStep {
  id: string;
  inputChars?: number;
  ok: boolean;
  rawJson?: string;
}

export interface UsageDoc {
  date: string;
  cloudCalls: number;
  cloudFrames: number;
  cloudImageBytes: number;
}

export interface ZoneSnapshot {
  zones: Zone[];
}
