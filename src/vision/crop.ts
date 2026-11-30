/**
 * Person-centric framing for AI image requests.
 *
 * A whole-room 512 px frame leaves a person only ~60–150 px tall, which is too small
 * for an on-device vision model to judge activity, and gives no way to say *which*
 * person a question is about. These helpers compute a padded crop around a target's
 * pose bounding box (optionally the union over several frames so a fall stays in
 * view) and render that crop with an outline around the target.
 *
 * All rectangles are normalized 0..1 image coordinates.
 */
import type { BoundingBox } from '@/types/app';

export interface NormRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What an AI image request should focus on. */
export interface FrameFocus {
  /** Region of the source image to keep. */
  rect: NormRect;
  /** Target person's box (source-normalized) to outline inside the crop. */
  outline?: NormRect;
  trackId?: string;
}

export interface FocusOptions {
  /** Padding added on every side, as a fraction of the box's larger side. Default 0.35. */
  pad?: number;
  /** Minimum crop side as a fraction of the image's matching side. Default 0.3. */
  minSide?: number;
  /** Output aspect (w/h in source pixels) to expand toward, e.g. 4/3. Optional. */
  aspect?: number;
  /** Source image aspect (width / height). Needed for `aspect`. Default 16/9. */
  imageAspect?: number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function bboxToRect(b: BoundingBox): NormRect {
  const minX = clamp01(Math.min(b.minX, b.maxX));
  const minY = clamp01(Math.min(b.minY, b.maxY));
  const maxX = clamp01(Math.max(b.minX, b.maxX));
  const maxY = clamp01(Math.max(b.minY, b.maxY));
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function unionRects(rects: NormRect[]): NormRect | null {
  const valid = rects.filter(r => Number.isFinite(r.x + r.y + r.w + r.h) && r.w >= 0 && r.h >= 0);
  if (valid.length === 0) return null;
  const minX = Math.min(...valid.map(r => r.x));
  const minY = Math.min(...valid.map(r => r.y));
  const maxX = Math.max(...valid.map(r => r.x + r.w));
  const maxY = Math.max(...valid.map(r => r.y + r.h));
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Grows `[start, start+len]` to at least `minLen`, keeping it centered and inside 0..1. */
function growSpan(start: number, len: number, minLen: number): [number, number] {
  const target = Math.min(1, Math.max(len, minLen));
  const center = start + len / 2;
  let s = center - target / 2;
  s = Math.max(0, Math.min(1 - target, s));
  return [s, target];
}

/**
 * Computes a padded crop rectangle around one or more target boxes.
 * Returns null when no usable box is given.
 */
export function focusRect(boxes: NormRect[], opts: FocusOptions = {}): NormRect | null {
  const u = unionRects(boxes);
  if (!u) return null;
  const pad = opts.pad ?? 0.35;
  const minSide = opts.minSide ?? 0.3;
  const imageAspect = opts.imageAspect ?? 16 / 9;

  // Pad in pixel-equivalent units so a tall standing person gets side room too.
  const padPx = Math.max(u.w * imageAspect, u.h) * pad;
  let w = u.w + (2 * padPx) / imageAspect;
  let h = u.h + 2 * padPx;

  if (opts.aspect) {
    // Compare in source pixels: width px = w * imageAspect, height px = h.
    const cur = (w * imageAspect) / h;
    if (cur < opts.aspect) w = (h * opts.aspect) / imageAspect;
    else h = (w * imageAspect) / opts.aspect;
  }

  const [x, ww] = growSpan(u.x + u.w / 2 - w / 2, w, minSide);
  const [y, hh] = growSpan(u.y + u.h / 2 - h / 2, h, minSide);
  return { x: clamp01(x), y: clamp01(y), w: Math.min(ww, 1), h: Math.min(hh, 1) };
}

/** True when `outer` fully contains `inner` (with a small tolerance). */
export function rectContains(outer: NormRect, inner: NormRect, eps = 1e-6): boolean {
  return inner.x >= outer.x - eps && inner.y >= outer.y - eps &&
    inner.x + inner.w <= outer.x + outer.w + eps && inner.y + inner.h <= outer.y + outer.h + eps;
}

/** Builds a FrameFocus for a target from its recent boxes (oldest..newest). */
export function focusForTarget(
  boxes: BoundingBox[],
  opts: FocusOptions & { trackId?: string } = {},
): FrameFocus | undefined {
  const rects = boxes.map(bboxToRect).filter(r => r.w > 0 && r.h > 0);
  const rect = focusRect(rects, opts);
  if (!rect) return undefined;
  const latest = rects[rects.length - 1];
  return { rect, outline: latest, ...(opts.trackId ? { trackId: opts.trackId } : {}) };
}

/** Pixel geometry for drawing a focus crop from a `srcW x srcH` source into `longSide` output. */
export function cropGeometry(
  srcW: number,
  srcH: number,
  focus: FrameFocus,
  longSide: number,
): { sx: number; sy: number; sw: number; sh: number; width: number; height: number;
  outline?: { x: number; y: number; w: number; h: number } } {
  const sx = Math.round(focus.rect.x * srcW);
  const sy = Math.round(focus.rect.y * srcH);
  const sw = Math.max(1, Math.round(focus.rect.w * srcW));
  const sh = Math.max(1, Math.round(focus.rect.h * srcH));
  const scale = longSide / Math.max(sw, sh);
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));
  let outline: { x: number; y: number; w: number; h: number } | undefined;
  if (focus.outline) {
    outline = {
      x: (focus.outline.x * srcW - sx) * scale,
      y: (focus.outline.y * srcH - sy) * scale,
      w: focus.outline.w * srcW * scale,
      h: focus.outline.h * srcH * scale,
    };
  }
  return { sx, sy, sw, sh, width, height, outline };
}

/** Text appended to AI prompts when images are focus crops. */
export const FOCUS_PROMPT_NOTE =
  'Images are cropped around the target person, who is outlined with a green box. Judge only the outlined person.';
