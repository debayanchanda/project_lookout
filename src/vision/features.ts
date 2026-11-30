/**
 * Per-person kinematic & posture feature extraction from MediaPipe 33-point landmarks.
 * All velocities and displacements are normalized by bodyH for scale invariance (§5.3).
 */
import type { Posture } from '@contract/types';
import type { FeatureSample, Landmark, Stance, Track } from '@/types/app';

export const POSE_LM = {
  NOSE: 0,
  LEFT_EYE: 2,
  RIGHT_EYE: 5,
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
} as const;

const MIN_BODY_H = 0.08;
const ANKLE_VIS_MIN = 0.35;
const PAIR_VIS_MIN = 0.3;
/** Visibility needed before a landmark may decide posture (MediaPipe reports
 *  off-screen or occluded joints with visibility up to ~0.6). */
const POSTURE_VIS_MIN = 0.5;
/** Landmarks this far outside the image are guesses, not observations. */
const FRAME_MARGIN = 0.02;
const HIP_VEL_WINDOW_MS = 200;
/** Motion is measured over this window: frame-to-frame differences are dominated by
 *  landmark jitter (a still person scored 0.15-0.6 that way on real footage). */
const MOTION_WINDOW_MS = 400;
const MOTION_HISTORY_MS = 1200;
/** Hip travel (bodyH per second) over the motion window that counts as walking. */
const WALK_HIP_SPEED = 0.35;
/** Raw posture votes used to stabilise the reported posture (~0.5 s at 15 FPS). */
const POSTURE_VOTE_FRAMES = 7;
/** Relative change in apparent body size per second that counts as walking toward/away. */
const WALK_SCALE_RATE = 0.1;
/** How long a standing observation with legs in view is trusted once the legs disappear. */
const STANDING_MEMORY_MS = 10_000;

/** Coarse contract posture for a stance (stored notes accept only these values). */
export function stanceToPosture(stance: Stance): Posture {
  switch (stance) {
    case 'reclining':
      return 'sitting';
    case 'kneeling':
    case 'squatting':
      return 'bending';
    default:
      return stance;
  }
}

interface CachedPose {
  t: number;
  landmarks: Landmark[];
  hip: [number, number] | null;
  /** Hip-to-ankle length when both are seen; changes when walking toward/away. */
  legLen: number | null;
}

const landmarkHistoryByTrack = new Map<string, CachedPose[]>();
const rawStanceHistoryByTrack = new Map<string, Array<{ t: number; stance: Stance }>>();
/** Last stance decided with the legs in view, used when the legs later disappear. */
const legContextByTrack = new Map<string, { stance: Stance; hipY: number; bodyH: number; t: number }>();

export function clearFeatureCache(trackId?: string): void {
  if (trackId) {
    landmarkHistoryByTrack.delete(trackId);
    rawStanceHistoryByTrack.delete(trackId);
    legContextByTrack.delete(trackId);
  } else {
    landmarkHistoryByTrack.clear();
    rawStanceHistoryByTrack.clear();
    legContextByTrack.clear();
  }
}

function inFrame(lm: Landmark): boolean {
  return lm.x >= -FRAME_MARGIN && lm.x <= 1 + FRAME_MARGIN &&
    lm.y >= -FRAME_MARGIN && lm.y <= 1 + FRAME_MARGIN;
}

/** A landmark MediaPipe is confident about and that lies inside the image. */
function seen(lm: Landmark | undefined, minVis: number): lm is Landmark {
  return lm !== undefined && lm.visibility >= minVis && inFrame(lm);
}

function midpoint(
  landmarks: Landmark[],
  aIdx: number,
  bIdx: number,
  minVis = PAIR_VIS_MIN,
): [number, number] | null {
  const a = landmarks[aIdx];
  const b = landmarks[bIdx];
  const aOk = seen(a, minVis);
  const bOk = seen(b, minVis);

  if (aOk && bOk) return [(a.x + b.x) / 2, (a.y + b.y) / 2];
  if (aOk) return [a.x, a.y];
  if (bOk) return [b.x, b.y];
  return null;
}

