/**
 * Shared types for the offline evaluation harness.
 *
 * A scenario pairs a recorded (or synthetic) pose stream with ground-truth labels:
 * who is in the scene, what posture each person holds over time, and which
 * detector events must (or must not) fire. The harness replays the stream through
 * the real Hub pipeline and scores the output against these labels.
 */
import type { Posture, Zone } from '@contract/types';
import type { DetectorEventType, PoseFrame } from '@/types/app';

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

export interface EvalScenario {
  name: string;
  description: string;
  frames: PoseFrame[];
  zones: Zone[];
  labels: ScenarioLabels;
}
