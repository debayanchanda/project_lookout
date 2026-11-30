/**
 * Tier 1 MediaPipe PoseLandmarker runner.
 * Runs fully on-device via self-hosted WASM + lite model (/mediapipe/).
 * Adaptive FPS (15 -> 10 when inference > 60 ms), CPU inference (validated on prone-person footage),
 * monotonic performance.now() timing, and periodic 32x18 luma sampling (§5.1).
 */
import {
  FilesetResolver,
  PoseLandmarker,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import type { Landmark, PoseFrame } from '@/types/app';

export const MEDIAPIPE_WASM_PATH = '/mediapipe/wasm';
export const POSE_MODEL_LITE_PATH = '/mediapipe/pose_landmarker_lite.task';
export const POSE_MODEL_RECOVERY_PATH = '/mediapipe/pose_landmarker_full.task';

type WasmFileset = Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;

let cachedFileset: WasmFileset | null = null;
let cachedModelBytes: Uint8Array | null = null;
let preloadInFlight: Promise<void> | null = null;

async function fetchModelBytes(onProgress?: (pct: number) => void): Promise<Uint8Array> {
  if (cachedModelBytes) {
    onProgress?.(70);
    return cachedModelBytes;
  }

  const res = await fetch(POSE_MODEL_LITE_PATH);
  if (!res.ok) {
    throw new Error(`Failed to load pose model (${res.status}) from ${POSE_MODEL_LITE_PATH}`);
  }

  const contentLengthHeader = res.headers.get('content-length');
  const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : 0;

  if (res.body && typeof res.body.getReader === 'function' && totalBytes > 0) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        const pct = Math.min(70, 10 + Math.round((received / totalBytes) * 60));
        onProgress?.(pct);
      }
    }

    const merged = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    cachedModelBytes = merged;
    onProgress?.(70);
    return merged;
  }

  const buffer = await res.arrayBuffer();
  cachedModelBytes = new Uint8Array(buffer);
  onProgress?.(70);
  return cachedModelBytes;
}

async function ensureFileset(): Promise<WasmFileset> {
  if (!cachedFileset) {
    cachedFileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_PATH);
  }
  return cachedFileset;
}

async function createCpuLandmarker(opts: {
  numPoses: number;
  minConfidence: number;
}): Promise<{ landmarker: PoseLandmarker; delegate: 'GPU' | 'CPU' }> {
  const fileset = await ensureFileset();
  const buildBaseOptions = (delegate: 'GPU' | 'CPU') =>
    cachedModelBytes
      ? {
          // Pass a fresh copy because MediaPipe WASM may detach/transfer the buffer.
          modelAssetBuffer: new Uint8Array(cachedModelBytes),
          delegate,
        }
      : {
          modelAssetPath: POSE_MODEL_LITE_PATH,
          delegate,
        };

  const common = {
    runningMode: 'VIDEO' as const,
    numPoses: opts.numPoses,
    minPoseDetectionConfidence: opts.minConfidence,
    minPosePresenceConfidence: opts.minConfidence,
    minTrackingConfidence: opts.minConfidence,
  };

  // The WebGL delegate silently dropped all 90 prone-person frames in our browser
  // regression clip; WASM CPU recovered 86/90 with the identical model and inputs.
  // Successful GPU initialization therefore does not establish usable tracking.
  const landmarker = await PoseLandmarker.createFromOptions(fileset, {
    ...common,
    baseOptions: buildBaseOptions('CPU'),
  });
  return { landmarker, delegate: 'CPU' };
}

/**
 * Preloads the self-hosted MediaPipe pose model and WASM fileset, reporting honest progress (0-100).
 * Safe to call repeatedly; concurrent calls share the same preload promise.
 */
export async function preloadPoseModel(
  onProgress?: (pct: number) => void,
): Promise<void> {
  if (cachedFileset && cachedModelBytes) {
    onProgress?.(100);
    return;
  }

  if (preloadInFlight) {
    await preloadInFlight;
    onProgress?.(100);
    return;
  }

  preloadInFlight = (async () => {
    onProgress?.(5);
    await fetchModelBytes(onProgress);
    onProgress?.(75);
    await ensureFileset();
    onProgress?.(88);

    // Warm up and immediately close a temporary instance so WASM compilation finishes
    // without retaining an idle WebGL context.
    const { landmarker } = await createCpuLandmarker({
      numPoses: 4,
      minConfidence: 0.5,
    });
    try {
      landmarker.close();
    } catch {
      // ignore close error
    }
    onProgress?.(100);
  })();

  try {
    await preloadInFlight;
  } finally {
    preloadInFlight = null;
  }
}

