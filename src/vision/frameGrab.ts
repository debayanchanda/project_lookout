/**
 * On-demand JPEG frame capture (512 px long side, quality 0.7) and in-memory 3-frame ring buffer.
 * Enforces Privacy Mode strictly: throws PrivacyModeError and clears buffer immediately (§5.5).
 */
import type { PrivacyController } from '@/types/app';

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
}

export interface GrabbedFrame {
  base64: string;
  bytes: number;
}

export interface BufferedFrame extends GrabbedFrame {
  /** Monotonic capture timestamp in ms. */
  t: number;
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
  const { width, height } = computeTargetDimensions(srcW, srcH, longSide);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context is unavailable for frame capture.');
  }

  ctx.drawImage(video, 0, 0, width, height);

  let base64: string;
  if (typeof canvas.toBlob === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b), 'image/jpeg', quality);
      } catch {
        resolve(null);
      }
    });
    if (blob) {
      base64 = await blobToBase64(blob);
    } else {
      base64 = stripDataUrlPrefix(canvas.toDataURL('image/jpeg', quality));
    }
  } else {
    base64 = stripDataUrlPrefix(canvas.toDataURL('image/jpeg', quality));
  }

  // Release backing store immediately
  canvas.width = 0;
  canvas.height = 0;

  if (opts?.privacy?.active()) {
    throw new PrivacyModeError();
  }

  const bytes = Math.floor((base64.length * 3) / 4);
  return { base64, bytes };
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