/** Body scale from the upper body alone (shoulder width, head-to-shoulder). */
function upperBodyScale(landmarks: Landmark[], shoulderMid: [number, number]): number {
  const ls = landmarks[POSE_LM.LEFT_SHOULDER];
  const rs = landmarks[POSE_LM.RIGHT_SHOULDER];
  const nose = landmarks[POSE_LM.NOSE];
  let est = 0;
  if (seen(ls, PAIR_VIS_MIN) && seen(rs, PAIR_VIS_MIN)) {
    est = Math.max(est, Math.hypot(ls.x - rs.x, ls.y - rs.y) * 3);
  }
  if (seen(nose, PAIR_VIS_MIN)) {
    est = Math.max(est, Math.hypot(nose.x - shoulderMid[0], nose.y - shoulderMid[1]) * 5);
  }
  return est;
}

function computeBodyHeight(
  landmarks: Landmark[],
  shoulderMid: [number, number] | null,
  hipMid: [number, number],
  hipsSeen: boolean,
  aspectRatio = 1,
): number {
  if (!shoulderMid) {
    return MIN_BODY_H;
  }
  if (!hipsSeen) {
    // Hips out of view (e.g. a desk webcam): never collapse the scale to the minimum,
    // or ordinary landmark jitter turns into huge "motion".
    return Math.max(upperBodyScale(landmarks, shoulderMid), MIN_BODY_H);
  }

  const la = landmarks[POSE_LM.LEFT_ANKLE];
  const ra = landmarks[POSE_LM.RIGHT_ANKLE];
  const laVis = seen(la, ANKLE_VIS_MIN);
  const raVis = seen(ra, ANKLE_VIS_MIN);

  let rawH: number;
  if (laVis && raVis) {
    const ankleX = (la.x + ra.x) / 2;
    const ankleY = (la.y + ra.y) / 2;
    rawH = Math.hypot((ankleX - shoulderMid[0]) * aspectRatio, ankleY - shoulderMid[1]);
  } else if (laVis) {
    rawH = Math.hypot((la.x - shoulderMid[0]) * aspectRatio, la.y - shoulderMid[1]);
  } else if (raVis) {
    rawH = Math.hypot((ra.x - shoulderMid[0]) * aspectRatio, ra.y - shoulderMid[1]);
  } else {
    const shoulderToHip = Math.hypot(
      (hipMid[0] - shoulderMid[0]) * aspectRatio,
      hipMid[1] - shoulderMid[1],
    );
    rawH = shoulderToHip * 2.2;
  }

  return Math.max(rawH, MIN_BODY_H);
}

function computeTorsoAngle(
  shoulderMid: [number, number] | null,
  hipMid: [number, number],
  fallbackAngle: number,
  aspectRatio: number,
): number {
  if (!shoulderMid) return fallbackAngle;
  const dx = (hipMid[0] - shoulderMid[0]) * aspectRatio;
  const dy = hipMid[1] - shoulderMid[1];
  if (Math.hypot(dx, dy) < 1e-5) return fallbackAngle;
  const rad = Math.atan2(Math.abs(dx), dy);
  return (rad * 180) / Math.PI;
}

function computeSmoothedHipVy(
  t: number,
  hipY: number,
  bodyH: number,
  history: FeatureSample[],
): number {
  if (history.length === 0) return 0;

  // Pick reference sample closest to ~200 ms ago to smooth velocity
  const targetT = t - HIP_VEL_WINDOW_MS;
  let ref = history[history.length - 1];
  let bestDiff = Math.abs(ref.t - targetT);

  for (let i = history.length - 2; i >= 0; i--) {
    const sample = history[i];
    if (t - sample.t > 450) break;
    const diff = Math.abs(sample.t - targetT);
    if (diff < bestDiff) {
      bestDiff = diff;
      ref = sample;
    }
  }

  const dtSec = (t - ref.t) / 1000;
  if (dtSec <= 0) return 0;

  const scaleH = Math.max(MIN_BODY_H, (ref.bodyH + bodyH) / 2);
  return (hipY - ref.hipY) / (dtSec * scaleH);
}

/**
 * Landmark motion and hip travel speed (both bodyH per second), measured against the
 * cached pose closest to MOTION_WINDOW_MS ago, using only landmarks seen in both.
 */
