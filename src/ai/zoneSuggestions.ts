import type { Zone } from "@contract/types";
import type { Policy } from "@/types/app";
import {
  inlineDataPart,
  runTask,
  textPart,
  type ModelPorts,
} from "./hybridClient";
import type { TelemetryStore } from "./telemetry";

// Scene setup can tolerate a cold local image session. Incident review keeps
// its existing shorter deadlines and never waits on this setup task.
export const LOCAL_AREA_TIMEOUT_MS = 120_000;
const CLOUD_AREA_TIMEOUT_MS = 20_000;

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
  const parts = [
    textPart(
      "Suggest visible areas. These are proposals only; do not make safety decisions.",
    ),
    inlineDataPart("image/jpeg", input.frame.replace(/^data:[^,]*,/, "")),
  ];
  const run = async (route: "on_device" | "in_cloud") => {
    checkCancelled();
    input.onStage?.(route);
    const result = await runTask(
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
  const local = await run("on_device");
  checkCancelled();
  let result = local;
  let source = "on-device";
  if (input.getPolicy?.().privacy)
    throw new Error("Area suggestions are paused during privacy mode.");
  if (input.confirmCloud) {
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
    const cloud = await run("in_cloud");
    checkCancelled();
    if (cloud.ok || !local.ok) {
      result = cloud;
      source = "cloud, after local review";
    }
  }
  if (!result.ok || !result.value) {
    if (result.error === "timeout")
      throw new Error(result.route === "on_device"
        ? "Gemini Nano did not finish reviewing this frame within 2 minutes. The request was stopped. Try again with a clear, still view, or draw areas manually. This timeout does not mean the model needs downloading again."
        : "Cloud confirmation timed out. The request was stopped. Try again or draw areas manually.");
    if (result.error === "invalid")
      throw new Error("The model could not return usable area outlines. Try a clearer view or draw areas manually.");
    throw new Error(
      (result.route === "on_device" ? "Local image model" : "Cloud model") + " could not suggest areas (" +
        (result.error ?? "unavailable") +
        "). Prepare Gemini Nano on a supported browser, draw areas manually, or explicitly enable cloud confirmation in Hybrid mode.",
    );
  }
  const zones: Zone[] = result.value.zones.map((z) => ({
    id: crypto.randomUUID(),
    name: z.name,
    type: z.type,
    points: z.points.map((p) => [p.x, p.y]),
  }));
  // Reject collapsed geometry rather than activating a misleading safe area.
  return {
    source,
    zones: zones.filter(
      (z) =>
        Math.abs(
          z.points.reduce((sum, p, i) => {
            const q = z.points[(i + 1) % z.points.length]!;
            return sum + p[0] * q[1] - q[0] * p[1];
          }, 0),
        ) /
          2 >
        0.002,
    ).map(addRestingBodySpace),
  };
}
