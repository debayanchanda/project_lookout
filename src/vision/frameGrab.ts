/**
 * On-demand JPEG frame capture (512 px long side, quality 0.7) and in-memory 3-frame ring buffer.
 * Enforces Privacy Mode strictly: throws PrivacyModeError and clears buffer immediately (§5.5).
 */
import type { BoundingBox, PrivacyController } from '@/types/app';
import { cropGeometry, type FrameFocus } from './crop';

export class PrivacyModeError extends Error {
  constructor(message = 'Frame capture refused: Privacy Mode is active.') {
    super(message);
    this.name = 'PrivacyModeError';
  }
}

export interface GrabFrameOptions {
  longSide?: number;
  quality?: number;
  privacy?: PrivacyController;
  /** Crop to this region (and outline the target) instead of sending the whole room. */
  focus?: FrameFocus;
}

export interface GrabbedFrame {
  base64: string;
  bytes: number;
  /** Set when the image is a focus crop rather than the full scene. */
  focus?: FrameFocus;
}

export interface BufferedFrame extends GrabbedFrame {
  /** Monotonic capture timestamp in ms. */
  t: number;
  /** Pose boxes of visible tracks at capture time (normalized), keyed by track id. */
  boxes?: Record<string, BoundingBox>;
}

const OUTLINE_COLOR = '#22c55e';

function drawOutline(
  ctx: CanvasRenderingContext2D,
  outline: { x: number; y: number; w: number; h: number } | undefined,
  width: number,
  height: number,
): void {
  if (!outline) return;
  const lw = Math.max(2, Math.round(Math.max(width, height) / 160));
  ctx.strokeStyle = OUTLINE_COLOR;
  ctx.lineWidth = lw;
  const x = Math.max(lw / 2, outline.x);
  const y = Math.max(lw / 2, outline.y);
  const w = Math.min(width - lw / 2, outline.x + outline.w) - x;
  const h = Math.min(height - lw / 2, outline.y + outline.h) - y;
  if (w > 0 && h > 0) ctx.strokeRect(x, y, w, h);
}

async function canvasToBase64(canvas: HTMLCanvasElement, quality: number): Promise<string> {
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b), 'image/jpeg', quality);
      } catch {
        resolve(null);
      }
    });
    if (blob) return blobToBase64(blob);
  }
  return stripDataUrlPrefix(canvas.toDataURL('image/jpeg', quality));
}

/**
 * Crops an already-encoded JPEG (e.g. a buffered history frame) to `focus`.
 * Returns null where image decoding is unavailable (tests, old browsers).
 */
export async function cropEncodedFrame(
  base64: string,
  focus: FrameFocus,
  opts?: { longSide?: number; quality?: number },
): Promise<GrabbedFrame | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    try {
      const geo = cropGeometry(bitmap.width, bitmap.height, focus, opts?.longSide ?? 512);
      const canvas = document.createElement('canvas');
      canvas.width = geo.width;
      canvas.height = geo.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, geo.sx, geo.sy, geo.sw, geo.sh, 0, 0, geo.width, geo.height);
      drawOutline(ctx, geo.outline, geo.width, geo.height);
      const out = await canvasToBase64(canvas, opts?.quality ?? 0.75);
      canvas.width = 0;
      canvas.height = 0;
      return { base64: out, bytes: Math.floor((out.length * 3) / 4), focus };
    } finally {
      bitmap.close?.();
    }
  } catch {
    return null;
  }
}

function stripDataUrlPrefix(dataUrl: string): string {
  const commaIdx = dataUrl.indexOf(',');
  return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          resolve(stripDataUrlPrefix(reader.result));
        } else {
          reject(new Error('Failed to read JPEG blob as data URL.'));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
      reader.readAsDataURL(blob);
      return;
    }

    blob
      .arrayBuffer()
      .then((buf) => {
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        resolve(btoa(binary));
      })
      .catch(reject);
  });
}

function computeTargetDimensions(
  srcW: number,
  srcH: number,
  longSide: number,
): { width: number; height: number } {
  const maxDim = Math.max(srcW, srcH);
  if (maxDim <= longSide) {
    return { width: Math.max(1, Math.round(srcW)), height: Math.max(1, Math.round(srcH)) };
  }
  const scale = longSide / maxDim;
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
  };
}

