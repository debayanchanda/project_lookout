/**
 * CLI utility to record MediaPipe PoseLandmarker fixtures from demo clips
 * or generate deterministic 33-point synthetic landmark fixtures into
 * `src/detect/__fixtures__/*.json`.
 *
 * Usage:
 *   npx tsx scripts/record-fixtures.ts --synthetic
 *   npx tsx scripts/record-fixtures.ts [clipName]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Landmark, PoseFrame } from '../src/types/app';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const FIXTURES_DIR = path.join(ROOT_DIR, 'src', 'detect', '__fixtures__');
const DEMOS_DIR = path.join(ROOT_DIR, 'public', 'demos');

const FPS = 15;
const DT_MS = 1000 / FPS;

type Pt = [number, number];

interface KeyPoseSpec {
  nose: Pt;
  leftShoulder: Pt;
  rightShoulder: Pt;
  leftElbow: Pt;
  rightElbow: Pt;
  leftWrist: Pt;
  rightWrist: Pt;
  leftHip: Pt;
  rightHip: Pt;
  leftKnee: Pt;
  rightKnee: Pt;
  leftAnkle: Pt;
  rightAnkle: Pt;
  visibility?: number;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpPt(a: Pt, b: Pt, t: number): Pt {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
}

function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function lerpSpec(a: KeyPoseSpec, b: KeyPoseSpec, t: number): KeyPoseSpec {
  return {
    nose: lerpPt(a.nose, b.nose, t),
    leftShoulder: lerpPt(a.leftShoulder, b.leftShoulder, t),
    rightShoulder: lerpPt(a.rightShoulder, b.rightShoulder, t),
    leftElbow: lerpPt(a.leftElbow, b.leftElbow, t),
    rightElbow: lerpPt(a.rightElbow, b.rightElbow, t),
    leftWrist: lerpPt(a.leftWrist, b.leftWrist, t),
    rightWrist: lerpPt(a.rightWrist, b.rightWrist, t),
    leftHip: lerpPt(a.leftHip, b.leftHip, t),
    rightHip: lerpPt(a.rightHip, b.rightHip, t),
    leftKnee: lerpPt(a.leftKnee, b.leftKnee, t),
    rightKnee: lerpPt(a.rightKnee, b.rightKnee, t),
    leftAnkle: lerpPt(a.leftAnkle, b.leftAnkle, t),
    rightAnkle: lerpPt(a.rightAnkle, b.rightAnkle, t),
    visibility: lerp(a.visibility ?? 0.95, b.visibility ?? 0.95, t),
  };
}

function offsetSpec(spec: KeyPoseSpec, dx: number, dy: number): KeyPoseSpec {
  const shift = (p: Pt): Pt => [p[0] + dx, p[1] + dy];
  return {
    nose: shift(spec.nose),
    leftShoulder: shift(spec.leftShoulder),
    rightShoulder: shift(spec.rightShoulder),
    leftElbow: shift(spec.leftElbow),
    rightElbow: shift(spec.rightElbow),
    leftWrist: shift(spec.leftWrist),
    rightWrist: shift(spec.rightWrist),
    leftHip: shift(spec.leftHip),
    rightHip: shift(spec.rightHip),
    leftKnee: shift(spec.leftKnee),
    rightKnee: shift(spec.rightKnee),
    leftAnkle: shift(spec.leftAnkle),
    rightAnkle: shift(spec.rightAnkle),
    visibility: spec.visibility,
  };
}

/**
 * Expands 13 anatomical control joints into a full 33-point MediaPipe Pose landmark array.
 */
