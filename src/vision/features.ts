/**
 * Per-person kinematic & posture feature extraction from MediaPipe 33-point landmarks.
 * All velocities and displacements are normalized by bodyH for scale invariance (§5.3).
 */
import type { Posture } from '@contract/types';
import type { FeatureSample, Landmark, Track } from '@/types/app';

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
const HIP_VEL_WINDOW_MS = 200;

interface CachedPose {
  t: number;
  landmarks: Landmark[];
}

const prevLandmarksByTrack = new Map<string, CachedPose>();

export function clearFeatureCache(trackId?: string): void {
  if (trackId) {
    prevLandmarksByTrack.delete(trackId);
  } else {
    prevLandmarksByTrack.clear();
  }
}

function midpoint(
  landmarks: Landmark[],
  aIdx: number,
  bIdx: number,
  minVis = PAIR_VIS_MIN,
): [number, number] | null {
  const a = landmarks[aIdx];
  const b = landmarks[bIdx];
  const aOk = a !== undefined && a.visibility >= minVis;
  const bOk = b !== undefined && b.visibility >= minVis;

  if (aOk && bOk) return [(a.x + b.x) / 2, (a.y + b.y) / 2];
  if (aOk) return [a.x, a.y];
  if (bOk) return [b.x, b.y];
  return null;
}

function computeBodyHeight(
  landmarks: Landmark[],
  shoulderMid: [number, number] | null,
  hipMid: [number, number],
  aspectRatio: number,
): number {
  if (!shoulderMid) {
    return MIN_BODY_H;
  }

  const la = landmarks[POSE_LM.LEFT_ANKLE];
  const ra = landmarks[POSE_LM.RIGHT_ANKLE];
  const laVis = la !== undefined && la.visibility >= ANKLE_VIS_MIN;
  const raVis = ra !== undefined && ra.visibility >= ANKLE_VIS_MIN;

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

function computeMotionEnergy(
  track: Track,
  t: number,
  hipX: number,
  hipY: number,
  torsoAngle: number,
  bodyH: number,
  history: FeatureSample[],
  aspectRatio: number,
): number {
  if (history.length === 0) {
    prevLandmarksByTrack.set(track.id, { t, landmarks: track.landmarks });
    return 0;
  }

  const prevSample = history[history.length - 1];
  const dtSec = (t - prevSample.t) / 1000;
  if (dtSec <= 0) {
    prevLandmarksByTrack.set(track.id, { t, landmarks: track.landmarks });
    return 0;
  }

  const cached = prevLandmarksByTrack.get(track.id);
  prevLandmarksByTrack.set(track.id, { t, landmarks: track.landmarks });

  if (
    cached &&
    cached.t === prevSample.t &&
    cached.landmarks.length === track.landmarks.length &&
    track.landmarks.length > 0
  ) {
    let totalDisp = 0;
    let count = 0;
    for (let i = 0; i < track.landmarks.length; i++) {
      const cur = track.landmarks[i];
      const prv = cached.landmarks[i];
      if (!cur || !prv) continue;
      if (cur.visibility < PAIR_VIS_MIN || prv.visibility < PAIR_VIS_MIN) continue;
      totalDisp += Math.hypot((cur.x - prv.x) * aspectRatio, cur.y - prv.y);
      count++;
    }
    if (count > 0) {
      return totalDisp / count / (dtSec * bodyH);
    }
  }

  // Fallback when synthetic FeatureSample history is provided without prior landmark cache
  const hipDisp = Math.hypot((hipX - prevSample.hipX) * aspectRatio, hipY - prevSample.hipY);
  const angleDisp = Math.abs(torsoAngle - prevSample.torsoAngle) / 180;
  return hipDisp / (dtSec * bodyH) + angleDisp / dtSec;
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

function classifyPosture(params: {
  landmarks: Landmark[];
  bodyH: number;
  hipY: number;
  torsoAngle: number;
  aspect: number;
  low: boolean;
  lowTorsoDeg: number;
  visibility: number;
  motionEnergy: number;
}): Posture {
  const {
    landmarks,
    bodyH,
    hipY,
    torsoAngle,
    aspect,
    low,
    lowTorsoDeg,
    visibility,
    motionEnergy,
  } = params;

  if (visibility < 0.25) {
    return 'unclear';
  }

  if (torsoAngle > lowTorsoDeg || (low && aspect > 1.2)) {
    return 'lying';
  }

  if (torsoAngle >= 28) {
    return 'bending';
  }

  // Check sitting: knees close to hip level vertically (horizontal thighs)
  const kneeMid = midpoint(landmarks, POSE_LM.LEFT_KNEE, POSE_LM.RIGHT_KNEE, PAIR_VIS_MIN);
  if (kneeMid) {
    const thighDy = kneeMid[1] - hipY;
    if (thighDy < 0.16 * bodyH) {
      return 'sitting';
    }
  }

  if (motionEnergy > 0.25) {
    return 'walking';
  }

  return 'standing';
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
  const hipMid =
    midpoint(landmarks, POSE_LM.LEFT_HIP, POSE_LM.RIGHT_HIP, PAIR_VIS_MIN) ??
    track.hipCenter;

  const hipX = hipMid[0];
  const hipY = hipMid[1];
  const bodyH = computeBodyHeight(landmarks, shoulderMid, hipMid, aspectRatio);

  const prevAngle = history.length > 0 ? history[history.length - 1].torsoAngle : 0;
  const torsoAngle = computeTorsoAngle(shoulderMid, hipMid, prevAngle, aspectRatio);

  const bboxW = Math.max(0, track.bbox.maxX - track.bbox.minX);
  const bboxH = Math.max(track.bbox.maxY - track.bbox.minY, 0.01);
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

  const low =
    torsoAngle > lowTorsoDeg ||
    (aspect > 1.2 && isHipInBottom40StandingRange(hipY, history));

  const motionEnergy = computeMotionEnergy(
    track,
    t,
    hipX,
    hipY,
    torsoAngle,
    bodyH,
    history,
    aspectRatio,
  );

  const posture = classifyPosture({
    landmarks,
    bodyH,
    hipY,
    torsoAngle,
    aspect,
    low,
    lowTorsoDeg,
    visibility,
    motionEnergy,
  });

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