/**
 * Captures the current video frame scaled to `longSide` (default 512 px) as JPEG (default quality 0.7).
 * Throws PrivacyModeError immediately if Privacy Mode is active.
 */
export async function grabFrame(
  video: HTMLVideoElement,
  opts?: GrabFrameOptions,
): Promise<GrabbedFrame> {
  if (opts?.privacy?.active()) {
    throw new PrivacyModeError();
  }

  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  if (!srcW || !srcH) {
    throw new Error('Video element has no frame dimensions yet.');
  }

  const longSide = opts?.longSide ?? 512;
  const quality = opts?.quality ?? 0.7;
  const focus = opts?.focus;
  const geo = focus ? cropGeometry(srcW, srcH, focus, longSide) : null;
  const { width, height } = geo ?? computeTargetDimensions(srcW, srcH, longSide);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context is unavailable for frame capture.');
  }

  if (geo) {
    ctx.drawImage(video, geo.sx, geo.sy, geo.sw, geo.sh, 0, 0, width, height);
    drawOutline(ctx, geo.outline, width, height);
  } else {
    ctx.drawImage(video, 0, 0, width, height);
  }

  const base64 = await canvasToBase64(canvas, quality);

  // Release backing store immediately
  canvas.width = 0;
  canvas.height = 0;

  if (opts?.privacy?.active()) {
    throw new PrivacyModeError();
  }

  const bytes = Math.floor((base64.length * 3) / 4);
  return focus ? { base64, bytes, focus } : { base64, bytes };
}

/**
 * In-memory ring buffer retaining up to 3 captured frames spaced ~1.8–2 s apart.
 * Automatically clears and refuses capture/reads when Privacy Mode is active.
 */
export class FrameRingBuffer {
  private frames: BufferedFrame[] = [];
  private readonly maxFrames: number;
  private readonly minIntervalMs: number;
  private privacy?: PrivacyController;

  constructor(opts?: {
    maxFrames?: number;
    minIntervalMs?: number;
    privacy?: PrivacyController;
  }) {
    this.maxFrames = opts?.maxFrames ?? 3;
    this.minIntervalMs = opts?.minIntervalMs ?? 1800;
    this.privacy = opts?.privacy;
  }

  setPrivacyController(privacy: PrivacyController | undefined): void {
    this.privacy = privacy;
    if (this.privacy?.active()) {
      this.clear();
    }
  }

  /** Pushes an already-grabbed frame if spacing & privacy rules permit. */
  push(frame: BufferedFrame): boolean {
    if (this.privacy?.active()) {
      this.clear();
      return false;
    }
    const last = this.frames[this.frames.length - 1];
    if (last && frame.t - last.t < this.minIntervalMs) {
      return false;
    }
    this.frames.push(frame);
    this.frames = this.frames.filter(f => frame.t - f.t <= 120_000);
    while (this.frames.length > this.maxFrames) {
      this.frames.shift();
    }
    return true;
  }

  /** Grabs a frame from `video` if at least `minIntervalMs` elapsed since last capture. */
  async capture(
    video: HTMLVideoElement,
    t: number,
    opts?: { longSide?: number; quality?: number },
  ): Promise<boolean> {
    if (this.privacy?.active()) {
      this.clear();
      return false;
    }
    const last = this.frames[this.frames.length - 1];
    if (last && t - last.t < this.minIntervalMs) {
      return false;
    }
    const grabbed = await grabFrame(video, {
      ...opts,
      privacy: this.privacy,
    });
    return this.push({ ...grabbed, t });
  }

  getFrames(): BufferedFrame[] {
    if (this.privacy?.active()) {
      this.clear();
      return [];
    }
    return this.frames.map((f) => ({ ...f }));
  }

  getBase64Frames(): string[] {
    return this.getFrames().map((f) => f.base64);
  }

  size(): number {
    if (this.privacy?.active()) {
      this.clear();
      return 0;
    }
    return this.frames.length;
  }

  clear(): void {
    this.frames = [];
  }
}