function build33Landmarks(spec: KeyPoseSpec): Landmark[] {
  const vis = round4(spec.visibility ?? 0.95);
  const lm = (p: Pt, v = vis): Landmark => ({
    x: round4(p[0]),
    y: round4(p[1]),
    z: 0,
    visibility: round4(v),
  });

  const [nx, ny] = spec.nose;
  const headScale = Math.max(
    0.015,
    Math.hypot(
      (spec.leftShoulder[0] + spec.rightShoulder[0]) / 2 - nx,
      (spec.leftShoulder[1] + spec.rightShoulder[1]) / 2 - ny,
    ) * 0.2,
  );

  const lHandDir: Pt = [
    (spec.leftWrist[0] - spec.leftElbow[0]) * 0.18,
    (spec.leftWrist[1] - spec.leftElbow[1]) * 0.18,
  ];
  const rHandDir: Pt = [
    (spec.rightWrist[0] - spec.rightElbow[0]) * 0.18,
    (spec.rightWrist[1] - spec.rightElbow[1]) * 0.18,
  ];

  const lFootDir: Pt = [
    (spec.leftAnkle[0] - spec.leftKnee[0]) * 0.12,
    (spec.leftAnkle[1] - spec.leftKnee[1]) * 0.12,
  ];
  const rFootDir: Pt = [
    (spec.rightAnkle[0] - spec.rightKnee[0]) * 0.12,
    (spec.rightAnkle[1] - spec.rightKnee[1]) * 0.12,
  ];

  const pts: Landmark[] = new Array(33);
  pts[0] = lm([nx, ny]);
  pts[1] = lm([nx - headScale * 0.4, ny - headScale * 0.4]);
  pts[2] = lm([nx - headScale * 0.7, ny - headScale * 0.4]);
  pts[3] = lm([nx - headScale * 1.0, ny - headScale * 0.4]);
  pts[4] = lm([nx + headScale * 0.4, ny - headScale * 0.4]);
  pts[5] = lm([nx + headScale * 0.7, ny - headScale * 0.4]);
  pts[6] = lm([nx + headScale * 1.0, ny - headScale * 0.4]);
  pts[7] = lm([nx - headScale * 1.3, ny]);
  pts[8] = lm([nx + headScale * 1.3, ny]);
  pts[9] = lm([nx - headScale * 0.5, ny + headScale * 0.6]);
  pts[10] = lm([nx + headScale * 0.5, ny + headScale * 0.6]);

  pts[11] = lm(spec.leftShoulder);
  pts[12] = lm(spec.rightShoulder);
  pts[13] = lm(spec.leftElbow);
  pts[14] = lm(spec.rightElbow);
  pts[15] = lm(spec.leftWrist);
  pts[16] = lm(spec.rightWrist);

  pts[17] = lm([spec.leftWrist[0] + lHandDir[0], spec.leftWrist[1] + lHandDir[1]], vis * 0.9);
  pts[18] = lm([spec.rightWrist[0] + rHandDir[0], spec.rightWrist[1] + rHandDir[1]], vis * 0.9);
  pts[19] = lm([spec.leftWrist[0] + lHandDir[0] * 1.15, spec.leftWrist[1] + lHandDir[1] * 1.15], vis * 0.9);
  pts[20] = lm([spec.rightWrist[0] + rHandDir[0] * 1.15, spec.rightWrist[1] + rHandDir[1] * 1.15], vis * 0.9);
  pts[21] = lm([spec.leftWrist[0] + lHandDir[0] * 0.7, spec.leftWrist[1] + lHandDir[1] * 0.7], vis * 0.9);
  pts[22] = lm([spec.rightWrist[0] + rHandDir[0] * 0.7, spec.rightWrist[1] + rHandDir[1] * 0.7], vis * 0.9);

  pts[23] = lm(spec.leftHip);
  pts[24] = lm(spec.rightHip);
  pts[25] = lm(spec.leftKnee);
  pts[26] = lm(spec.rightKnee);
  pts[27] = lm(spec.leftAnkle);
  pts[28] = lm(spec.rightAnkle);

  pts[29] = lm([spec.leftAnkle[0], spec.leftAnkle[1] + 0.015], vis * 0.9);
  pts[30] = lm([spec.rightAnkle[0], spec.rightAnkle[1] + 0.015], vis * 0.9);
  pts[31] = lm([spec.leftAnkle[0] + lFootDir[0] + 0.02, spec.leftAnkle[1] + lFootDir[1] + 0.015], vis * 0.9);
  pts[32] = lm([spec.rightAnkle[0] + rFootDir[0] + 0.02, spec.rightAnkle[1] + rFootDir[1] + 0.015], vis * 0.9);

  return pts;
}

