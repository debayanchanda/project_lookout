import { afterEach, describe, it, expect, vi } from "vitest";
import type { ModelPorts, ModelPort } from "./hybridClient";
import { addRestingBodySpace, LOCAL_AREA_TIMEOUT_MS, suggestZones } from "./zoneSuggestions";
import { pointInPolygon } from '@/detect/zones';
import { TelemetryStore } from "./telemetry";
import type { Policy } from "@/types/app";
const zone = {
  name: "Bed",
  type: "bed",
  points: [
    { x: 0.1, y: 0.1 },
    { x: 0.4, y: 0.1 },
    { x: 0.4, y: 0.4 },
    { x: 0.1, y: 0.4 },
  ],
  confidence: "uncertain",
};
const policy: Policy = {
  privacy: false,
  strictLocal: false,
  cloudFramesAllowed: true,
  cloudCapReached: false,
  frameCapReached: false,
};
function setup(
  local: unknown = { zones: [zone] },
  cloud: unknown = { zones: [zone] },
) {
  const calls: string[] = [];
  const port = (
    source: "on_device" | "in_cloud",
    value: unknown,
  ): ModelPort => ({
    defaultRoute: source,
    async generate() {
      calls.push(source);
      if (value instanceof Error) throw value;
      return { source, text: JSON.stringify(value) };
    },
  });
  const onDevice = port("on_device", local),
    remote = port("in_cloud", cloud);
  const ports: ModelPorts = {
    onDevice,
    cloud: remote,
    preferOnDevice: onDevice,
  };
  return {
    calls,
    input: {
      ports,
      policy,
      frame: "data:image/jpeg;base64,AAAA",
      confirmCloud: false,
      telemetry: new TelemetryStore(),
      reserveCloud: vi.fn(async () => true),
    },
  };
}
describe("area proposal routing", () => {
  it('includes a small resting-body allowance above furniture without expanding onto adjacent floor', () => {
    const bed = { id:'bed',name:'Bed',type:'bed' as const,points:[[.2,.4],[.8,.4],[.8,.7],[.2,.7]] as [number,number][] };
    const adjusted = addRestingBodySpace(bed);
    expect(pointInPolygon([.5,.38],adjusted.points)).toBe(true);
    expect(pointInPolygon([.5,.35],adjusted.points)).toBe(false);
    expect(pointInPolygon([.5,.71],adjusted.points)).toBe(false);
    expect(pointInPolygon([.19,.5],adjusted.points)).toBe(false);
    expect(bed.points[0]).toEqual([.2,.4]);
    expect(addRestingBodySpace({...bed,type:'normal'}).points).toEqual(bed.points);
    const topEdge=addRestingBodySpace({...bed,points:[[.2,.01],[.8,.01],[.8,.3],[.2,.3]]});
    expect(Math.min(...topEdge.points.map(p=>p[1]))).toBe(0);
  });
  afterEach(() => vi.useRealTimers());
  it("allows a cold local image review to finish after the old 20-second limit", async () => {
    vi.useFakeTimers();
    const { input } = setup();
    input.ports.onDevice.generate = async () => {
      await new Promise(resolve => setTimeout(resolve, 45_000));
      return { source: "on_device", text: JSON.stringify({ zones: [zone] }) };
    };
    const result = suggestZones(input);
    await vi.advanceTimersByTimeAsync(45_000);
    expect((await result).zones[0].name).toBe("Bed");
    expect(input.reserveCloud).not.toHaveBeenCalled();
  });
  it("stops overdue local work and explains timeout without suggesting a new download", async () => {
    vi.useFakeTimers();
    const { input } = setup();
    let signal: AbortSignal | undefined;
    input.ports.onDevice.generate = (_task, _parts, options) => {
      signal = options.signal;
      return new Promise(() => {});
    };
    const result = suggestZones(input).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(LOCAL_AREA_TIMEOUT_MS);
    expect((await result as Error).message).toContain("within 2 minutes");
    expect(signal?.aborted).toBe(true);
    expect(input.reserveCloud).not.toHaveBeenCalled();
  });
  it("cancels without requesting cloud confirmation or consuming its budget", async () => {
    const { input, calls } = setup();
    const controller = new AbortController();
    input.ports.onDevice.generate = () => new Promise(() => {});
    const result = suggestZones({ ...input, confirmCloud: true, signal: controller.signal });
    controller.abort();
    await expect(result).rejects.toThrow("cancelled");
    expect(input.reserveCloud).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
  it("does not send to cloud if cancelled during budget reservation", async () => {
    const { input, calls } = setup();
    const controller = new AbortController();
    await expect(suggestZones({
      ...input, confirmCloud: true, signal: controller.signal,
      reserveCloud: async () => { controller.abort(); return true; },
    })).rejects.toThrow("cancelled");
    expect(calls).toEqual(["on_device"]);
  });
  it("returns proposals locally without any cloud request or zone persistence", async () => {
    const { calls, input } = setup();
    const result = await suggestZones(input);
    expect(calls).toEqual(["on_device"]);
    expect(result.zones[0].name).toBe("Bed");
    expect(input.reserveCloud).not.toHaveBeenCalled();
  });
  it("tries local before explicit cloud confirmation, even when local is unavailable", async () => {
    const { calls, input } = setup(new Error("unavailable"));
    await suggestZones({ ...input, confirmCloud: true });
    expect(calls).toEqual(["on_device", "in_cloud"]);
  });
  it("never sends images in strict-local or privacy mode", async () => {
    const { calls, input } = setup();
    await expect(
      suggestZones({
        ...input,
        confirmCloud: true,
        policy: { ...policy, strictLocal: true },
      }),
    ).rejects.toThrow("disabled");
    expect(calls).toEqual(["on_device"]);
    calls.length = 0;
    await expect(
      suggestZones({ ...input, policy: { ...policy, privacy: true } }),
    ).rejects.toThrow("privacy");
    expect(calls).toEqual([]);
  });
  it("re-checks permission after budget reservation", async () => {
    const { calls, input } = setup();
    let strict = false;
    await expect(
      suggestZones({
        ...input,
        confirmCloud: true,
        getPolicy: () => ({ ...policy, strictLocal: strict }),
        reserveCloud: async () => {
          strict = true;
          return true;
        },
      }),
    ).rejects.toThrow("changed");
    expect(calls).toEqual(["on_device"]);
  });
  it("rejects malformed outlines and discards collapsed geometry", async () => {
    const bad = setup({
      zones: [
        {
          ...zone,
          points: [
            { x: 2, y: 0 },
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
      ],
    });
    await expect(suggestZones(bad.input)).rejects.toThrow();
    const line = setup({
      zones: [
        {
          ...zone,
          points: [
            { x: 0, y: 0 },
            { x: 0.1, y: 0.1 },
            { x: 0.2, y: 0.2 },
          ],
        },
      ],
    });
    expect((await suggestZones(line.input)).zones).toEqual([]);
  });

  it("skips cloud confirmation when local returns confident valid zones", async () => {
    const confidentZone = { ...zone, confidence: "confident" as const };
    const { calls, input } = setup({ zones: [confidentZone] });
    const result = await suggestZones({ ...input, confirmCloud: true });
    expect(calls).toEqual(["on_device"]);
    expect(input.reserveCloud).not.toHaveBeenCalled();
    expect(result.source).toBe("on-device");
    expect(result.zones).toHaveLength(1);
  });

  it("skips the doomed local call when localAvailable is explicitly false and cloud is confirmed", async () => {
    const { calls, input } = setup(new Error("unavailable"));
    const result = await suggestZones({ ...input, confirmCloud: true, localAvailable: false });
    expect(calls).toEqual(["in_cloud"]);
    expect(result.source).toBe("cloud");
    expect(result.zones[0]?.name).toBe("Bed");
  });

  it("normalizes Gemini 0..1000 box_2d suggestions into valid polygons", async () => {
    const { input } = setup({
      zones: [
        {
          name: "Sofa",
          type: "sofa",
          box_2d: [400, 200, 700, 800],
          confidence: "confident",
        },
      ],
    });
    const result = await suggestZones(input);
    expect(result.zones).toHaveLength(1);
    expect(result.zones[0]?.name).toBe("Sofa");
    expect(result.zones[0]?.points).toHaveLength(4);
    expect(result.zones[0]?.points[0]![0]).toBeCloseTo(0.2, 2);
    expect(result.zones[0]?.points[2]![0]).toBeCloseTo(0.8, 2);
    expect(result.zones[0]?.points[2]![1]).toBeCloseTo(0.7, 2);
  });
});
