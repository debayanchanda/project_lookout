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

  describe('desk-webcam framing (seated, legs out of view)', () => {
    /** Seated upper body; knees/ankles are MediaPipe guesses below the image (y > 1). */
    function deskPose(jitter = 0, hipsVisible = true): Landmark[] {
      const j = (v: number) => v + jitter;
      const pts: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.6, visibility: 0.9 }));
      pts[POSE_LM.NOSE] = { x: j(0.5), y: 0.25, visibility: 1 };
      pts[POSE_LM.LEFT_SHOULDER] = { x: j(0.62), y: 0.45, visibility: 1 };
      pts[POSE_LM.RIGHT_SHOULDER] = { x: j(0.38), y: 0.46, visibility: 1 };
      pts[POSE_LM.LEFT_WRIST] = { x: j(0.66), y: 0.86, visibility: 0.9 };
      pts[POSE_LM.RIGHT_WRIST] = { x: j(0.33), y: 0.88, visibility: 0.9 };
      const hipVis = hipsVisible ? 0.97 : 0.06;
      const hipY = hipsVisible ? 0.9 : 1.2;
      pts[POSE_LM.LEFT_HIP] = { x: j(0.56), y: hipY, visibility: hipVis };
      pts[POSE_LM.RIGHT_HIP] = { x: j(0.44), y: hipY, visibility: hipVis };
      pts[POSE_LM.LEFT_KNEE] = { x: j(0.57), y: 1.22, visibility: 0.45 };
      pts[POSE_LM.RIGHT_KNEE] = { x: j(0.43), y: 1.24, visibility: 0.42 };
      pts[POSE_LM.LEFT_ANKLE] = { x: j(0.57), y: 1.7, visibility: 0.08 };
      pts[POSE_LM.RIGHT_ANKLE] = { x: j(0.43), y: 1.7, visibility: 0.08 };
      return pts;
    }

    function run(frames: Landmark[][], id = 'desk') {
      const hist: ReturnType<typeof computeFeatures>[] = [];
      frames.forEach((lm, i) => hist.push(computeFeatures(makeTrackFromPose(id, i * 67, lm), hist)));
      return hist;
    }

    it('reads a still seated person as sitting, ignoring off-screen knees', () => {
      const out = run(Array.from({ length: 30 }, (_, i) => deskPose((i % 2 ? 1 : -1) * 0.004)));
      expect(out.at(-1)!.posture).toBe('sitting');
      expect(out.every(s => s.posture !== 'walking' && s.posture !== 'lying')).toBe(true);
      expect(out.every(s => !s.low)).toBe(true);
    });

    it('reports unclear (never walking or lying) when only head and shoulders are in view', () => {
      const out = run(Array.from({ length: 30 }, (_, i) => deskPose((i % 2 ? 1 : -1) * 0.004, false)));
      expect(new Set(out.map(s => s.posture))).toEqual(new Set(['unclear']));
      // Scale comes from the upper body instead of collapsing to the 0.08 minimum.
      expect(out.at(-1)!.bodyH).toBeGreaterThan(0.5);
      expect(out.every(s => !s.low)).toBe(true);
    });

    it('keeps landmark jitter from looking like movement', () => {
      const out = run(Array.from({ length: 30 }, (_, i) => deskPose((i % 2 ? 1 : -1) * 0.004)));
      expect(Math.max(...out.slice(8).map(s => s.motionEnergy))).toBeLessThan(0.03);
    });
  });

  it('reports a fall to the floor within three frames, despite a standing history', () => {
    const hist: ReturnType<typeof computeFeatures>[] = [];
    for (let i = 0; i < 10; i++) hist.push(computeFeatures(makeTrackFromPose('f', i * 67, makeUprightPose()), hist));
    for (let i = 10; i < 13; i++) hist.push(computeFeatures(makeTrackFromPose('f', i * 67, makeHorizontalPose()), hist));
    expect(hist.at(-1)!.posture).toBe('lying');
  });

  it('ignores a single-frame flicker', () => {
    const hist: ReturnType<typeof computeFeatures>[] = [];
    for (let i = 0; i < 10; i++) hist.push(computeFeatures(makeTrackFromPose('g', i * 67, makeUprightPose()), hist));
    hist.push(computeFeatures(makeTrackFromPose('g', 10 * 67, makeHorizontalPose()), hist));
    expect(hist.at(-1)!.posture).toBe('standing');
  });

  it('calls it walking only when the hips travel', () => {
    const frames = Array.from({ length: 30 }, (_, i) => makeUprightPose(0.2 + i * 0.02, 0.5));
    const hist: ReturnType<typeof computeFeatures>[] = [];
    frames.forEach((lm, i) => hist.push(computeFeatures(makeTrackFromPose('walker', i * 67, lm), hist)));
    expect(hist.at(-1)!.posture).toBe('walking');
  });

  it('formats pose context cleanly for AI prompts', () => {
    const sample = computeFeatures(makeTrackFromPose('p1', 0, makeHorizontalPose()), []);
    const ctx = formatPoseContext(sample, 'kitchen', 3.2);
    expect(ctx).toContain('pose: torso');
    expect(ctx).toContain('hips low for 3.2 s');
    expect(ctx).toContain('motion 0.00');
    expect(ctx).toContain('zone: kitchen');
  });

  it('accounts for frame aspectRatio in torsoAngle and aspect (16:9 landscape and 9:16 portrait)', () => {
    // 16:9 landscape: real 60-degree tilt from vertical (dx_px / dy_px = tan(60°) ≈ 1.732)
    // In normalized coords, dx_norm = dy_norm * tan(60°) / (16/9)
    const dy = 0.2;
    const landscapePts = makeUprightPose(0.5, 0.7);
    const dxLand = (dy * Math.tan((60 * Math.PI) / 180)) / (16 / 9);
    landscapePts[POSE_LM.LEFT_SHOULDER] = { x: 0.5 + dxLand - 0.01, y: 0.7 - dy, visibility: 0.95 };
    landscapePts[POSE_LM.RIGHT_SHOULDER] = { x: 0.5 + dxLand + 0.01, y: 0.7 - dy, visibility: 0.95 };
    landscapePts[POSE_LM.LEFT_HIP] = { x: 0.49, y: 0.7, visibility: 0.95 };
    landscapePts[POSE_LM.RIGHT_HIP] = { x: 0.51, y: 0.7, visibility: 0.95 };
    const landFeat = computeFeatures(makeTrackFromPose('land', 0, landscapePts), [], {
      aspectRatio: 16 / 9,
    });
    expect(landFeat.torsoAngle).toBeCloseTo(60, 0);
    expect(landFeat.low).toBe(true);

    // 9:16 portrait: real 40-degree lean from vertical (should NOT exceed 55° low threshold)
    const portraitPts = makeUprightPose(0.5, 0.7);
    const dxPort = (dy * Math.tan((40 * Math.PI) / 180)) / (9 / 16);
    portraitPts[POSE_LM.LEFT_SHOULDER] = { x: 0.5 + dxPort - 0.01, y: 0.7 - dy, visibility: 0.95 };
    portraitPts[POSE_LM.RIGHT_SHOULDER] = { x: 0.5 + dxPort + 0.01, y: 0.7 - dy, visibility: 0.95 };
    portraitPts[POSE_LM.LEFT_HIP] = { x: 0.49, y: 0.7, visibility: 0.95 };
    portraitPts[POSE_LM.RIGHT_HIP] = { x: 0.51, y: 0.7, visibility: 0.95 };
    const portFeat = computeFeatures(makeTrackFromPose('port', 0, portraitPts), [], {
      aspectRatio: 9 / 16,
    });
    expect(portFeat.torsoAngle).toBeCloseTo(40, 0);
    expect(portFeat.low).toBe(false);
  });
});