function computeMotion(
  track: Track,
  t: number,
  hip: [number, number] | null,
  hipX: number,
  hipY: number,
  torsoAngle: number,
  bodyH: number,
  history: FeatureSample[],
  legLen: number | null = null,
  aspectRatio = 1,
): { motionEnergy: number; hipSpeed: number; scaleRate: number; feetPlanted: boolean } {
  const cache = landmarkHistoryByTrack.get(track.id) ?? [];
  const prevCachedT = cache.length > 0 ? cache[cache.length - 1]!.t : undefined;
  const kept = cache.filter(c => t - c.t <= MOTION_HISTORY_MS && c.t < t);
  landmarkHistoryByTrack.set(track.id, [...kept, { t, landmarks: track.landmarks, hip, legLen }]);

  if (history.length === 0) return { motionEnergy: 0, hipSpeed: 0, scaleRate: 0, feetPlanted: false };
  const prevSample = history[history.length - 1]!;
  if (t - prevSample.t <= 0) return { motionEnergy: 0, hipSpeed: 0, scaleRate: 0, feetPlanted: false };

  if (kept.length > 0 && prevCachedT === prevSample.t) {
    const target = t - MOTION_WINDOW_MS;
    let ref = kept[0]!;
    for (const c of kept) {
      if (Math.abs(c.t - target) < Math.abs(ref.t - target)) ref = c;
    }
    const dtSec = (t - ref.t) / 1000;
    let totalDisp = 0;
    let count = 0;
    const n = Math.min(track.landmarks.length, ref.landmarks.length);
    for (let i = 0; i < n; i++) {
      const cur = track.landmarks[i];
      const prv = ref.landmarks[i];
      if (!seen(cur, POSTURE_VIS_MIN) || !seen(prv, POSTURE_VIS_MIN)) continue;
      totalDisp += Math.hypot((cur.x - prv.x) * aspectRatio, cur.y - prv.y);
      count++;
    }
    const motionEnergy = count > 0 && dtSec > 0 ? totalDisp / count / (dtSec * bodyH) : 0;
    // Sideways hip travel: rising from a bend or sitting down moves the hips vertically,
    // which is not walking. (Walking toward/away is caught by the leg-scale cue.)
    const hipSpeed = hip && ref.hip && dtSec > 0
      ? Math.abs(hip[0] - ref.hip[0]) * aspectRatio / (dtSec * bodyH)
      : 0;
    // Leg length (not shoulder-to-ankle, which shrinks when bending) tracks distance.
    // Walking toward/away changes it steadily for over a second; bending the knees
    // changes it briefly. Require the same direction across both halves of ~1 s.
    const near = (target: number) => kept.reduce((best, c) =>
      Math.abs(c.t - target) < Math.abs(best.t - target) ? c : best, kept[0]!);
    const far = near(t - 2 * MOTION_WINDOW_MS);
    const mid = near(t - MOTION_WINDOW_MS);
    let scaleRate = 0;
    if (legLen && far.legLen && mid.legLen && t - far.t >= 1.5 * MOTION_WINDOW_MS && mid.t > far.t) {
      const first = Math.log(mid.legLen / far.legLen) / ((mid.t - far.t) / 1000);
      const second = Math.log(legLen / mid.legLen) / ((t - mid.t) / 1000);
      if (Math.sign(first) === Math.sign(second)) scaleRate = Math.min(Math.abs(first), Math.abs(second));
    }
    // Feet that stayed put while the hips moved: bending, shifting weight, rising from a
    // bend. Walking moves the feet too.
    const ankleNow = midpoint(track.landmarks, POSE_LM.LEFT_ANKLE, POSE_LM.RIGHT_ANKLE, POSTURE_VIS_MIN);
    const ankleRef = midpoint(ref.landmarks, POSE_LM.LEFT_ANKLE, POSE_LM.RIGHT_ANKLE, POSTURE_VIS_MIN);
    const feetPlanted = Boolean(ankleNow && ankleRef && dtSec > 0 &&
      Math.abs(ankleNow[0] - ankleRef[0]) * aspectRatio / (dtSec * bodyH) < 0.12);
    return { motionEnergy, hipSpeed, scaleRate, feetPlanted };
  }

  // Fallback when synthetic FeatureSample history is provided without prior landmark cache
  const dtSec = (t - prevSample.t) / 1000;
  const hipDisp = Math.hypot((hipX - prevSample.hipX) * aspectRatio, hipY - prevSample.hipY);
  const angleDisp = Math.abs(torsoAngle - prevSample.torsoAngle) / 180;
  return {
    feetPlanted: false,
    motionEnergy: hipDisp / (dtSec * bodyH) + angleDisp / dtSec,
    hipSpeed: Math.abs(hipX - prevSample.hipX) * aspectRatio / (dtSec * bodyH),
    scaleRate: 0,
  };
}