function standingPose(cx = 0.5, scale = 1): KeyPoseSpec {
  const s = (x: number, y: number): Pt => [cx + x * scale, 0.80 - (0.80 - y) * scale];
  return {
    nose: s(0, 0.17),
    leftShoulder: s(-0.06, 0.25),
    rightShoulder: s(0.06, 0.25),
    leftElbow: s(-0.08, 0.38),
    rightElbow: s(0.08, 0.38),
    leftWrist: s(-0.08, 0.50),
    rightWrist: s(0.08, 0.50),
    leftHip: s(-0.045, 0.46),
    rightHip: s(0.045, 0.46),
    leftKnee: s(-0.045, 0.64),
    rightKnee: s(0.045, 0.64),
    leftAnkle: s(-0.045, 0.80),
    rightAnkle: s(0.045, 0.80),
    visibility: 0.96,
  };
}

function lyingFallPose(hipCx = 0.5, scale = 1): KeyPoseSpec {
  const p = (dx: number, dy: number): Pt => [hipCx + dx * scale, 0.82 + dy * scale];
  // Torso from shoulder-mid (~hipCx - 0.21, 0.79) to hip-mid (hipCx, 0.82):
  // dx = 0.21, dy = 0.03 -> torsoAngle = atan2(0.21, 0.03) ~= 81.9 deg
  return {
    nose: p(-0.27, -0.02),
    leftShoulder: p(-0.21, -0.04),
    rightShoulder: p(-0.20, -0.01),
    leftElbow: p(-0.16, 0.03),
    rightElbow: p(-0.26, 0.03),
    leftWrist: p(-0.11, 0.04),
    rightWrist: p(-0.30, 0.04),
    leftHip: p(-0.01, -0.015),
    rightHip: p(0.01, 0.015),
    leftKnee: p(0.14, -0.01),
    rightKnee: p(0.15, 0.02),
    leftAnkle: p(0.28, 0.0),
    rightAnkle: p(0.29, 0.025),
    visibility: 0.93,
  };
}

function bendingPose(cx = 0.5): KeyPoseSpec {
  // Torso from shoulder-mid (cx+0.10, 0.38) to hip-mid (cx-0.01, 0.50):
  // dx = -0.11, dy = 0.12 -> torsoAngle ~= 42.5 deg (< 55 deg, not low)
  return {
    nose: [cx + 0.14, 0.35],
    leftShoulder: [cx + 0.08, 0.38],
    rightShoulder: [cx + 0.12, 0.38],
    leftElbow: [cx + 0.10, 0.51],
    rightElbow: [cx + 0.13, 0.51],
    leftWrist: [cx + 0.11, 0.64],
    rightWrist: [cx + 0.14, 0.64],
    leftHip: [cx - 0.04, 0.50],
    rightHip: [cx + 0.02, 0.50],
    leftKnee: [cx - 0.02, 0.66],
    rightKnee: [cx + 0.03, 0.66],
    leftAnkle: [cx - 0.04, 0.81],
    rightAnkle: [cx + 0.04, 0.81],
    visibility: 0.95,
  };
}

function sitFloorPose(cx = 0.5): KeyPoseSpec {
  // Torso stays upright (~10 deg): shoulder-mid (cx+0.02, 0.51), hip-mid (cx-0.02, 0.73)
  // Knees near hip level -> posture 'sitting', aspect < 1.2, low = false
  return {
    nose: [cx + 0.02, 0.43],
    leftShoulder: [cx - 0.03, 0.51],
    rightShoulder: [cx + 0.07, 0.51],
    leftElbow: [cx - 0.05, 0.62],
    rightElbow: [cx + 0.09, 0.62],
    leftWrist: [cx + 0.04, 0.70],
    rightWrist: [cx + 0.12, 0.70],
    leftHip: [cx - 0.05, 0.73],
    rightHip: [cx + 0.01, 0.73],
    leftKnee: [cx + 0.08, 0.72],
    rightKnee: [cx + 0.11, 0.74],
    leftAnkle: [cx + 0.18, 0.78],
    rightAnkle: [cx + 0.20, 0.80],
    visibility: 0.94,
  };
}