function mapLandmarks(rawPoses: NormalizedLandmark[][] | undefined): Landmark[][] {
  if (!rawPoses || rawPoses.length === 0) return [];
  return rawPoses.map((pose) =>
    pose.map((lm) => ({
      x: lm.x,
      y: lm.y,
      z: lm.z,
      visibility: lm.visibility ?? 1,
    })),
  );
}

function sampleFrameLuma(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D | null,
): number | undefined {
  if (!ctx) return undefined;
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    const pixels = canvas.width * canvas.height;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    return pixels > 0 ? sum / pixels : undefined;
  } catch {
    // Safely catch SecurityError on tainted cross-origin canvases or unsupported contexts.
    return undefined;
  }
}

export interface PoseRunnerOptions {
  numPoses?: number;
  targetFps?: number;
  minConfidence?: number;
  useVideoFrameCallback?: boolean;
}

export interface PoseRunnerHandle {
  stop(): void;
  fps(): number;
  isRunning(): boolean;
}

/**
 * Starts continuous on-device PoseLandmarker inference on a <video> element.
 */
export async function createPoseRunner(
  video: HTMLVideoElement,
  opts: PoseRunnerOptions,
  onFrame: (frame: PoseFrame) => void,
): Promise<PoseRunnerHandle> {
  const numPoses = opts.numPoses ?? 4;
  const baseTargetFps = Math.max(1, opts.targetFps ?? 15);
  const minConfidence = opts.minConfidence ?? 0.5;

  const { landmarker } = await createCpuLandmarker({
    numPoses,
    minConfidence,
  });

  const useRvfc =
    opts.useVideoFrameCallback !== false &&
    typeof video.requestVideoFrameCallback === 'function' &&
    typeof video.cancelVideoFrameCallback === 'function';

  // Tiny scratch canvas for rough frame luma (every 15 frames)
  const lumaCanvas =
    typeof document !== 'undefined' ? document.createElement('canvas') : null;
  let lumaCtx: CanvasRenderingContext2D | null = null;
  if (lumaCanvas) {
    lumaCanvas.width = 32;
    lumaCanvas.height = 18;
    try {
      lumaCtx = lumaCanvas.getContext('2d', { willReadFrequently: true });
    } catch {
      lumaCtx = null;
    }
  }

  let running = true;
  let rafHandle: number | null = null;
  let rvfcHandle: number | null = null;
  let effectiveFps = baseTargetFps;
  let smoothedProcMs = 0;
  let lastProcessedAt = -Infinity;
  let lastDetectTs = 0;
  let processedCount = 0;
  let previousVideoTime = -1;
  let lastPersonAt = -Infinity;
  let lastRecoveryAt = -Infinity;
  /** Last time the rotated detector found someone the upright detector missed. */
  let lastRecoverySuccessAt = -Infinity;
  let recovery: PoseLandmarker | null = null;
  let recoveryLoading = false;
  let recoveryFailed = false;
  let recoveryRotation = 1;
  const recoveryCanvas =
    typeof document !== 'undefined' ? document.createElement('canvas') : null;
  const prepareRecovery = () => {
    if (recovery || recoveryLoading || recoveryFailed) return;
    recoveryLoading = true;
    void ensureFileset().then(fileset => PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: POSE_MODEL_RECOVERY_PATH, delegate: 'CPU' },
      runningMode: 'IMAGE', numPoses, minPoseDetectionConfidence: minConfidence,
      minPosePresenceConfidence: minConfidence,
    })).then(model => { if (running) recovery = model; else model.close(); })
      .catch(() => { recoveryFailed = true; })
      .finally(() => { recoveryLoading = false; });
  };
  let lastMeanLuma: number | undefined;
  const recentFrameTimes: number[] = [];

  const scheduleNext = () => {
    if (!running) return;
    if (useRvfc) {
      rvfcHandle = video.requestVideoFrameCallback(() => {
        rvfcHandle = null;
        tick();
      });
    } else if (typeof requestAnimationFrame === 'function') {
      rafHandle = requestAnimationFrame(() => {
        rafHandle = null;
        tick();
      });
    }
  };

  const tick = () => {
    if (!running) return;

    const now = performance.now();
    const minIntervalMs = 1000 / effectiveFps;

    if (
      now - lastProcessedAt >= minIntervalMs &&
      video.readyState >= 2 &&
      !video.paused && !video.ended && video.currentTime !== previousVideoTime &&
      video.videoWidth > 0 &&
      video.videoHeight > 0
    ) {
      lastProcessedAt = now;
      previousVideoTime = video.currentTime;
      const detectTs = Math.max(lastDetectTs + 1, Math.round(now));
      lastDetectTs = detectTs;

      const t0 = performance.now();
      let poses: Landmark[][] = [];
      try {
        const result = landmarker.detectForVideo(video, detectTs);
        poses = mapLandmarks(result.landmarks);
        if (poses.length > 0) {
          lastPersonAt = now;
        } else if (now - lastPersonAt < 15_000) {
          // A sideways person can be missed by the upright detector. Re-detect
          // independently with rotated pixels; never draw the old skeleton as live.
          prepareRecovery();
          // While recovery keeps finding the person (e.g. lying on the floor after a fall),
          // run it every frame; otherwise probe twice a second.
          const recoveryLive = now - lastRecoverySuccessAt < 2000;
          if (recovery && recoveryCanvas && (recoveryLive || now - lastRecoveryAt >= 500)) {
            lastRecoveryAt = now;
            const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
            const w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale);
            recoveryCanvas.width = h; recoveryCanvas.height = w;
            const ctx = recoveryCanvas.getContext('2d');
            if (ctx) {
              const clockwise = recoveryRotation > 0;
              ctx.translate(h / 2, w / 2); ctx.rotate(recoveryRotation * Math.PI / 2);
              ctx.drawImage(video, -w / 2, -h / 2, w, h);
              poses = mapLandmarks(recovery.detect(recoveryCanvas).landmarks).map(pose => pose.map(lm => ({
                ...lm, x: clockwise ? lm.y : 1 - lm.y, y: clockwise ? 1 - lm.x : lm.x,
              })));
              if (poses.length) {
                lastPersonAt = now;
                lastRecoverySuccessAt = now;
              } else {
                // Keep a rotation that works; try the other one only after a miss.
                recoveryRotation *= -1;
              }
            }
          }
        }
      } catch {
        // Skip single-frame transient MediaPipe error without crashing the loop.
        scheduleNext();
        return;
      }
      const procMs = performance.now() - t0;

      // Adaptive FPS: drop to 10 fps if processing time > 60 ms; recover when < 40 ms
      smoothedProcMs =
        smoothedProcMs === 0 ? procMs : smoothedProcMs * 0.7 + procMs * 0.3;
      if (smoothedProcMs > 60) {
        effectiveFps = Math.min(baseTargetFps, 10);
      } else if (smoothedProcMs < 40) {
        effectiveFps = baseTargetFps;
      }

      if (lumaCanvas && processedCount % 15 === 0) {
        const sampled = sampleFrameLuma(video, lumaCanvas, lumaCtx);
        if (sampled !== undefined) {
          lastMeanLuma = sampled;
        }
      }
      processedCount++;

      // Track FPS over rolling 2 s window
      recentFrameTimes.push(now);
      const cutoff = now - 2000;
      while (recentFrameTimes.length > 0 && recentFrameTimes[0] < cutoff) {
        recentFrameTimes.shift();
      }

      onFrame({
        t: now,
        poses,
        meanLuma: lastMeanLuma,
        aspectRatio: video.videoWidth / video.videoHeight,
      });
    }

    scheduleNext();
  };

  scheduleNext();

  return {
    stop() {
      if (!running) return;
      running = false;
      if (rvfcHandle !== null && useRvfc) {
        try {
          video.cancelVideoFrameCallback(rvfcHandle);
        } catch {
          // ignore
        }
        rvfcHandle = null;
      }
      if (rafHandle !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
      try {
        landmarker.close();
        recovery?.close();
        if (recoveryCanvas) {
          recoveryCanvas.width = 0;
          recoveryCanvas.height = 0;
        }
      } catch {
        // ignore close errors
      }
      if (lumaCanvas) {
        lumaCanvas.width = 0;
        lumaCanvas.height = 0;
      }
      recentFrameTimes.length = 0;
    },

    fps(): number {
      if (!running || recentFrameTimes.length < 2) return 0;
      const now = performance.now();
      const newest = recentFrameTimes[recentFrameTimes.length - 1];
      if (now - newest > 2000) return 0;
      const spanSec = (newest - recentFrameTimes[0]) / 1000;
      if (spanSec <= 0) return 0;
      return Math.round(((recentFrameTimes.length - 1) / spanSec) * 10) / 10;
    },

    isRunning(): boolean {
      return running;
    },
  };
}
