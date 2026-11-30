/**
 * Synthetic pose streams for stances the bundled fixtures do not cover (reclining,
 * kneeling, squatting, legs hidden behind furniture, walking toward the camera, hands
 * at the mouth or ear). Thirteen control joints are expanded to MediaPipe's 33 points,
 * with seeded landmark jitter so motion measures see realistic noise.
 *
 * Synthetic streams check the classifier's geometry; they do not stand in for real
 * footage, which is still needed before trusting a label in a home.
 */
import type { Landmark, PoseFrame } from '@/types/app';

type Pt = [number, number];

export interface KeyPose {
  nose: Pt;
  lShoulder: Pt; rShoulder: Pt;
  lElbow: Pt; rElbow: Pt;
  lWrist: Pt; rWrist: Pt;
  lHip: Pt; rHip: Pt;
  lKnee: Pt; rKnee: Pt;
  lAnkle: Pt; rAnkle: Pt;
  /** Visibility for all joints (default 0.95). */
  vis?: number;
  /** Visibility for knees and ankles (e.g. 0.2 when hidden behind furniture). */
  legVis?: number;
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** Expands control joints to 33 landmarks (face, hands and feet placed around them). */
export function build33(k: KeyPose): Landmark[] {
  const v = k.vis ?? 0.95;
  const lv = k.legVis ?? v;
  const lm = (p: Pt, vis = v): Landmark => ({ x: r4(p[0]), y: r4(p[1]), z: 0, visibility: vis });
  const [nx, ny] = k.nose;
  const sm: Pt = [(k.lShoulder[0] + k.rShoulder[0]) / 2, (k.lShoulder[1] + k.rShoulder[1]) / 2];
  // Ear-to-ear ≈ 0.45 × shoulder width, as MediaPipe reports for real faces.
  const h = Math.max(0.012, Math.hypot(sm[0] - nx, sm[1] - ny) * 0.28);
  const hand = (w: Pt, e: Pt, f: number): Pt => [w[0] + (w[0] - e[0]) * 0.18 * f, w[1] + (w[1] - e[1]) * 0.18 * f];
  const pts: Landmark[] = new Array(33);
  pts[0] = lm([nx, ny]);
  pts[1] = lm([nx - h * 0.4, ny - h * 0.4]);
  pts[2] = lm([nx - h * 0.7, ny - h * 0.4]);
  pts[3] = lm([nx - h, ny - h * 0.4]);
  pts[4] = lm([nx + h * 0.4, ny - h * 0.4]);
  pts[5] = lm([nx + h * 0.7, ny - h * 0.4]);
  pts[6] = lm([nx + h, ny - h * 0.4]);
  pts[7] = lm([nx - h * 1.3, ny]);
  pts[8] = lm([nx + h * 1.3, ny]);
  pts[9] = lm([nx - h * 0.5, ny + h * 0.6]);
  pts[10] = lm([nx + h * 0.5, ny + h * 0.6]);
  pts[11] = lm(k.lShoulder);
  pts[12] = lm(k.rShoulder);
  pts[13] = lm(k.lElbow);
  pts[14] = lm(k.rElbow);
  pts[15] = lm(k.lWrist);
  pts[16] = lm(k.rWrist);
  pts[17] = lm(hand(k.lWrist, k.lElbow, 1), v * 0.9);
  pts[18] = lm(hand(k.rWrist, k.rElbow, 1), v * 0.9);
  pts[19] = lm(hand(k.lWrist, k.lElbow, 1.15), v * 0.9);
  pts[20] = lm(hand(k.rWrist, k.rElbow, 1.15), v * 0.9);
  pts[21] = lm(hand(k.lWrist, k.lElbow, 0.7), v * 0.9);
  pts[22] = lm(hand(k.rWrist, k.rElbow, 0.7), v * 0.9);
  pts[23] = lm(k.lHip);
  pts[24] = lm(k.rHip);
  pts[25] = lm(k.lKnee, lv);
  pts[26] = lm(k.rKnee, lv);
  pts[27] = lm(k.lAnkle, lv);
  pts[28] = lm(k.rAnkle, lv);
  pts[29] = lm([k.lAnkle[0], k.lAnkle[1] + 0.015], lv * 0.9);
  pts[30] = lm([k.rAnkle[0], k.rAnkle[1] + 0.015], lv * 0.9);
  pts[31] = lm([k.lAnkle[0] + 0.03, k.lAnkle[1] + 0.015], lv * 0.9);
  pts[32] = lm([k.rAnkle[0] + 0.03, k.rAnkle[1] + 0.015], lv * 0.9);
  return pts;
}

const JOINTS = ['nose', 'lShoulder', 'rShoulder', 'lElbow', 'rElbow', 'lWrist', 'rWrist',
  'lHip', 'rHip', 'lKnee', 'rKnee', 'lAnkle', 'rAnkle'] as const;

export function lerpPose(a: KeyPose, b: KeyPose, t: number): KeyPose {
  const c = Math.max(0, Math.min(1, t));
  const out = { ...a } as KeyPose;
  for (const j of JOINTS) out[j] = [a[j][0] + (b[j][0] - a[j][0]) * c, a[j][1] + (b[j][1] - a[j][1]) * c];
  out.legVis = (a.legVis ?? a.vis ?? 0.95) + ((b.legVis ?? b.vis ?? 0.95) - (a.legVis ?? a.vis ?? 0.95)) * c;
  return out;
}

export function shiftPose(p: KeyPose, dx: number, dy: number): KeyPose {
  const out = { ...p } as KeyPose;
  for (const j of JOINTS) out[j] = [p[j][0] + dx, p[j][1] + dy];
  return out;
}

/** Scales a pose about a point (e.g. the feet) to mimic distance from the camera. */
export function scalePose(p: KeyPose, s: number, about: Pt): KeyPose {
  const out = { ...p } as KeyPose;
  for (const j of JOINTS) out[j] = [about[0] + (p[j][0] - about[0]) * s, about[1] + (p[j][1] - about[1]) * s];
  return out;
}

/** Deterministic PRNG so jitter is reproducible. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Renders `durationMs` of frames at `fps`, posing each frame with `at(tMs)` and adding
 * uniform jitter of ±`jitter` to every landmark (MediaPipe's still-person noise is
 * roughly ±0.003–0.005 in normalized units).
 */
export function renderStream(
  at: (tMs: number) => KeyPose | KeyPose[],
  durationMs: number,
  opts: { fps?: number; jitter?: number; seed?: number } = {},
): PoseFrame[] {
  const fps = opts.fps ?? 15;
  const jitter = opts.jitter ?? 0.003;
  const rand = rng(opts.seed ?? 7);
  const frames: PoseFrame[] = [];
  for (let i = 0; i * (1000 / fps) < durationMs; i++) {
    const t = Math.round(i * (1000 / fps));
    const poses = [at(t)].flat().map(k => build33(k).map(l => ({
      ...l,
      x: r4(l.x + (rand() * 2 - 1) * jitter),
      y: r4(l.y + (rand() * 2 - 1) * jitter),
    })));
    frames.push({ t, poses, meanLuma: 125 });
  }
  return frames;
}

// ---------------------------------------------------------------- key poses

/** Standing, front view, feet at y=0.85. */
export function standing(cx = 0.5): KeyPose {
  return {
    nose: [cx, 0.2], lShoulder: [cx - 0.06, 0.28], rShoulder: [cx + 0.06, 0.28],
    lElbow: [cx - 0.08, 0.41], rElbow: [cx + 0.08, 0.41], lWrist: [cx - 0.08, 0.53], rWrist: [cx + 0.08, 0.53],
    lHip: [cx - 0.045, 0.5], rHip: [cx + 0.045, 0.5], lKnee: [cx - 0.045, 0.68], rKnee: [cx + 0.045, 0.68],
    lAnkle: [cx - 0.045, 0.85], rAnkle: [cx + 0.045, 0.85],
  };
}

/** Seated on a chair, side view facing right (knees forward to +x, lower legs down). */
export function seatedSide(cx = 0.45): KeyPose {
  return {
    nose: [cx + 0.03, 0.3], lShoulder: [cx - 0.01, 0.39], rShoulder: [cx + 0.01, 0.39],
    lElbow: [cx + 0.02, 0.5], rElbow: [cx + 0.04, 0.5], lWrist: [cx + 0.08, 0.57], rWrist: [cx + 0.1, 0.57],
    lHip: [cx - 0.01, 0.6], rHip: [cx + 0.01, 0.6], lKnee: [cx + 0.15, 0.61], rKnee: [cx + 0.16, 0.61],
    lAnkle: [cx + 0.15, 0.8], rAnkle: [cx + 0.16, 0.8],
  };
}

/** Reclined ~60° back on a sofa or recliner, side view facing right, feet on the floor. */
export function reclinedSide(cx = 0.45): KeyPose {
  return {
    nose: [cx - 0.21, 0.43], lShoulder: [cx - 0.17, 0.49], rShoulder: [cx - 0.16, 0.5],
    lElbow: [cx - 0.08, 0.53], rElbow: [cx - 0.07, 0.54], lWrist: [cx + 0.01, 0.56], rWrist: [cx + 0.02, 0.57],
    lHip: [cx - 0.01, 0.6], rHip: [cx + 0.01, 0.6], lKnee: [cx + 0.15, 0.6], rKnee: [cx + 0.16, 0.61],
    lAnkle: [cx + 0.17, 0.8], rAnkle: [cx + 0.18, 0.8],
  };
}

/** Kneeling upright, side view facing right: thighs down, lower legs flat behind. */
export function kneelingSide(cx = 0.5): KeyPose {
  return {
    nose: [cx + 0.02, 0.37], lShoulder: [cx - 0.01, 0.45], rShoulder: [cx + 0.01, 0.45],
    lElbow: [cx + 0.02, 0.56], rElbow: [cx + 0.03, 0.56], lWrist: [cx + 0.04, 0.66], rWrist: [cx + 0.05, 0.66],
    lHip: [cx - 0.01, 0.66], rHip: [cx + 0.01, 0.66], lKnee: [cx + 0.01, 0.84], rKnee: [cx + 0.02, 0.84],
    lAnkle: [cx - 0.15, 0.86], rAnkle: [cx - 0.14, 0.86],
  };
}

/** Deep squat, side view facing right: hips by the heels, knees forward and up. */
export function squatSide(cx = 0.5): KeyPose {
  return {
    nose: [cx + 0.08, 0.46], lShoulder: [cx + 0.03, 0.53], rShoulder: [cx + 0.05, 0.53],
    lElbow: [cx + 0.1, 0.62], rElbow: [cx + 0.11, 0.62], lWrist: [cx + 0.14, 0.7], rWrist: [cx + 0.15, 0.7],
    lHip: [cx - 0.01, 0.73], rHip: [cx + 0.01, 0.73], lKnee: [cx + 0.12, 0.68], rKnee: [cx + 0.13, 0.68],
    lAnkle: [cx + 0.06, 0.85], rAnkle: [cx + 0.07, 0.85],
  };
}

/** Standing behind a counter: knees and ankles hidden (MediaPipe guesses, low visibility). */
export function standingBehindCounter(cx = 0.5): KeyPose {
  // Closer to the camera than `standing`, hips low in the image, legs occluded.
  return { ...shiftPose(scalePose(standing(cx), 1.3, [cx, 0.85]), 0, 0.12), legVis: 0.25 };
}

/** Seated front view with one hand raised to the mouth (eating / drinking). */
export function seatedFront(cx = 0.5): KeyPose {
  return {
    nose: [cx, 0.3], lShoulder: [cx - 0.07, 0.39], rShoulder: [cx + 0.07, 0.39],
    lElbow: [cx - 0.09, 0.51], rElbow: [cx + 0.09, 0.51], lWrist: [cx - 0.05, 0.6], rWrist: [cx + 0.05, 0.6],
    lHip: [cx - 0.05, 0.63], rHip: [cx + 0.05, 0.63], lKnee: [cx - 0.06, 0.66], rKnee: [cx + 0.06, 0.66],
    lAnkle: [cx - 0.06, 0.84], rAnkle: [cx + 0.06, 0.84],
  };
}

export function withRightHandAt(p: KeyPose, wrist: Pt): KeyPose {
  const sh = p.rShoulder;
  return { ...p, rWrist: wrist, rElbow: [(sh[0] + wrist[0]) / 2 + 0.04, (sh[1] + wrist[1]) / 2 + 0.06] };
}

/** Both hands together in front of the chest, as when holding a phone or a book. */
export function withHandsInFront(p: KeyPose, y: number): KeyPose {
  const cx = (p.lShoulder[0] + p.rShoulder[0]) / 2;
  return {
    ...p,
    lWrist: [cx - 0.02, y], rWrist: [cx + 0.02, y],
    lElbow: [p.lShoulder[0] - 0.01, y + 0.04], rElbow: [p.rShoulder[0] + 0.01, y + 0.04],
  };
}
