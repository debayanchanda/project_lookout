/**
 * Per-person activity recognition from hand cues, held objects, posture and stillness.
 *
 * Principles:
 *  - An activity is only reported with evidence: an object in hand ("likely") or a
 *    repeated, sustained pose cue ("possible"). Otherwise nothing is reported and the
 *    timeline falls back to posture ("Sitting in the kitchen").
 *  - Activities never raise or suppress safety alerts; they only describe.
 *  - Hysteresis: a new activity must lead for ENTER_MS; a current one ends after its
 *    evidence has been missing for EXIT_MS, so brief occlusions do not flicker.
 */
import type { Posture } from '@contract/types';
import type { Landmark, Stance } from '@/types/app';
import { BOOK, FOOD_DRINK, PHONE, frameCues, type FrameCues } from './cues';
import type { ActivityKind, ActivityState, ObjectFrame } from './types';

export interface ActivityOptions {
  /** Stillness needed before "resting, possibly asleep" (default 10 min). */
  sleepAfterMs?: number;
  /** Median motion (bodyH/s) below which a person counts as still (default 0.12). */
  stillMotion?: number;
  /** Seated still facing a screen for this long before "watching TV" (default 60 s). */
  tvAfterMs?: number;
}

export interface ActivityInput {
  trackId: string;
  t: number;
  landmarks: Landmark[];
  posture: Posture;
  stance?: Stance;
  motionEnergy: number;
  /** Zone types at the person's hips, e.g. ['bed']. */
  zoneTypes: string[];
  /** Latest object detection, or null when the detector is unavailable. */
  objects: ObjectFrame | null;
}

export interface ActivityUpdate {
  current: ActivityState | null;
  /** Set when the reported activity started, ended or changed this frame. */
  changed?: { from: ActivityState | null; to: ActivityState | null };
}

interface Sample {
  t: number;
  cues: FrameCues;
  motion: number;
  /** Set on frames where a new object detection arrived. */
  objectsAt?: number;
}

interface TrackState {
  samples: Sample[];
  mouthRaises: number[];
  mouthFalseSince: number | null;
  lastMouth: boolean;
  restSince: number | null;
  tvSince: number | null;
  lastObjectsT: number | null;
  candidate: { kind: ActivityKind; since: number } | null;
  current: ActivityState | null;
  missingSince: number | null;
}

const WINDOW_MS = 90_000;
const ENTER_MS = 2_000;
const EXIT_MS = 6_000;
const PRIORITY: ActivityKind[] = [
  'phone_call', 'eating_or_drinking', 'using_phone', 'reading', 'using_computer',
  'watching_tv', 'resting_possibly_asleep',
];

