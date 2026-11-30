/**
 * Lookout shared contract types: Web Hub <-> Mobile apps <-> Firebase.
 * Version 1.1 (2026-11-29). See CONTRACT.md for rules. Additive changes only.
 *
 * Conventions:
 *  - detectedAt / *At numbers are epoch milliseconds (client clock).
 *  - serverAt / Timestamp fields are Firestore Timestamps (serverTimestamp()).
 *  - Display times in Home.timezone.
 */

// Firestore Timestamp placeholder so this file has no SDK dependency.
export type Timestamp = { seconds: number; nanoseconds: number };

// ---------- Enums ----------
export type Role = "owner" | "caregiver" | "hub";
export type ZoneType = "normal" | "bed" | "sofa" | "ignore" | "exit";

export type AlertType = "fall" | "help" | "absence" | "still" | "rule" | "hub_offline";
export type Severity = "urgent" | "check_in" | "info";
export type AlertStatus = "open" | "acknowledged" | "resolved" | "auto_resolved" | "unanswered";
export type AckOutcome = "real" | "false_alarm" | "other";

/** How a fall/visual alert was decided (shown to caregivers). */
export type Decision =
  | "confirmed_on_device"
  | "confirmed_in_cloud"
  | "unconfirmed"      // AI unsure or not allowed; alert based on movement
  | "check_in"         // cloud thinks not fallen, but movement was strong
  | "backstop_2min"    // still on the floor after 2 minutes
  | "no_movement_60s"
  | "lost_sight_after_drop"
  | "pose_only";       // help gesture, absence, still: no AI involved

export type InferenceRoute = "on_device" | "in_cloud" | "pose_only" | "blocked";

export type EscalationReason =
  | "unclear"
  | "disagrees_with_pose"
  | "flips"
  | "no_on_device"
  | "on_device_busy"
  | "too_long"
  | "caregiver_device"
  | "policy_blocked";

export type Posture = "standing" | "sitting" | "lying" | "bending" | "walking" | "unclear";
export type Concern = "none" | "low" | "high";
export type HubState = "monitoring" | "limited" | "offline" | "privacy";
export type AiReadiness = "ready" | "downloading" | "unavailable";

// ---------- Documents ----------
export interface UserDoc {                       // users/{uid}
  displayName: string;
  homes: string[];
  createdAt: Timestamp;
}

export interface Zone {
  id: string;
  name: string;                                  // e.g. "kitchen"
  cameraId?: string;
  overlapGroup?: string;
  type: ZoneType;
  points: [number, number][];                    // normalised 0..1, x,y
}

export interface HomeDoc {                       // homes/{homeId}
  name: string;                                  // nickname, e.g. "Mum's flat"
  timezone: string;                              // IANA
  ownerUid: string;
  demo: boolean;
  createdAt: Timestamp;
  settings: {
    cloudFramesAllowed: boolean;                 // second-opinion frames to cloud
    alertImagesEnabled: boolean;                 // alert jpg to Storage for phones
    strictLocal: boolean;
  };
  privacyUntil: Timestamp | null;
  zones: Zone[];
  consentConfirmedAt?: Timestamp;
}

export interface MemberDoc {                     // homes/{homeId}/members/{uid}
  role: Role;
  displayName?: string;
  fcmTokens: string[];
  joinedAt: Timestamp;
}

export interface ContactDoc {                    // homes/{homeId}/contacts/{contactId}
  name: string;
  role: "main" | "backup";
  channels: {
    email?: string;
    telegramChatId?: string;
    pushUid?: string;                            // a member uid to push to
  };
  verified: { email: boolean; telegram: boolean };
}

export interface RouteStep {
  task: "zone_suggestion" | "fall_check" | "visual_rule" | "note" | "ask" | "rule_compile" | "summary";
  route: InferenceRoute;
  reason?: EscalationReason;
  result?: string;                               // e.g. "unclear", "fallen"
  latencyMs?: number;
  imageBytes?: number;
  at: number;
}

export interface AlertDoc {                      // homes/{homeId}/alerts/{alertId}
  type: AlertType;
  severity: Severity;
  status: AlertStatus;
  title: string;                                 // "Possible fall in the kitchen"
  contextLine: string;                           // "On the floor beside the table, not moving"
  zone?: string;
  readonly cameraId?: string;
  readonly cameraName?: string;                   // Camera label when the alert was created
  detectedAt: number;
  serverAt: Timestamp;
  decision?: Decision;
  matchedRuleIds?: string[];
  episodeId?: string;
  route: { steps: RouteStep[] };
  hasImage: boolean;                             // jpg at homes/{homeId}/alerts/{alertId}.jpg
  escalationLevel: 0 | 1 | 2;                    // 0 main, 1 repeats, 2 backups included
  nextEscalationAt?: Timestamp | null;
  notifiedAt?: number[];
  notifyErrors?: { channel: string; error: string; at: number }[];
  ackBy?: string;
  ackByName?: string;
  ackAt?: Timestamp;
  ackOutcome?: AckOutcome;
  ackNote?: string;
  alsoSeenBy?: { uid: string; name: string; at: number }[];
  resolvedAt?: number;
  resolvedReason?: string;                       // "got up at 14:05"
  sentLate?: boolean;                            // Hub was offline when detected
}

export interface NoteDoc {
  trackId?: string; // Session-scoped person track; never a biometric identity.                       // homes/{homeId}/notes/{noteId}
  detectedAt: number;
  untilAt: number;                               // extended while activity continues
  serverAt: Timestamp;
  activity: string;                              // ≤ 6 words
  posture: Posture;
  zone?: string;
  concern: Concern;
  summary: string;                               // ≤ 20 words
  source: InferenceRoute;
  latencyMs?: number;
  simulated?: boolean;                           // demo homes
  details?: NoteDetails;                         // optional structured observation data
  personId?: string;                             // enrolled person recognized by face (opt-in)
  personName?: string;                           // their caregiver-given name, e.g. "Mom"
}

