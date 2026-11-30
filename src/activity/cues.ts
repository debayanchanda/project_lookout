/**
 * Per-frame hand and object cues from pose landmarks (+ optional detected objects).
 * Distances are scaled by shoulder width so they hold at any distance from the camera.
 */
import type { Landmark } from '@/types/app';
import type { DetectedObject } from './types';

const VIS = 0.5;
const LM = {
  NOSE: 0, LEFT_EAR: 7, RIGHT_EAR: 8, MOUTH_L: 9, MOUTH_R: 10,
  L_SHOULDER: 11, R_SHOULDER: 12, L_WRIST: 15, R_WRIST: 16, L_INDEX: 19, R_INDEX: 20,
  L_HIP: 23, R_HIP: 24,
} as const;

/** Objects that suggest eating or drinking when held near the mouth. */
export const FOOD_DRINK = new Set([
  'cup', 'bottle', 'wine glass', 'fork', 'knife', 'spoon', 'bowl',
  'sandwich', 'banana', 'apple', 'orange', 'pizza', 'donut', 'cake', 'hot dog', 'carrot', 'broccoli',
]);
export const PHONE = 'cell phone';
export const BOOK = 'book';
export const COMPUTER = new Set(['laptop', 'keyboard', 'mouse']);
export const SCREEN = new Set(['tv']);

export interface FrameCues {
  /** Shoulder width used as the distance unit (0 when shoulders are not seen). */
  unit: number;
  handNearMouth: boolean;
  handAtEar: boolean;
  /** Both hands together in front of the chest (holding something). */
  handsTogetherFront: boolean;
  /** Labels of detected objects touching a hand. */
  held: string[];
  /** Labels of screens anywhere in view. */
  screens: string[];
  /** Labels of computer equipment the hands are on. */
  computerAtHands: string[];
}

const ok = (l: Landmark | undefined): l is Landmark =>
  l !== undefined && l.visibility >= VIS && l.x >= -0.02 && l.x <= 1.02 && l.y >= -0.02 && l.y <= 1.02;

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

function mid(a: Landmark | undefined, b: Landmark | undefined): { x: number; y: number } | null {
  if (ok(a) && ok(b)) return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (ok(a)) return a;
  if (ok(b)) return b;
  return null;
}

function nearBox(p: { x: number; y: number }, o: DetectedObject, margin: number): boolean {
  return p.x >= o.box.x - margin && p.x <= o.box.x + o.box.w + margin &&
    p.y >= o.box.y - margin && p.y <= o.box.y + o.box.h + margin;
}

export function frameCues(landmarks: Landmark[], objects: DetectedObject[] = []): FrameCues {
  const ls = landmarks[LM.L_SHOULDER];
  const rs = landmarks[LM.R_SHOULDER];
  const unit = ok(ls) && ok(rs) ? Math.max(0.02, dist(ls, rs)) : 0;
  const empty: FrameCues = {
    unit, handNearMouth: false, handAtEar: false, handsTogetherFront: false,
    held: [], screens: objects.filter(o => SCREEN.has(o.label)).map(o => o.label), computerAtHands: [],
  };
  if (!unit) return empty;

  // Hand points: wrist and index fingertip on each side.
  const hands = [
    [landmarks[LM.L_WRIST], landmarks[LM.L_INDEX]],
    [landmarks[LM.R_WRIST], landmarks[LM.R_INDEX]],
  ].map(pts => pts.filter(ok)).filter(pts => pts.length > 0);
  const handPts = hands.flat();

  const mouth = mid(landmarks[LM.MOUTH_L], landmarks[LM.MOUTH_R]) ?? (ok(landmarks[LM.NOSE]) ? landmarks[LM.NOSE] : null);
  const ears = [landmarks[LM.LEFT_EAR], landmarks[LM.RIGHT_EAR]].filter(ok);

  // Each hand counts toward whichever of mouth / ear it is closer to, never both.
  let handNearMouth = false;
  let handAtEar = false;
  for (const pts of hands) {
    // Judge the hand by its centre (wrist + fingertip), not its nearest point: a cup
    // held at the mouth can put a fingertip by the cheek.
    const c = { x: pts.reduce((n, p) => n + p.x, 0) / pts.length, y: pts.reduce((n, p) => n + p.y, 0) / pts.length };
    const dMouth = mouth ? dist(c, mouth) : Infinity;
    const dEar = ears.length ? Math.min(...ears.map(e => dist(c, e))) : Infinity;
    if (dMouth < 0.75 * unit && dMouth <= dEar) handNearMouth = true;
    else if (dEar < 0.55 * unit && dEar < dMouth) handAtEar = true;
  }

  const lw = landmarks[LM.L_WRIST];
  const rw = landmarks[LM.R_WRIST];
  const shoulderY = (ls!.y + rs!.y) / 2;
  const hips = mid(landmarks[LM.L_HIP], landmarks[LM.R_HIP]);
  const lowerLimit = hips ? hips.y + 0.3 * unit : shoulderY + 3 * unit;
  const centerX = (ls!.x + rs!.x) / 2;
  const handsTogetherFront = ok(lw) && ok(rw) && dist(lw, rw) < 0.9 * unit &&
    lw.y > shoulderY + 0.3 * unit && rw.y > shoulderY + 0.3 * unit &&
    lw.y < lowerLimit && rw.y < lowerLimit &&
    Math.abs((lw.x + rw.x) / 2 - centerX) < 1.2 * unit;

  const margin = 0.35 * unit;
  const held = [...new Set(objects.filter(o => !SCREEN.has(o.label) && !COMPUTER.has(o.label) &&
    handPts.some(p => nearBox(p, o, margin))).map(o => o.label))];
  const computerAtHands = [...new Set(objects.filter(o => COMPUTER.has(o.label) &&
    handPts.some(p => nearBox(p, o, margin))).map(o => o.label))];

  return { ...empty, handNearMouth, handAtEar, handsTogetherFront, held, computerAtHands };
}