function isHipInBottom40StandingRange(
  hipY: number,
  history: FeatureSample[],
): boolean {
  const standing = history.filter(
    (s) =>
      s.posture === 'standing' ||
      s.posture === 'walking' ||
      (s.torsoAngle <= 30 && !s.low),
  );

  if (standing.length === 0) {
    // Fallback without standing baseline: bottom 40% of normalized frame
    return hipY >= 0.6;
  }

  // Compute standing body vertical envelope from recent standing samples
  const recent = standing.slice(-60);
  let sumHipY = 0;
  let sumBodyH = 0;
  for (const s of recent) {
    sumHipY += s.hipY;
    sumBodyH += s.bodyH;
  }
  const meanHipY = sumHipY / recent.length;
  const meanBodyH = sumBodyH / recent.length;

  // Approximate standing body top (shoulder/head) to floor (ankle)
  const topY = meanHipY - 0.5 * meanBodyH;
  const floorY = meanHipY + 0.5 * meanBodyH;
  const bottom40Threshold = topY + 0.6 * (floorY - topY);

  return hipY >= bottom40Threshold;
}

/** Hip/knee/ankle geometry from joints actually in view (image coordinates). */
export interface LegGeometry {
  knee: [number, number] | null;
  ankle: [number, number] | null;
  thighLen: number;
  /** Knees roughly level with the hips (front view) or out to the side (side view). */
  thighFlat: boolean;
  /** Thigh pointing mostly downward, as when standing or kneeling. */
  thighDown: boolean;
  /** Lower legs hanging roughly vertically below the knees. */
  shinDown: boolean;
  /** Vertical drop from knee to ankle. */
  shinDy: number;
  shinLen: number;
}

export function legGeometry(landmarks: Landmark[], hip: [number, number], bodyH: number): LegGeometry {
  const knee = midpoint(landmarks, POSE_LM.LEFT_KNEE, POSE_LM.RIGHT_KNEE, POSTURE_VIS_MIN);
  const ankle = midpoint(landmarks, POSE_LM.LEFT_ANKLE, POSE_LM.RIGHT_ANKLE, POSTURE_VIS_MIN);
  const thighDy = knee ? knee[1] - hip[1] : 0;
  const thighDx = knee ? Math.abs(knee[0] - hip[0]) : 0;
  const thighLen = Math.hypot(thighDx, thighDy);
  const shinDy = knee && ankle ? ankle[1] - knee[1] : 0;
  const shinDx = knee && ankle ? Math.abs(ankle[0] - knee[0]) : 0;
  const shinLen = Math.hypot(shinDx, shinDy);
  const shinDown = Boolean(knee && ankle) && shinDy > 0 && shinDx < 0.6 * shinDy;
  return {
    knee,
    ankle,
    thighLen,
    // Thighs level: knees barely below the hips. Measured against the lower leg when it
    // hangs down (standing thighs drop about one shin length; seated ones far less),
    // which holds while leaning back, unlike a fraction of shoulder-to-ankle height.
    thighFlat: Boolean(knee) && (thighDy < 0.16 * bodyH || thighDy < 0.6 * thighDx ||
      (shinDown && shinLen > 0.02 && thighDy < 0.45 * shinLen)),
    thighDown: Boolean(knee) && thighDy > 0.6 * thighLen && thighDy >= 0.16 * bodyH,
    shinDown,
    shinDy,
    shinLen,
  };
}

/**
 * Seated with lower legs hanging down and the torso tilted back: a reclined seat, not
 * a body on the floor. Used to keep sofa/recliner rest out of the fall ("low") path.
 */
export function isReclinedOnSeat(
  legs: LegGeometry,
  hipY: number,
  torsoAngle: number,
  bodyH: number,
): boolean {
  return torsoAngle >= 28 && torsoAngle <= 80 && legs.thighFlat && legs.shinDown &&
    legs.ankle !== null && legs.ankle[1] - hipY >= 0.2 * bodyH;
}