/**
 * Structured, bounded data behind a note (all optional; readers must ignore unknown keys).
 * Everything here is observed on the hub's device: no images, no identities.
 */
export interface NoteDetails {
  /** What caused the note to be written. */
  trigger?: "arrived" | "zone_entry" | "zone_exit" | "posture_change" | "activity" | "heartbeat" | "safety_event" | "absence" | "empty" | "rule_count";
  /** Finer body stance than `posture`, e.g. "reclining", "kneeling", "squatting". */
  stance?: string;
  /** Activity id, e.g. "eating_or_drinking", "phone_call", "reading". */
  activityKind?: string;
  /** "likely" = object in hand or strong cue; "possible" = pose cue only. */
  confidence?: "likely" | "possible";
  /** Short evidence, e.g. "cup in hand" (≤ 4 items, ≤ 80 chars each). */
  evidence?: string[];
  /** Objects seen in the person's hands (≤ 6 labels). */
  objects?: string[];
  /** Typical movement over the note's span. */
  motion?: "still" | "light" | "active";
  /** Most people in view at once during the note (0–10). */
  peopleInView?: number;
  /** Seconds spent in each posture/stance during the note, e.g. { sitting: 2400, standing: 180 }. */
  postureSec?: Record<string, number>;
  /** How many times the note was extended with new observations. */
  updates?: number;
}

export interface RollupDoc {                     // homes/{homeId}/rollups/{yyyymmddHH}
  hourStart: number;
  text: string;                                  // ≤ 200 chars
  source: InferenceRoute;
}

export type CommandDoc =                         // homes/{homeId}/commands/{commandId}
  | {
      kind: "ask";
      from: string;
      detectedAt: number;
      serverAt: Timestamp;
      payload: { question: string; rangeStart?: number; rangeEnd?: number };
      status: "pending" | "done" | "failed";
    }
  | {
      kind: "privacy";
      from: string;
      detectedAt: number;
      serverAt: Timestamp;
      payload: { minutes: 0 | 15 | 30 | 60 };
      status: "pending" | "done" | "failed";
    };

export interface AnswerDoc {                     // homes/{homeId}/answers/{commandId}
  answer: string;                                // ≤ 60 words
  noteTimes: string[];                           // "HH:MM" home time
  confidence: "found" | "partial" | "not_found";
  source: InferenceRoute;
  latencyMs: number;
  at: number;
}

export interface HubStatusDoc {                  // homes/{homeId}/hubStatus/current
  lastBeatAt: Timestamp;
  hubId: string;
  hubUid?: string;
  state: HubState;
  camera: "ok" | "offline" | "paused";
  ai: { text: AiReadiness; image: AiReadiness };
  fps: number;
  version: string;
}

export interface PairingCodeDoc {                // pairingCodes/{code}
  homeId: string;
  role: "caregiver" | "hub";
  createdBy: string;
  expiresAt: Timestamp;
  usedBy?: string;
}

export interface RuleClause {
  event_type:
    | "person_present"
    | "zone_entry"
    | "zone_exit"
    | "possible_fall"
    | "help_gesture"
    | "absence"
    | "still_too_long"
    | "zone_dwell"        // stayed in an area for duration_min
    | "left_through"      // left the view through an area (e.g. went through a door)
    | "arrived_through"   // came into view through an area
    | "activity"          // activity_kind seen (eating_or_drinking, phone_call, ...)
    | "posture"           // took / held a posture or stance (lying, reclining, ...)
    | "zone_empty"        // nobody in an area for duration_min
    | "visual_check";     // on-device AI checks visual_question ~1/min; activity_kind = label
  zone_name: string | null;
  schedule: {
    all_day: boolean;
    start_hhmm?: string;
    end_hhmm?: string;
    days?: ("mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun")[];
  };
  duration_min: number | null;
  visual_question: string | null;
  activity_kind?: string | null;
  posture?: string | null;
  /** Count matches per schedule window instead of alerting on each. */
  count?: { op: "track" | "more_than" | "at_least" | "fewer_than"; n: number | null } | null;
  /** Only for this enrolled person (face recognition name, e.g. "Mom"); null = anyone. */
  person?: string | null;
}

export interface RuleDoc {                       // homes/{homeId}/rules/{ruleId}
  text: string;
  humanSummary: string;
  clauses: RuleClause[];
  state: "draft" | "needs_clarification" | "active" | "paused" | "error";
  builtIn?: boolean;
  cooldownMin: number;
  urgent: boolean;
  createdBy: string;
  updatedAt: Timestamp;
  version: number;
}

// ---------- Push payload (FCM data; all values are strings) ----------
export interface PushData {
  kind: "alert" | "alert_update" | "hub_status";
  homeId: string;
  alertId?: string;
  cameraId?: string;
  cameraName?: string;
  title?: string;                                // included for Android data-only display
  body?: string;                                 // included for Android data-only display
  type?: AlertType;
  severity?: Severity;
  status?: AlertStatus;
  escalationLevel?: "0" | "1" | "2";
  hasImage?: "true" | "false";
}

// ---------- Ask output schema (shared by web + mobile) ----------
export interface AskOutput {
  answer: string;
  noteTimes: string[];
  confidence: "found" | "partial" | "not_found";
}

// ---------- Mobile Flutter <-> Native AI Bridge result ----------
export interface HybridBridgeResult extends AskOutput {
  source: "on_device" | "in_cloud";
  latencyMs: number;
  modelName?: string;
  escalationReason?: EscalationReason;
}