function median(values: number[]): number {
  if (values.length === 0) return Infinity;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

export class ActivityRecognizer {
  private readonly tracks = new Map<string, TrackState>();
  private readonly sleepAfterMs: number;
  private readonly stillMotion: number;
  private readonly tvAfterMs: number;

  constructor(opts: ActivityOptions = {}) {
    this.sleepAfterMs = opts.sleepAfterMs ?? 10 * 60_000;
    this.stillMotion = opts.stillMotion ?? 0.12;
    this.tvAfterMs = opts.tvAfterMs ?? 60_000;
  }

  clearTrack(trackId: string): void {
    this.tracks.delete(trackId);
  }

  current(trackId: string): ActivityState | null {
    return this.tracks.get(trackId)?.current ?? null;
  }

  step(input: ActivityInput): ActivityUpdate {
    const { t } = input;
    const st = this.tracks.get(input.trackId) ?? {
      samples: [], mouthRaises: [], mouthFalseSince: null, lastMouth: false, restSince: null,
      tvSince: null, lastObjectsT: null, candidate: null, current: null, missingSince: null,
    };
    this.tracks.set(input.trackId, st);

    const freshObjects = input.objects && input.objects.t !== st.lastObjectsT ? input.objects : null;
    if (freshObjects) st.lastObjectsT = freshObjects.t;
    // Objects only count while the detection is recent (the detector runs ~1/s).
    const objectsNow = input.objects && t - input.objects.t <= 2500 ? input.objects.objects : [];
    const cues = frameCues(input.landmarks, objectsNow);
    st.samples.push({ t, cues, motion: input.motionEnergy, ...(freshObjects ? { objectsAt: freshObjects.t } : {}) });
    while (st.samples.length > 0 && t - st.samples[0]!.t > WINDOW_MS) st.samples.shift();

    // Mouth raises: hand arrives at the mouth after being away for at least 0.6 s.
    if (cues.handNearMouth && !st.lastMouth && st.mouthFalseSince !== null && t - st.mouthFalseSince >= 600) {
      st.mouthRaises.push(t);
    }
    if (!cues.handNearMouth && st.lastMouth) st.mouthFalseSince = t;
    if (!cues.handNearMouth && st.mouthFalseSince === null) st.mouthFalseSince = t;
    st.lastMouth = cues.handNearMouth;
    st.mouthRaises = st.mouthRaises.filter(r => t - r <= WINDOW_MS);

    const candidate = this.evaluate(st, input);

    // Hysteresis.
    let next = st.current;
    if (candidate) {
      if (st.current && st.current.kind === candidate.kind) {
        st.missingSince = null;
        if (candidate.confidence === 'likely' && st.current.confidence === 'possible') {
          next = { ...st.current, confidence: 'likely', evidence: candidate.evidence };
        }
        st.candidate = null;
      } else {
        if (!st.candidate || st.candidate.kind !== candidate.kind) st.candidate = { kind: candidate.kind, since: t };
        if (t - st.candidate.since >= ENTER_MS) {
          next = { kind: candidate.kind, confidence: candidate.confidence, since: st.candidate.since, evidence: candidate.evidence };
          st.candidate = null;
          st.missingSince = null;
        }
      }
    } else {
      st.candidate = null;
      if (st.current) {
        st.missingSince ??= t;
        const exitAfter = st.current.kind === 'resting_possibly_asleep' ? 3000 : EXIT_MS;
        if (t - st.missingSince >= exitAfter) next = null;
      }
    }

    if (next) {
      // Objects seen in hand over the last 10 s, for notes ("cup", "cell phone").
      const held = [...new Set(st.samples.filter(s => t - s.t <= 10_000 && s.objectsAt !== undefined)
        .flatMap(s => s.cues.held))];
      next = held.length ? { ...next, objects: held } : (next.objects ? { ...next, objects: undefined } : next);
    }
    const prev = st.current;
    st.current = next;
    const changed = (prev?.kind ?? null) !== (next?.kind ?? null) ||
      (prev && next && prev.confidence !== next.confidence)
      ? { from: prev, to: next } : undefined;
    return { current: next, ...(changed ? { changed } : {}) };
  }

  private evaluate(st: TrackState, input: ActivityInput): Omit<ActivityState, 'since'> | null {
    const { t } = input;
    const recent = (ms: number) => st.samples.filter(s => t - s.t <= ms);
    const objectFrames = (ms: number) => recent(ms).filter(s => s.objectsAt !== undefined);
    const heldShare = (labels: (l: string) => boolean, ms = 5000) => {
      const frames = objectFrames(ms);
      if (frames.length < 2) return 0;
      return frames.filter(s => s.cues.held.some(labels)).length / frames.length;
    };
    const share = (pred: (c: FrameCues) => boolean, ms: number) => {
      const r = recent(ms);
      return r.length ? r.filter(s => pred(s.cues)).length / r.length : 0;
    };
    const found: Array<Omit<ActivityState, 'since'>> = [];
    // Hand cues mean nothing for someone on the floor (e.g. after a fall, hands near the
    // face): describe activities unless the person is lying outside a bed/sofa. An
    // 'unclear' posture (e.g. a desk webcam that sees only head, shoulders and hands)
    // still counts: hands and objects are what these activities are judged by.
    const onBedOrSofa = input.zoneTypes.some(z => z === 'bed' || z === 'sofa');
    const describable = !(input.posture === 'lying' && !onBedOrSofa && input.stance !== 'reclining');

    // Phone call: a hand held at the ear for most of the last 4 s.
    const earShare = share(c => c.handAtEar, 4000);
    if (describable && earShare >= 0.7 && recent(4000).length >= 10) {
      const phone = objectFrames(5000).some(s => s.cues.held.includes(PHONE));
      found.push({ kind: 'phone_call', confidence: phone ? 'likely' : 'possible',
        evidence: [phone ? 'phone at the ear' : 'hand held at the ear'] });
    }

    // Eating or drinking: food/drink in hand and at the mouth, or repeated hand-to-mouth.
    const foodHeld = objectFrames(10_000).filter(s => s.cues.held.some(l => FOOD_DRINK.has(l)));
    const mouthRecently = recent(10_000).some(s => s.cues.handNearMouth);
    const raises = st.mouthRaises.length;
    if (describable && foodHeld.length > 0 && (mouthRecently || raises >= 1)) {
      const items = [...new Set(foodHeld.flatMap(s => s.cues.held.filter(l => FOOD_DRINK.has(l))))];
      found.push({ kind: 'eating_or_drinking', confidence: 'likely', evidence: [`${items.join(', ')} in hand`] });
    } else if (describable && raises >= 3) {
      found.push({ kind: 'eating_or_drinking', confidence: 'possible',
        evidence: [`hand to mouth ${raises} times in 90 s`] });
    } else if (describable && heldShare(l => FOOD_DRINK.has(l)) >= 0.5) {
      // Holding a bowl/cup/food without (yet) raising it: probably about to eat or drink.
      const items = [...new Set(objectFrames(5000).flatMap(s => s.cues.held.filter(l => FOOD_DRINK.has(l))))];
      found.push({ kind: 'eating_or_drinking', confidence: 'possible', evidence: [`holding ${items.join(', ')}`] });
    }

    if (describable && heldShare(l => l === PHONE) >= 0.5 && earShare < 0.3) {
      found.push({ kind: 'using_phone', confidence: 'likely', evidence: ['phone in hand'] });
    }
    if (describable && heldShare(l => l === BOOK) >= 0.5) {
      found.push({ kind: 'reading', confidence: 'likely', evidence: ['book in hand'] });
    }
    const pcFrames = objectFrames(5000);
    if (pcFrames.length >= 2 && pcFrames.filter(s => s.cues.computerAtHands.length > 0).length / pcFrames.length >= 0.5 &&
        input.posture === 'sitting') {
      found.push({ kind: 'using_computer', confidence: 'likely', evidence: ['hands on a laptop or keyboard'] });
    }

    // Stillness over the last 30 s (median ignores brief jitter spikes).
    const still = median(recent(30_000).map(s => s.motion)) < this.stillMotion;

    // Watching TV: seated still with a TV in view, nothing in hand, for a while.
    const tvInView = input.objects !== null && t - input.objects.t <= 2500 && input.objects.objects.some(o => o.label === 'tv');
    const handsBusy = found.length > 0;
    if (tvInView && input.posture === 'sitting' && still && !handsBusy) {
      st.tvSince ??= t;
      if (t - st.tvSince >= this.tvAfterMs) {
        found.push({ kind: 'watching_tv', confidence: 'possible', evidence: ['seated and still with a TV in view'] });
      }
    } else {
      st.tvSince = null;
    }

    // Resting, possibly asleep: lying (or reclined) still for a long time, on a bed/sofa
    // or reclined in a seat. Never inferred for someone lying on the floor.
    const onFurniture = input.zoneTypes.some(z => z === 'bed' || z === 'sofa');
    const restPosture = (input.posture === 'lying' && onFurniture) || input.stance === 'reclining';
    if (restPosture && still) {
      st.restSince ??= t;
      if (t - st.restSince >= this.sleepAfterMs) {
        found.push({ kind: 'resting_possibly_asleep', confidence: 'possible',
          evidence: [`${Math.round((t - st.restSince) / 60_000)} min with very little movement`] });
      }
    } else if (!restPosture) {
      st.restSince = null;
    } else if (!still) {
      st.restSince = null;
    }

    for (const kind of PRIORITY) {
      const hit = found.find(f => f.kind === kind);
      if (hit) return hit;
    }
    return null;
  }
}
