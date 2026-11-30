/**
 * Mirror of contract/types.ts v1.0 plus server-only internal types so
 * `functions/` compiles independently without cross-workspace rootDir issues.
 */

export interface TimestampLike {
  seconds: number;
  nanoseconds: number;
  toMillis?: () => number;
}

// ---------- Enums (Contract v1.0) ----------
export type Role = 'owner' | 'caregiver' | 'hub';
export type ZoneType = 'normal' | 'bed' | 'sofa' | 'ignore' | 'exit';

export type AlertType = 'fall' | 'help' | 'absence' | 'still' | 'rule' | 'hub_offline';
export type Severity = 'urgent' | 'check_in' | 'info';
export type AlertStatus = 'open' | 'acknowledged' | 'resolved' | 'auto_resolved' | 'unanswered';
export type AckOutcome = 'real' | 'false_alarm' | 'other';

export type Decision =
  | 'confirmed_on_device'
  | 'confirmed_in_cloud'
  | 'unconfirmed'
  | 'check_in'
  | 'backstop_2min'
  | 'no_movement_60s'
  | 'lost_sight_after_drop'
  | 'pose_only';

export type InferenceRoute = 'on_device' | 'in_cloud' | 'pose_only' | 'blocked';

export type EscalationReason =
  | 'unclear'
  | 'disagrees_with_pose'
  | 'flips'
  | 'no_on_device'
  | 'on_device_busy'
  | 'too_long'
  | 'caregiver_device'
  | 'policy_blocked';

export type Posture = 'standing' | 'sitting' | 'lying' | 'bending' | 'walking' | 'unclear';
export type Concern = 'none' | 'low' | 'high';
export type HubState = 'monitoring' | 'limited' | 'offline' | 'privacy';
export type AiReadiness = 'ready' | 'downloading' | 'unavailable';

// ---------- Documents (Contract v1.0) ----------
export interface UserDoc {
  displayName: string;
  homes: string[];
  createdAt: TimestampLike;
}

export interface Zone {
  id: string;
  name: string;
  type: ZoneType;
  points: [number, number][];
}

export interface HomeSettings {
  cloudFramesAllowed: boolean;
  alertImagesEnabled: boolean;
  strictLocal: boolean;
}

export interface HomeDoc {
  name: string;
  timezone: string;
  ownerUid: string;
  demo: boolean;
  createdAt: TimestampLike;
  settings: HomeSettings;
  privacyUntil: TimestampLike | null;
  zones: Zone[];
  consentConfirmedAt?: TimestampLike;
}

export interface MemberDoc {
  role: Role;
  displayName?: string;
  fcmTokens: string[];
  joinedAt: TimestampLike;
}

export interface ContactDoc {
  name: string;
  role: 'main' | 'backup';
  channels: {
    email?: string;
    telegramChatId?: string;
    pushUid?: string;
  };
  verified: {
    email: boolean;
    telegram: boolean;
  };
}

export interface RouteStep {
  task: 'fall_check' | 'visual_rule' | 'note' | 'ask' | 'rule_compile' | 'summary';
  route: InferenceRoute;
  reason?: EscalationReason;
  result?: string;
  latencyMs?: number;
  imageBytes?: number;
  at: number;
}

export interface NotifyError {
  channel: string;
  error: string;
  at: number;
}

export interface AlertDoc {
  type: AlertType;
  severity: Severity;
  status: AlertStatus;
  title: string;
  contextLine: string;
  zone?: string;
  readonly cameraId?: string;
  readonly cameraName?: string;
  detectedAt: number;
  serverAt: TimestampLike;
  decision?: Decision;
  matchedRuleIds?: string[];
  episodeId?: string;
  route: { steps: RouteStep[] };
  hasImage: boolean;
  escalationLevel: 0 | 1 | 2;
  nextEscalationAt?: TimestampLike | null;
  notifiedAt?: number[];
  notifyErrors?: NotifyError[];
  ackBy?: string;
  ackByName?: string;
  ackAt?: TimestampLike;
  ackOutcome?: AckOutcome;
  ackNote?: string;
  alsoSeenBy?: { uid: string; name: string; at: number }[];
  resolvedAt?: number;
  resolvedReason?: string;
  sentLate?: boolean;
}

export interface HubStatusDoc {
  lastBeatAt: TimestampLike;
  hubId: string;
  state: HubState;
  camera: 'ok' | 'offline' | 'paused';
  ai: { text: AiReadiness; image: AiReadiness };
  fps: number;
  version: string;
}

export interface PairingCodeDoc {
  homeId: string;
  role: 'caregiver' | 'hub';
  createdBy: string;
  expiresAt: TimestampLike;
  usedBy?: string;
}

export interface PushData {
  kind: 'alert' | 'alert_update' | 'hub_status';
  homeId: string;
  alertId?: string;
  title?: string;
  body?: string;
  cameraId?: string;
  cameraName?: string;
  type?: AlertType;
  severity?: Severity;
  status?: AlertStatus;
  escalationLevel?: '0' | '1' | '2';
  hasImage?: 'true' | 'false';
  imageUrl?: string;
  transition?: string;
}

// ---------- Server-only Internal Documents ----------
export interface TelegramLinkDoc {
  homeId: string;
  contactId: string;
  createdBy: string;
  expiresAt: TimestampLike;
  usedAt?: TimestampLike;
  usedByChatId?: string;
}

export interface MailDoc {
  to: string;
  message: {
    subject: string;
    text: string;
    html: string;
  };
}

export interface RateLimitDoc {
  attempts: number[];
  updatedAt: TimestampLike;
}