function helpHoldPose(cx = 0.5): KeyPoseSpec {
  // Both wrists clearly above shoulders (0.25) AND above nose (0.17)
  return {
    nose: [cx, 0.17],
    leftShoulder: [cx - 0.06, 0.25],
    rightShoulder: [cx + 0.06, 0.25],
    leftElbow: [cx - 0.11, 0.16],
    rightElbow: [cx + 0.11, 0.16],
    leftWrist: [cx - 0.09, 0.07],
    rightWrist: [cx + 0.09, 0.07],
    leftHip: [cx - 0.045, 0.46],
    rightHip: [cx + 0.045, 0.46],
    leftKnee: [cx - 0.045, 0.64],
    rightKnee: [cx + 0.045, 0.64],
    leftAnkle: [cx - 0.045, 0.80],
    rightAnkle: [cx + 0.045, 0.80],
    visibility: 0.96,
  };
}

function generateFallFixture(): PoseFrame[] {
  const frames: PoseFrame[] = [];
  const totalFrames = Math.round(8.6 * FPS); // ~8.6 s
  const stand = standingPose(0.5);
  const fallen = lyingFallPose(0.5);

  for (let i = 0; i < totalFrames; i++) {
    const t = Math.round(i * DT_MS);
    let spec: KeyPoseSpec;
    if (t < 2000) {
      const sway = Math.sin(t / 450) * 0.003;
      spec = offsetSpec(stand, sway, 0);
    } else if (t <= 2467) {
      const alpha = easeInOutCubic((t - 2000) / 467);
      spec = lerpSpec(stand, fallen, alpha);
    } else {
      const micro = Math.sin(t / 900) * 0.0004;
      spec = offsetSpec(fallen, micro, 0);
    }
    frames.push({ t, poses: [build33Landmarks(spec)], meanLuma: 128 });
  }
  return frames;
}

function generateBendFixture(): PoseFrame[] {
  const frames: PoseFrame[] = [];
  const totalFrames = Math.round(5.9 * FPS);
  const stand = standingPose(0.5);
  const bend = bendingPose(0.5);

  for (let i = 0; i < totalFrames; i++) {
    const t = Math.round(i * DT_MS);
    let spec: KeyPoseSpec;
    if (t < 2000) {
      spec = offsetSpec(stand, Math.sin(t / 500) * 0.002, 0);
    } else if (t < 2600) {
      spec = lerpSpec(stand, bend, easeInOutCubic((t - 2000) / 600));
    } else if (t < 3800) {
      spec = offsetSpec(bend, Math.sin(t / 600) * 0.002, 0);
    } else if (t < 4400) {
      spec = lerpSpec(bend, stand, easeInOutCubic((t - 3800) / 600));
    } else {
      spec = offsetSpec(stand, Math.sin(t / 500) * 0.002, 0);
    }
    frames.push({ t, poses: [build33Landmarks(spec)], meanLuma: 132 });
  }
  return frames;
}

function generateSitFloorFixture(): PoseFrame[] {
  const frames: PoseFrame[] = [];
  const totalFrames = Math.round(8.6 * FPS);
  const stand = standingPose(0.5);
  const sit = sitFloorPose(0.5);

  for (let i = 0; i < totalFrames; i++) {
    const t = Math.round(i * DT_MS);
    let spec: KeyPoseSpec;
    if (t < 2000) {
      spec = offsetSpec(stand, Math.sin(t / 500) * 0.002, 0);
    } else if (t < 4500) {
      // Slow gentle descent over 2.5 s (low hipVy, upright torso)
      spec = lerpSpec(stand, sit, easeInOutCubic((t - 2000) / 2500));
    } else {
      spec = offsetSpec(sit, Math.sin(t / 700) * 0.002, 0);
    }
    frames.push({ t, poses: [build33Landmarks(spec)], meanLuma: 130 });
  }
  return frames;
}

function generateHelpHoldFixture(): PoseFrame[] {
  const frames: PoseFrame[] = [];
  const totalFrames = Math.round(5.6 * FPS);
  const stand = standingPose(0.5);
  const help = helpHoldPose(0.5);

  for (let i = 0; i < totalFrames; i++) {
    const t = Math.round(i * DT_MS);
    let spec: KeyPoseSpec;
    if (t < 900) {
      spec = stand;
    } else if (t < 1050) {
      spec = lerpSpec(stand, help, (t - 900) / 150);
    } else if (t <= 5050) {
      spec = offsetSpec(help, Math.sin(t / 500) * 0.002, 0);
    } else if (t < 5250) {
      spec = lerpSpec(help, stand, (t - 5050) / 200);
    } else {
      spec = stand;
    }
    frames.push({ t, poses: [build33Landmarks(spec)], meanLuma: 135 });
  }
  return frames;
}

