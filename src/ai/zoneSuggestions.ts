import type { Part } from "firebase/ai";
import type { Zone } from "@contract/types";
import type { Policy } from "@/types/app";
import {
  inlineDataPart,
  runTask,
  textPart,
  type ModelPorts,
  type TaskResult,
} from "./hybridClient";
import { OnDeviceBusyError, type OnDeviceQueue } from "./queue";
import type { ZoneSuggestionItem } from "./schemas";
import type { TelemetryStore } from "./telemetry";

// Scene setup can tolerate a cold local image session. Incident review keeps
// its existing shorter deadlines and never waits on this setup task.
export const LOCAL_AREA_TIMEOUT_MS = 120_000;
const CLOUD_AREA_TIMEOUT_MS = 20_000;
const LOCAL_QUEUE_WAIT_MS = 15_000;

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, Math.round(n * 1000) / 1000));
}

function isValidZonePolygon(points: [number, number][]): boolean {
  if (points.length < 3 || points.length > 32) return false;
  if (points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1)) {
    return false;
  }
  const cross = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const onSegment = (a: [number, number], b: [number, number], p: [number, number]) =>
    Math.abs(cross(a, b, p)) < 1e-9 &&
    p[0] >= Math.min(a[0], b[0]) &&
    p[0] <= Math.max(a[0], b[0]) &&
    p[1] >= Math.min(a[1], b[1]) &&
    p[1] <= Math.max(a[1], b[1]);
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.001) return false;
    area += a[0] * b[1] - b[0] * a[1];
    for (let j = i + 1; j < points.length; j++) {
      if (j === i + 1 || (i === 0 && j === points.length - 1)) continue;
      const c = points[j]!;
      const d = points[(j + 1) % points.length]!;
      if (
        (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) ||
        onSegment(a, b, c) ||
        onSegment(a, b, d) ||
        onSegment(c, d, a) ||
        onSegment(c, d, b)
      ) {
        return false;
      }
    }
  }
  return Math.abs(area) / 2 > 0.002;
}

/**
 * Normalizes a model-suggested zone (accepting either normalized polygon `points`
 * or Gemini's 0..1000 / 0..1 `box_2d` `[ymin, xmin, ymax, xmax]`) into a valid Zone.
 */
export function normalizeSuggestedZone(z: ZoneSuggestionItem): Zone | null {
  let pts: [number, number][];
  if (z.points && z.points.length >= 3) {
    pts = z.points.map((p) => [p.x, p.y]);
  } else if (z.box_2d && z.box_2d.length === 4) {
    const [a, b, c, d] = z.box_2d;
    const scale = Math.max(a, b, c, d) > 1.01 ? 1000 : 1;
    const y1 = clamp01(Math.min(a, c) / scale);
    const x1 = clamp01(Math.min(b, d) / scale);
    const y2 = clamp01(Math.max(a, c) / scale);
    const x2 = clamp01(Math.max(b, d) / scale);
    pts = [
      [x1, y1],
      [x2, y1],
      [x2, y2],
      [x1, y2],
    ];
  } else {
    return null;
  }

  if (!isValidZonePolygon(pts)) return null;
  return addRestingBodySpace({
    id: crypto.randomUUID(),
    name: z.name.trim(),
    type: z.type,
    points: pts,
  });
}

/** Visible draft allowance, never an invisible expansion of an approved safe zone.
 * Extend upward only; keep sides and the lower edge away from adjacent floor.
 */
export function addRestingBodySpace(zone: Zone): Zone {
  if (zone.type !== 'bed' && zone.type !== 'sofa') return zone;
  const top = Math.min(...zone.points.map(p => p[1]));
  const bottom = Math.max(...zone.points.map(p => p[1]));
  const height = bottom - top;
  if (height <= 0) return zone;
  const allowance = Math.min(.04, height * .2, top);
  return { ...zone, points: zone.points.map(([x, y]) => [x, y - allowance * (bottom - y) / height]) };
}