interface StanceResult {
  stance: Stance;
  /** Decided without the legs in view (the desk/table framing rule). */
  legsHidden: boolean;
}

function classifyStance(params: {
  landmarks: Landmark[];
  bodyH: number;
  hipY: number;
  hipX: number;
  shoulderMid: [number, number] | null;
  torsoAngle: number;
  aspect: number;
  low: boolean;
  lowTorsoDeg: number;
  visibility: number;
  hipSpeed: number;
  scaleRate: number;
  feetPlanted: boolean;
  hipsSeen: boolean;
  shouldersSeen: boolean;
  legsSeen: boolean;
  legs: LegGeometry;
}): StanceResult {
  const {
    landmarks, bodyH, hipY, hipX, shoulderMid, torsoAngle, aspect, low, lowTorsoDeg,
    visibility, hipSpeed, scaleRate, feetPlanted, hipsSeen, shouldersSeen, legsSeen, legs,
  } = params;
  const shown = (stance: Stance): StanceResult => ({ stance, legsHidden: false });

  // Torso posture needs both ends of the torso actually in view; joints MediaPipe
  // places off-screen or behind a desk are guesses and must not decide anything.
  if (!hipsSeen || !shouldersSeen || visibility < 0.25) {
    return shown('unclear');
  }

  // Seated with the torso tilted: leaning forward (eating, reading) or reclining back.
  if (torsoAngle >= 28 && legs.thighFlat && legs.knee && !(low && !isReclinedOnSeat(legs, hipY, torsoAngle, bodyH))) {
    const torsoDx = shoulderMid ? shoulderMid[0] - hipX : 0;
    const kneeDx = legs.knee[0] - hipX;
    const leaningForward = Math.abs(kneeDx) > 0.05 * bodyH && Math.sign(torsoDx) === Math.sign(kneeDx);
    if (leaningForward) return shown('sitting');
    return shown(torsoAngle >= 40 ? 'reclining' : 'sitting');
  }

  if (torsoAngle > lowTorsoDeg || (low && legsSeen && aspect > 1.2)) {
    return shown('lying');
  }

  if (legs.knee && legs.ankle && torsoAngle < 55) {
    // Squatting: hips at or below knee height, lower legs steep, feet close beneath.
    // (Sitting on the floor with legs stretched out has flat lower legs instead.)
    // On a chair the feet sit about one lower-leg length below the hips; in a squat
    // the hips drop to (or below) the knees and close to the heels.
    if (legs.shinDown && hipY >= legs.knee[1] &&
        legs.ankle[1] - hipY < 0.8 * Math.max(legs.shinLen, 0.15 * bodyH)) {
      return shown('squatting');
    }
    // Kneeling: thighs pointing down but the lower legs flat on the floor.
    if (legs.thighDown && legs.shinDy < 0.35 * legs.thighLen) {
      return shown('kneeling');
    }
  }

  if (torsoAngle >= 28) {
    return shown('bending');
  }

  if (legs.knee) {
    if (legs.thighFlat) return shown('sitting');
  } else if (hipY >= 0.65 && hipSpeed < WALK_HIP_SPEED &&
      seen(landmarks[POSE_LM.NOSE], POSTURE_VIS_MIN)) {
    // Upright, head in view, hips low in the image and knees not visible: the framing
    // of someone seated at a desk or table (legs hidden or below the image).
    return { stance: 'sitting', legsHidden: true };
  }

  if ((hipSpeed > WALK_HIP_SPEED && !feetPlanted) || (legsSeen && scaleRate > WALK_SCALE_RATE)) {
    return shown('walking');
  }

  return shown('standing');
}

/** Consecutive identical raw stances that win outright (a real change, e.g. a fall). */
const POSTURE_CONFIRM_FRAMES = 3;
/** Majority-vote window. Time-based so smoothing never lags more than this, even when
 *  pose runs at a few frames per second on a busy CPU. */
const POSTURE_VOTE_MS = 500;

/**
 * Smooths single-frame flicker without lagging real changes: three identical raw
 * stances in a row win at once; otherwise a majority vote over the frames of the last
 * 0.5 s (ties keep the newest), so a slow frame rate cannot stretch the lag. Lag matters:
 * the sandbox pauses on a possible fall, freezing whatever label was current.
 */