function generateTwoPeopleFixture(): PoseFrame[] {
  const frames: PoseFrame[] = [];
  const totalFrames = Math.round(8.6 * FPS);

  // Person A on left (x ~ 0.30, scaled slightly so horizontal spread stays inside [0.05, 0.56])
  const standA = standingPose(0.30, 0.92);
  const fallenA = lyingFallPose(0.30, 0.85);

  // Person B on right (x ~ 0.78 -> 0.74), stays upright the entire clip
  const standBStart = standingPose(0.78, 0.95);
  const standBEnd = standingPose(0.74, 0.95);

  for (let i = 0; i < totalFrames; i++) {
    const t = Math.round(i * DT_MS);

    let specA: KeyPoseSpec;
    if (t < 2000) {
      specA = offsetSpec(standA, Math.sin(t / 450) * 0.002, 0);
    } else if (t <= 2467) {
      specA = lerpSpec(standA, fallenA, easeInOutCubic((t - 2000) / 467));
    } else {
      specA = offsetSpec(fallenA, Math.sin(t / 900) * 0.0004, 0);
    }

    let specB: KeyPoseSpec;
    if (t < 3500) {
      specB = offsetSpec(standBStart, Math.sin(t / 520) * 0.002, 0);
    } else if (t < 4500) {
      specB = lerpSpec(standBStart, standBEnd, easeInOutCubic((t - 3500) / 1000));
    } else {
      specB = offsetSpec(standBEnd, Math.sin(t / 520) * 0.002, 0);
    }

    frames.push({
      t,
      poses: [build33Landmarks(specA), build33Landmarks(specB)],
      meanLuma: 126,
    });
  }
  return frames;
}

const GENERATORS: Record<string, () => PoseFrame[]> = {
  fall: generateFallFixture,
  bend: generateBendFixture,
  sit_floor: generateSitFloorFixture,
  help_hold: generateHelpHoldFixture,
  two_people: generateTwoPeopleFixture,
};

function writeSyntheticFixtures(onlyClip?: string): void {
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  const keys = onlyClip ? [onlyClip] : Object.keys(GENERATORS);

  for (const key of keys) {
    const gen = GENERATORS[key];
    if (!gen) {
      console.error(`Unknown fixture "${key}". Available: ${Object.keys(GENERATORS).join(', ')}`);
      process.exitCode = 1;
      return;
    }
    const frames = gen();
    const outPath = path.join(FIXTURES_DIR, `${key}.json`);
    fs.writeFileSync(outPath, JSON.stringify(frames, null, 2) + '\n', 'utf8');
    console.log(`Wrote ${frames.length} frames -> ${path.relative(ROOT_DIR, outPath)}`);
  }
}

function findDemoVideo(clipName: string): string | null {
  for (const ext of ['.webm', '.mp4']) {
    const candidate = path.join(DEMOS_DIR, `${clipName}${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const useSynthetic = args.includes('--synthetic');
  const clipArg = args.find((a) => !a.startsWith('--'));

  if (useSynthetic) {
    writeSyntheticFixtures(clipArg);
    return;
  }

  const targetClips = clipArg ? [clipArg] : Object.keys(GENERATORS);
  const missingVideos = targetClips.filter((c) => !findDemoVideo(c));

  if (missingVideos.length > 0) {
    console.log(
      `Demo video files not found in public/demos/ for [${missingVideos.join(', ')}].`,
    );
    console.log('Generating deterministic 33-point baseline fixtures instead (--synthetic)...');
    writeSyntheticFixtures(clipArg);
    return;
  }

  // Real video recording path: requires a browser environment with MediaPipe WebGL/WASM.
  // Developers with Playwright installed can extract landmarks from public/demos/*.mp4 directly.
  console.log(
    `Found demo videos in public/demos/ for [${targetClips.join(', ')}].\n` +
      'To record real MediaPipe landmarks from video files:\n' +
      '  1. Start dev server: npm run dev\n' +
      '  2. Open /try with ?recordFixture=<clipName> or run with Playwright against /mediapipe/pose_landmarker_lite.task.\n' +
      '  3. Or run `npx tsx scripts/record-fixtures.ts --synthetic` to regenerate deterministic baseline fixtures.',
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
