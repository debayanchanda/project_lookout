import { beforeEach, describe, expect, it } from 'vitest';
import type { Landmark, Track } from '@/types/app';
import { clearFeatureCache, computeFeatures, formatPoseContext, POSE_LM } from './features';
import { computeBoundingBox, computeHipCenter } from './tracker';

function makeTrackFromPose(id: string, t: number, landmarks: Landmark[]): Track {
  return {
    id,
    landmarks,
    hipCenter: computeHipCenter(landmarks) ?? [0.5, 0.5],
    bbox: computeBoundingBox(landmarks),
    lostForMs: 0,
    lastSeenAt: t,
  };
}

function makeUprightPose(cx = 0.5, hipY = 0.5, scale = 1, ankleVis = 0.95): Landmark[] {
  const s = (dx: number, dy: number, vis = 0.95): Landmark => ({
    x: cx + dx * scale,
    y: hipY + dy * scale,
    visibility: vis,
  });

  const pts: Landmark[] = Array.from({ length: 33 }, () => s(0, 0, 0.9));
  pts[POSE_LM.NOSE] = s(0, -0.32);
  pts[POSE_LM.LEFT_SHOULDER] = s(-0.06, -0.22);
  pts[POSE_LM.RIGHT_SHOULDER] = s(0.06, -0.22);
  pts[POSE_LM.LEFT_WRIST] = s(-0.08, 0.02);
  pts[POSE_LM.RIGHT_WRIST] = s(0.08, 0.02);
  pts[POSE_LM.LEFT_HIP] = s(-0.045, 0);
  pts[POSE_LM.RIGHT_HIP] = s(0.045, 0);
  pts[POSE_LM.LEFT_KNEE] = s(-0.045, 0.16);
  pts[POSE_LM.RIGHT_KNEE] = s(0.045, 0.16);
  pts[POSE_LM.LEFT_ANKLE] = s(-0.045, 0.30, ankleVis);
  pts[POSE_LM.RIGHT_ANKLE] = s(0.045, 0.30, ankleVis);
  return pts;
}

function makeHorizontalPose(hipX = 0.5, hipY = 0.82): Landmark[] {
  const pts: Landmark[] = Array.from({ length: 33 }, () => ({
    x: hipX,
    y: hipY,
    visibility: 0.92,
  }));
  pts[POSE_LM.NOSE] = { x: hipX - 0.28, y: hipY + 0.02, visibility: 0.95 }; // slightly below hips
  pts[POSE_LM.LEFT_SHOULDER] = { x: hipX - 0.22, y: hipY - 0.02, visibility: 0.95 };
  pts[POSE_LM.RIGHT_SHOULDER] = { x: hipX - 0.20, y: hipY + 0.01, visibility: 0.95 };
  pts[POSE_LM.LEFT_HIP] = { x: hipX - 0.01, y: hipY - 0.01, visibility: 0.95 };
  pts[POSE_LM.RIGHT_HIP] = { x: hipX + 0.01, y: hipY + 0.01, visibility: 0.95 };
  pts[POSE_LM.LEFT_KNEE] = { x: hipX + 0.14, y: hipY, visibility: 0.92 };
  pts[POSE_LM.RIGHT_KNEE] = { x: hipX + 0.15, y: hipY + 0.02, visibility: 0.92 };
  pts[POSE_LM.LEFT_ANKLE] = { x: hipX + 0.28, y: hipY, visibility: 0.9 };
  pts[POSE_LM.RIGHT_ANKLE] = { x: hipX + 0.29, y: hipY + 0.02, visibility: 0.9 };
  return pts;
}

describe('computeFeatures', () => {
  beforeEach(() => {
    clearFeatureCache();
  });

  it('gives upright person torsoAngle < 15, low=false, posture=standing', () => {
    const track = makeTrackFromPose('p1', 0, makeUprightPose());
    const f = computeFeatures(track, []);
    expect(f.torsoAngle).toBeLessThan(15);
    expect(f.low).toBe(false);
    expect(f.posture).toBe('standing');
    expect(f.visibility).toBeGreaterThan(0.9);
    expect(f.motionEnergy).toBe(0);
  });

  it('gives horizontal person torsoAngle > 75, low=true, headBelowHips=true, posture=lying', () => {
    const track = makeTrackFromPose('p1', 0, makeHorizontalPose());
    const f = computeFeatures(track, []);
    expect(f.torsoAngle).toBeGreaterThan(75);
    expect(f.low).toBe(true);
    expect(f.aspect).toBeGreaterThan(1.2);
    expect(f.headBelowHips).toBe(true);
    expect(f.posture).toBe('lying');
  });

  it('falls back to shoulderToHip * 2.2 when ankles are hidden (vis < 0.35)', () => {
    const fullVis = computeFeatures(makeTrackFromPose('p1', 0, makeUprightPose(0.5, 0.5, 1, 0.95)), []);
    const hiddenAnkles = computeFeatures(
      makeTrackFromPose('p2', 0, makeUprightPose(0.5, 0.5, 1, 0.1)),
      [],
    );
    // shoulderToHip = 0.22 -> 0.22 * 2.2 = 0.484 vs full shoulderToAnkle = 0.52
    expect(hiddenAnkles.bodyH).toBeCloseTo(0.22 * 2.2, 3);
    expect(fullVis.bodyH).toBeCloseTo(0.52, 3);
  });

  it('normalises hipVy by bodyH so half-scale motion gives the same hipVy within ±5%', () => {
    // Full scale (scale = 1): drops 0.10 over 200 ms
    const fFull0 = computeFeatures(makeTrackFromPose('full', 0, makeUprightPose(0.5, 0.4, 1.0)), []);
    const fFull1 = computeFeatures(
      makeTrackFromPose('full', 200, makeUprightPose(0.5, 0.5, 1.0)),
      [fFull0],
    );

    // Half scale (scale = 0.5): drops 0.05 over 200 ms
    const fHalf0 = computeFeatures(makeTrackFromPose('half', 0, makeUprightPose(0.5, 0.4, 0.5)), []);
    const fHalf1 = computeFeatures(
      makeTrackFromPose('half', 200, makeUprightPose(0.5, 0.45, 0.5)),
      [fHalf0],
    );

    expect(fFull1.hipVy).toBeGreaterThan(0.8);
    const ratio = fHalf1.hipVy / fFull1.hipVy;
    expect(ratio).toBeGreaterThanOrEqual(0.95);
    expect(ratio).toBeLessThanOrEqual(1.05);
  });

  it('formats pose context cleanly for AI prompts', () => {
    const sample = computeFeatures(makeTrackFromPose('p1', 0, makeHorizontalPose()), []);
    const ctx = formatPoseContext(sample, 'kitchen', 3.2);
    expect(ctx).toContain('pose: torso');
    expect(ctx).toContain('hips low for 3.2 s');
    expect(ctx).toContain('motion 0.00');
    expect(ctx).toContain('zone: kitchen');
  });
});
