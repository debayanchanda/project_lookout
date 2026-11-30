/**
 * On-device object detection for the activity layer (MediaPipe ObjectDetector,
 * EfficientDet-Lite0, COCO labels). Runs about once a second on the CPU, entirely in the
 * browser; frames and detections never leave the device.
 *
 * The model file is self-hosted like the pose model. When it is missing the runner
 * returns null and activities fall back to pose cues only.
 */
import { FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision';
import type { ObjectFrame } from '@/activity/types';
import { MEDIAPIPE_WASM_PATH } from './pose';

export const OBJECT_MODEL_PATH = '/mediapipe/efficientdet_lite0.tflite';

/** COCO labels that help describe everyday activities at home. */
export const ACTIVITY_OBJECT_LABELS = [
  'cell phone', 'book', 'cup', 'bottle', 'wine glass', 'fork', 'knife', 'spoon', 'bowl',
  'sandwich', 'banana', 'apple', 'orange', 'pizza', 'donut', 'cake', 'hot dog',
  'laptop', 'keyboard', 'mouse', 'remote', 'tv',
];

export interface ObjectRunnerHandle {
  stop(): void;
  latest(): ObjectFrame | null;
}

export interface ObjectRunnerOptions {
  intervalMs?: number;
  scoreThreshold?: number;
  /** Monotonic clock shared with pose frames (default performance.now). */
  now?: () => number;
  /** Return false to skip a detection (e.g. privacy mode, tab hidden). */
  enabled?: () => boolean;
}

/** True when the self-hosted model file is present. */
export async function objectModelAvailable(): Promise<boolean> {
  try {
    const res = await fetch(OBJECT_MODEL_PATH, { method: 'HEAD' });
    const type = res.headers.get('content-type') ?? '';
    // Dev servers answer unknown paths with index.html; treat that as missing.
    return res.ok && !type.includes('text/html');
  } catch {
    return false;
  }
}

export async function createObjectRunner(
  video: HTMLVideoElement,
  opts: ObjectRunnerOptions = {},
  onFrame?: (frame: ObjectFrame) => void,
): Promise<ObjectRunnerHandle | null> {
  if (!(await objectModelAvailable())) return null;
  const now = opts.now ?? (() => performance.now());
  let detector: ObjectDetector;
  try {
    const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_PATH);
    detector = await ObjectDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: OBJECT_MODEL_PATH, delegate: 'CPU' },
      runningMode: 'VIDEO',
      scoreThreshold: opts.scoreThreshold ?? 0.35,
      maxResults: 12,
      categoryAllowlist: ACTIVITY_OBJECT_LABELS,
    });
  } catch {
    return null;
  }

  let latest: ObjectFrame | null = null;
  let stopped = false;
  let lastTs = -1;
  const timer = setInterval(() => {
    if (stopped || (opts.enabled && !opts.enabled())) return;
    if (!video.videoWidth || video.readyState < 2 || video.paused) return;
    const t = now();
    const ts = Math.max(lastTs + 1, Math.round(t));
    lastTs = ts;
    try {
      const result = detector.detectForVideo(video, ts);
      const w = video.videoWidth;
      const h = video.videoHeight;
      latest = {
        t,
        objects: result.detections.flatMap(d => {
          const c = d.categories[0];
          const b = d.boundingBox;
          if (!c || !b) return [];
          return [{
            label: c.categoryName,
            score: c.score,
            box: { x: b.originX / w, y: b.originY / h, w: b.width / w, h: b.height / h },
          }];
        }),
      };
      onFrame?.(latest);
    } catch {
      // A failed detection only drops this second's objects.
    }
  }, opts.intervalMs ?? 1000);

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      latest = null;
      try { detector.close(); } catch { /* already closed */ }
    },
    latest: () => latest,
  };
}