function stableStance(trackId: string, t: number, raw: Stance): Stance {
  const votes = (rawStanceHistoryByTrack.get(trackId) ?? []).filter(v => t - v.t <= POSTURE_VOTE_MS && v.t < t);
  votes.push({ t, stance: raw });
  while (votes.length > POSTURE_VOTE_FRAMES) votes.shift();
  rawStanceHistoryByTrack.set(trackId, votes);
  const recent = votes.slice(-POSTURE_CONFIRM_FRAMES);
  if (recent.length === POSTURE_CONFIRM_FRAMES && recent.every(v => v.stance === raw)) return raw;
  const counts = new Map<Stance, number>();
  for (const v of votes) counts.set(v.stance, (counts.get(v.stance) ?? 0) + 1);
  let best = raw;
  let bestN = counts.get(raw) ?? 0;
  for (const [stance, n] of counts) {
    if (n > bestN) {
      best = stance;
      bestN = n;
    }
  }
  return best;
}

export function computeFeatures(
  track: Track,
  history: FeatureSample[],
  cfg?: { lowTorsoDeg?: number; aspectRatio?: number },
): FeatureSample {
  const t = track.lastSeenAt;
  const landmarks = track.landmarks;
  const lowTorsoDeg = cfg?.lowTorsoDeg ?? 55;
  const aspectRatio =
    cfg?.aspectRatio && Number.isFinite(cfg.aspectRatio) && cfg.aspectRatio > 0
      ? cfg.aspectRatio
      : 1;

  const shoulderMid = midpoint(
    landmarks,
    POSE_LM.LEFT_SHOULDER,
    POSE_LM.RIGHT_SHOULDER,
    PAIR_VIS_MIN,
  );
  const seenHips = midpoint(landmarks, POSE_LM.LEFT_HIP, POSE_LM.RIGHT_HIP, PAIR_VIS_MIN);
  const hipMid = seenHips ?? track.hipCenter;
  const hipsSeen = Boolean(midpoint(landmarks, POSE_LM.LEFT_HIP, POSE_LM.RIGHT_HIP, POSTURE_VIS_MIN));
  const shouldersSeen = Boolean(
    midpoint(landmarks, POSE_LM.LEFT_SHOULDER, POSE_LM.RIGHT_SHOULDER, POSTURE_VIS_MIN),
  );
  const legsSeen = Boolean(
    midpoint(landmarks, POSE_LM.LEFT_KNEE, POSE_LM.RIGHT_KNEE, POSTURE_VIS_MIN) ??
    midpoint(landmarks, POSE_LM.LEFT_ANKLE, POSE_LM.RIGHT_ANKLE, POSTURE_VIS_MIN),
  );

  const hipX = hipMid[0];
  const hipY = hipMid[1];
  const bodyH = computeBodyHeight(landmarks, shoulderMid, hipMid, Boolean(seenHips), aspectRatio);

  const prevAngle = history.length > 0 ? history[history.length - 1].torsoAngle : 0;
  // Without hips in view the shoulder-to-"hip" vector is meaningless; keep the last angle.
  const torsoAngle = seenHips ? computeTorsoAngle(shoulderMid, hipMid, prevAngle, aspectRatio) : prevAngle;

  // Extent of the joints actually in view (off-screen guesses would stretch the box).
  const inView = landmarks.filter(lm => seen(lm, PAIR_VIS_MIN));
  const box = inView.length >= 4
    ? {
        minX: Math.min(...inView.map(l => l.x)),
        maxX: Math.max(...inView.map(l => l.x)),
        minY: Math.min(...inView.map(l => l.y)),
        maxY: Math.max(...inView.map(l => l.y)),
      }
    : track.bbox;
  const bboxW = Math.max(0, box.maxX - box.minX);
  const bboxH = Math.max(box.maxY - box.minY, 0.01);
  const aspect = (bboxW * aspectRatio) / bboxH;

  const nose = landmarks[POSE_LM.NOSE];
  const headBelowHips =
    nose !== undefined && nose.visibility >= PAIR_VIS_MIN && nose.y > hipY;

  const hipVy = computeSmoothedHipVy(t, hipY, bodyH, history);

  // Mean visibility of hips (23, 24), shoulders (11, 12), knees (25, 26)
  const visIndices = [
    POSE_LM.LEFT_SHOULDER,
    POSE_LM.RIGHT_SHOULDER,
    POSE_LM.LEFT_HIP,
    POSE_LM.RIGHT_HIP,
    POSE_LM.LEFT_KNEE,
    POSE_LM.RIGHT_KNEE,
  ];
  let visSum = 0;
  for (const idx of visIndices) {
    visSum += landmarks[idx]?.visibility ?? 0;
  }
  const visibility = Math.max(0, Math.min(1, visSum / visIndices.length));

  // "Low" (on or near the floor) needs a body actually seen: a wide box alone is also
  // what a close-up desk webcam sees, so that path requires legs in view.
  const legs = legGeometry(landmarks, hipMid, bodyH);
  // A tilted torso on a seat (lower legs hanging down) is a recliner or sofa, not the floor.
  const reclinedOnSeat = hipsSeen && isReclinedOnSeat(legs, hipY, torsoAngle, bodyH);
  const low = !reclinedOnSeat && (
    torsoAngle > lowTorsoDeg ||
    (legsSeen && aspect > 1.2 && isHipInBottom40StandingRange(hipY, history)));

  const { motionEnergy, hipSpeed, scaleRate, feetPlanted } = computeMotion(
    track,
    t,
    seenHips,
    hipX,
    hipY,
    torsoAngle,
    bodyH,
    history,
    legs.ankle && seenHips && legs.thighDown && legs.shinDown
      ? Math.hypot(legs.ankle[0] - seenHips[0], legs.ankle[1] - seenHips[1])
      : null,
    aspectRatio,
  );

  const raw = classifyStance({
    landmarks,
    bodyH,
    hipY,
    hipX,
    shoulderMid,
    torsoAngle,
    aspect,
    low,
    lowTorsoDeg,
    visibility,
    hipSpeed,
    scaleRate,
    feetPlanted,
    hipsSeen,
    shouldersSeen,
    legsSeen,
    legs,
  });
  let rawStance = raw.stance;
  if (raw.legsHidden) {
    // Legs just went out of view (e.g. behind a counter or sofa back). Without a
    // sitting-down movement since they were last seen standing, keep "standing".
    const ctx = legContextByTrack.get(track.id);
    if (ctx && (ctx.stance === 'standing' || ctx.stance === 'walking') &&
        t - ctx.t <= STANDING_MEMORY_MS && hipY - ctx.hipY < 0.12 * ctx.bodyH) {
      rawStance = 'standing';
    }
  } else if (legs.knee && rawStance !== 'unclear') {
    legContextByTrack.set(track.id, { stance: rawStance, hipY, bodyH, t });
  } else if (legContextByTrack.get(track.id)?.stance === 'standing') {
    // Keep the standing memory fresh while upright without visible knees.
    const ctx = legContextByTrack.get(track.id)!;
    if (rawStance === 'standing' || rawStance === 'walking') ctx.t = t;
  }
  const stance = stableStance(track.id, t, rawStance);
  const posture = stanceToPosture(stance);

  return {
    t,
    bodyH,
    hipX,
    hipY,
    hipVy,
    torsoAngle,
    aspect,
    headBelowHips,
    low,
    visibility,
    motionEnergy,
    posture,
    stance,
  };
}

/**
 * Formats a concise textual pose context string for hybrid AI prompts (§8.7).
 * Example: "pose: torso 78° from vertical, hips low for 3.2 s, motion 0.02, zone: kitchen"
 */
export function formatPoseContext(
  sample: FeatureSample,
  zone?: string,
  lowDurationSec?: number,
): string {
  const parts: string[] = [
    `torso ${Math.round(sample.torsoAngle)}° from vertical`,
  ];

  if (sample.low) {
    if (lowDurationSec !== undefined && Number.isFinite(lowDurationSec)) {
      parts.push(`hips low for ${lowDurationSec.toFixed(1)} s`);
    } else {
      parts.push('hips low');
    }
  } else {
    parts.push(`posture ${sample.posture}`);
  }

  parts.push(`motion ${sample.motionEnergy.toFixed(2)}`);

  if (zone) {
    parts.push(`zone: ${zone}`);
  }

  return `pose: ${parts.join(', ')}`;
}
