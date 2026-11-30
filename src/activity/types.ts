/**
 * Activity layer types. Activities sit on top of posture: posture says how the body is
 * arranged (from pose alone); an activity says what the person is doing, which needs
 * hand cues and, ideally, the object in hand.
 */
import type { NormRect } from '@/vision/crop';

export type ActivityKind =
  | 'eating_or_drinking'
  | 'phone_call'
  | 'using_phone'
  | 'reading'
  | 'using_computer'
  | 'watching_tv'
  | 'resting_possibly_asleep';

export interface DetectedObject {
  /** COCO label from the on-device object detector, e.g. "cell phone", "cup". */
  label: string;
  score: number;
  /** Normalized image box. */
  box: NormRect;
}

export interface ObjectFrame {
  /** Monotonic capture time (ms), same clock as pose frames. */
  t: number;
  objects: DetectedObject[];
}

export interface ActivityState {
  kind: ActivityKind;
  /** 'likely' = object in hand or strong sustained cue; 'possible' = pose cue only. */
  confidence: 'likely' | 'possible';
  /** Monotonic time the activity started. */
  since: number;
  /** Short human-readable evidence, e.g. "cup in hand", "hand at mouth 4 times". */
  evidence: string[];
  /** Objects seen in the person's hands recently (detector labels). */
  objects?: string[];
}

export const ACTIVITY_TEXT: Record<ActivityKind, { activity: string; summary: string }> = {
  eating_or_drinking: { activity: 'eating or drinking', summary: 'Eating or drinking' },
  phone_call: { activity: 'on a phone call', summary: 'On what looks like a phone call' },
  using_phone: { activity: 'using a phone', summary: 'Using a phone' },
  reading: { activity: 'reading', summary: 'Reading' },
  using_computer: { activity: 'using a computer', summary: 'Using a computer' },
  watching_tv: { activity: 'watching TV', summary: 'Sitting facing the TV' },
  resting_possibly_asleep: { activity: 'resting, possibly asleep', summary: 'Resting with very little movement, possibly asleep' },
};

/** Short label for UI chips: "eating or drinking", "possibly on a phone call". */
export function activityLabel(a: Pick<ActivityState, 'kind' | 'confidence'>): string {
  const text = ACTIVITY_TEXT[a.kind].activity;
  return a.confidence === 'possible' && a.kind !== 'resting_possibly_asleep' ? `possibly ${text}` : text;
}

/** Stick-figure pill text: body stance, plus the activity when one is evident. */
export function trackLabel(stanceOrPosture: string | undefined, activity?: ActivityState): string | undefined {
  if (!stanceOrPosture) return activity ? activityLabel(activity) : undefined;
  return activity ? `${stanceOrPosture} · ${activityLabel(activity)}` : stanceOrPosture;
}
