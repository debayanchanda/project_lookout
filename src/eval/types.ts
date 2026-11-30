/**
 * Shared types for the offline evaluation harness.
 *
 * A scenario pairs a recorded (or synthetic) pose stream with ground-truth labels:
 * who is in the scene, what posture each person holds over time, and which
 * detector events must (or must not) fire. The harness replays the stream through
 * the real Hub pipeline and scores the output against these labels.
 */
import type { Posture, Zone } from '@contract/types';
import type { DetectorEventType, PoseFrame, Stance } from '@/types/app';
import type { ActivityOptions } from '@/activity/recognizer';
import type { ActivityKind, ObjectFrame } from '@/activity/types';

export interface LabeledPerson {
  /** Stable label used in reports, e.g. "A". */
  id: string;
  /** Normalized hip x where the person first appears; used to map tracks to people. */
  startX: number;
}

export interface PostureSegment {
  person: string;
  /** Inclusive start, monotonic ms. */
  fromMs: number;
  /** Exclusive end, monotonic ms. Transitions between segments are left unlabeled. */
  toMs: number;
  posture: Posture;
  /** Other predictions that count as correct when the view cannot settle it (e.g. 'unclear'). */
  accept?: Posture[];
  /** When set, the fine stance must match too (e.g. 'reclining' within 'sitting'). */
  stance?: Stance;
}

export interface ExpectedEvent {
  person: string;
  type: DetectorEventType;
  /** Ground-truth onset (ms). Latency is measured from here. */
  onsetMs: number;
  /** Latest acceptable detection time (ms). */
  deadlineMs: number;
}

export interface ScenarioLabels {
  people: LabeledPerson[];
  postures: PostureSegment[];
  expectedEvents: ExpectedEvent[];
  /** Safety event types that must not fire for anyone unless listed in expectedEvents. */
  forbiddenEvents?: DetectorEventType[];
}

export interface ActivitySegment {
  person: string;
  fromMs: number;
  toMs: number;
  /** Expected activity; null = nothing should be reported (false-positive check). */
  kind: ActivityKind | null;
}

export interface EvalScenario {
  name: string;
  description: string;
  frames: PoseFrame[];
  zones: Zone[];
  labels: ScenarioLabels;
  /** Object detections over time (~1/s); absent = detector unavailable. */
  objects?: ObjectFrame[];
  activities?: ActivitySegment[];
  activityOptions?: ActivityOptions;
}