export async function suggestZones(input: {
  frame: string;
  ports: ModelPorts;
  policy: Policy;
  getPolicy?: () => Policy;
  confirmCloud: boolean;
  /** When explicitly false and confirmCloud is enabled, skip the doomed local call. */
  localAvailable?: boolean;
  /** Optional shared on-device queue so local suggestions never contend with live fall checks. */
  queue?: OnDeviceQueue;
  /** Force cloud confirmation even when local returns confident zones. */
  forceCloud?: boolean;
  telemetry: TelemetryStore;
  reserveCloud: () => Promise<boolean>;
  signal?: AbortSignal;
  onStage?: (route: "on_device" | "in_cloud") => void;
}) {
  const checkCancelled = () => {
    if (input.signal?.aborted)
      throw new DOMException("Area suggestions cancelled.", "AbortError");
  };
  checkCancelled();
  if (input.policy.privacy)
    throw new Error("Area suggestions are paused during privacy mode.");
  const imagePart = inlineDataPart("image/jpeg", input.frame.replace(/^data:[^,]*,/, ""));
  const basePrompt = "Suggest visible areas. These are proposals only; do not make safety decisions.";
  const baseParts: Part[] = [textPart(basePrompt), imagePart];

  const run = async (route: "on_device" | "in_cloud", parts: Part[] = baseParts): Promise<TaskResult<"zoneSuggestion">> => {
    checkCancelled();
    input.onStage?.(route);
    const execute = () =>
      runTask(
        route === "on_device" ? input.ports.onDevice : input.ports.cloud,
        "zoneSuggestion",
        parts,
        {
          includeImage: true,
          fallbackRoute: route,
          timeoutMs: route === "on_device" ? LOCAL_AREA_TIMEOUT_MS : CLOUD_AREA_TIMEOUT_MS,
          signal: input.signal,
        },
      );

    let result: TaskResult<"zoneSuggestion">;
    if (route === "on_device" && input.queue) {
      try {
        result = await input.queue.run(3, execute, LOCAL_QUEUE_WAIT_MS);
      } catch (err) {
        if (err instanceof OnDeviceBusyError) {
          result = {
            ok: false,
            route: "on_device",
            latencyMs: 0,
            imageBytes: 0,
            error: "unavailable",
          };
          input.telemetry.record(
            {
              task: "zone_suggestion",
              route: "on_device",
              reason: "on_device_busy",
              result: "on_device_busy",
              latencyMs: 0,
              imageBytes: 0,
              at: Date.now(),
            },
            { ok: false },
          );
          return result;
        }
        throw err;
      }
    } else {
      result = await execute();
    }

    input.telemetry.record(
      {
        task: "zone_suggestion",
        route,
        result: result.ok ? "proposals" : result.error,
        latencyMs: result.latencyMs,
        imageBytes: result.imageBytes,
        at: Date.now(),
      },
      { ok: result.ok },
    );
    return result;
  };

  const skipLocal = input.localAvailable === false && input.confirmCloud;
  const local: TaskResult<"zoneSuggestion"> | null = skipLocal ? null : await run("on_device");
  checkCancelled();
  let result: TaskResult<"zoneSuggestion"> | null = local;
  let source = "on-device";

  const localZones: Zone[] = local?.ok && local.value
    ? local.value.zones.map(normalizeSuggestedZone).filter((z): z is Zone => z !== null)
    : [];
  const localIsConfident = Boolean(
    local?.ok &&
    local.value &&
    localZones.length > 0 &&
    local.value.zones.every((z) => z.confidence === "confident"),
  );

  if (input.getPolicy?.().privacy)
    throw new Error("Area suggestions are paused during privacy mode.");

  const shouldCallCloud = input.confirmCloud && (input.forceCloud || !localIsConfident);
  if (shouldCallCloud) {
    input.policy = input.getPolicy?.() ?? input.policy;
    if (
      input.policy.strictLocal ||
      !input.policy.cloudFramesAllowed ||
      input.policy.cloudCapReached ||
      input.policy.frameCapReached
    )
      throw new Error(
        "Cloud confirmation is disabled by this home’s privacy settings.",
      );
    if (!(await input.reserveCloud()))
      throw new Error("Cloud budget is unavailable.");
    checkCancelled();
    const latest = input.getPolicy?.() ?? input.policy;
    if (latest.privacy || latest.strictLocal || !latest.cloudFramesAllowed)
      throw new Error("Privacy settings changed. No frame was sent.");

    const cloudParts: Part[] = local?.ok && localZones.length > 0
      ? [
          textPart(
            `${basePrompt} Refine or replace these local draft proposals if outlines or labels are inaccurate: ${JSON.stringify(
              local.value!.zones.map((z) => ({ name: z.name, type: z.type, confidence: z.confidence })),
            )}`,
          ),
          imagePart,
        ]
      : baseParts;

    const cloud = await run("in_cloud", cloudParts);
    checkCancelled();
    if (cloud.ok || !local?.ok) {
      result = cloud;
      source = skipLocal ? "cloud" : "cloud, after local review";
    }
  }

  if (!result || !result.ok || !result.value) {
    if (result?.error === "timeout")
      throw new Error(result.route === "on_device"
        ? "Gemini Nano did not finish reviewing this frame within 2 minutes. The request was stopped. Try again with a clear, still view, or draw areas manually. This timeout does not mean the model needs downloading again."
        : "Cloud confirmation timed out. The request was stopped. Try again or draw areas manually.");
    if (result?.error === "invalid")
      throw new Error("The model could not return usable area outlines. Try a clearer view or draw areas manually.");
    throw new Error(
      (result?.route === "on_device" ? "Local image model" : "Cloud model") + " could not suggest areas (" +
        (result?.error ?? "unavailable") +
        "). Prepare Gemini Nano on a supported browser, draw areas manually, or explicitly enable cloud confirmation in Hybrid mode.",
    );
  }

  const zones: Zone[] = result.value.zones
    .map(normalizeSuggestedZone)
    .filter((z): z is Zone => z !== null);

  return {
    source,
    zones,
  };
}
