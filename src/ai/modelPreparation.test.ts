import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { AI } from "firebase/ai";
import type { DetailedAvailability } from "./availability";
const mocks = vi.hoisted(() => ({ model: vi.fn(), initialize: vi.fn(), generate: vi.fn() }));
vi.mock("firebase/ai", async (original) => ({
  ...(await original<typeof import("firebase/ai")>()),
  getGenerativeModel: mocks.model,
}));
import { createModelPreparation, IMAGE_WARMUP_TIMEOUT_MS } from "./modelPreparation";
const ai = {} as AI;
beforeEach(() => {
  mocks.initialize.mockReset().mockResolvedValue(undefined);
  mocks.generate.mockReset().mockResolvedValue({ response: { text: () => "OK" } });
  mocks.model
    .mockReset()
    .mockReturnValue({ initializeDeviceModel: mocks.initialize, generateContent: mocks.generate });
});
afterEach(() => vi.useRealTimers());
const controller = (value: DetailedAvailability, supported = true) =>
  createModelPreparation({
    getAI: () => ai,
    supported: () => supported,
    availability: async () => value,
  });
describe("automatic local model preparation", () => {
  it("prepares an installed image model in the background using only local SDK mode", async () => {
    const c = controller({ text: "available", image: "available" });
    await c.check();
    expect(c.getSnapshot().status).toBe("ready");
    expect(mocks.model.mock.calls[0][1].mode).toBe("only_on_device");
    expect(mocks.initialize).toHaveBeenCalledOnce();
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect(mocks.generate.mock.calls[0][0].contents[0].parts[1]).toMatchObject({
      inlineData: { mimeType: "image/png" },
    });
    expect(mocks.model.mock.calls.every(call => call[1].mode === "only_on_device")).toBe(true);
    expect(c.getSnapshot().message).toContain("warm-up completed");
  });
  it("does not start a first download without a user click", async () => {
    const c = controller({ text: "downloadable", image: "downloadable" });
    await c.check();
    expect(c.getSnapshot().status).toBe("downloadable");
    expect(mocks.initialize).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it("explains missing browser API without calling Firebase initialization", async () => {
    const c = controller({ text: "unavailable", image: "unavailable" }, false);
    await c.check();
    await c.prepare();
    expect(c.getSnapshot().message).toContain("Google Chrome");
    expect(mocks.model).not.toHaveBeenCalled();
  });
  it("does not mistake a text-only model for image readiness", async () => {
    const c = controller({ text: "available", image: "unavailable" });
    await c.check();
    expect(c.getSnapshot().status).toBe("unavailable");
    expect(c.getSnapshot().message).toContain("text is available");
  });
  it("shows click-triggered download progress and then marks image readiness", async () => {
    let finish!: () => void;
    const c = controller({ text: "available", image: "available" });
    mocks.initialize.mockImplementationOnce(async (cb: (n: number) => void) => {
      cb(0.42);
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const pending = c.prepare();
    expect(c.getSnapshot().progress).toBe(42);
    expect(c.getSnapshot().status).toBe("preparing");
    finish();
    await pending;
    expect(c.getSnapshot().status).toBe("ready");
    expect(mocks.generate).toHaveBeenCalledOnce();
  });
  it("surfaces initialization failures rather than claiming readiness or falling back to text", async () => {
    mocks.initialize.mockRejectedValue(
      new Error("NotAllowedError: user activation required"),
    );
    const c = controller({ text: "available", image: "available" });
    await c.prepare();
    expect(c.getSnapshot()).toMatchObject({
      status: "error",
      detail: "NotAllowedError: user activation required",
    });
    expect(mocks.model).toHaveBeenCalledOnce();
  });
  it("starts once across shared mounts, follows an existing download and cleans up polling", async () => {
    vi.useFakeTimers();
    let value: DetailedAvailability = {
      text: "downloading",
      image: "downloading",
    };
    const probe = vi.fn(async () => value),
      c = createModelPreparation({
        getAI: () => ai,
        supported: () => true,
        availability: probe,
      });
    const stop1 = c.start(),
      stop2 = c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledOnce();
    expect(c.getSnapshot().status).toBe("downloading");
    expect(mocks.model).not.toHaveBeenCalled();
    value = { text: "available", image: "available" };
    await vi.advanceTimersByTimeAsync(5000);
    expect(c.getSnapshot().status).toBe("ready");
    expect(mocks.generate).toHaveBeenCalledOnce();
    stop1();
    stop2();
    const count = probe.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(probe).toHaveBeenCalledTimes(count);
  });

  it("keeps readiness pending until image inference completes and deduplicates remounts", async () => {
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    mocks.generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const c = controller({ text: "available", image: "available" });
    const stop = c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.getSnapshot().status).toBe("warming");
    stop();
    const stopAgain = c.start();
    await c.check();
    await c.prepare();
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.generate).toHaveBeenCalledOnce();
    finish({ response: { text: () => "OK" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(c.getSnapshot().status).toBe("ready");
    await c.check();
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect(mocks.generate.mock.calls[0][1].signal.aborted).toBe(true);
    stopAgain();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds a stuck warm-up, releases the native session and does not retry in the background", async () => {
    vi.useFakeTimers();
    mocks.generate.mockImplementation(() => new Promise(() => {}));
    const c = controller({ text: "available", image: "available" });
    const pending = c.check();
    await vi.advanceTimersByTimeAsync(0);
    const signal = mocks.model.mock.calls[1][1].onDeviceParams.createOptions.signal;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(IMAGE_WARMUP_TIMEOUT_MS);
    await pending;
    expect(c.getSnapshot()).toMatchObject({ status: "ready", detail: "Background image warm-up timed out." });
    expect(c.getSnapshot().message).not.toContain("completed");
    expect(signal.aborted).toBe(true);
    await c.check();
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps manual area requests available after a warm-up error", async () => {
    mocks.generate.mockRejectedValueOnce(new Error("Image inference failed"));
    const c = controller({ text: "available", image: "available" });
    await c.check();
    expect(c.getSnapshot()).toMatchObject({ status: "ready", detail: "Image inference failed" });
    expect(c.getSnapshot().message).toContain("still try suggesting areas");
  });
  it("does not keep retrying a failed initialization in the background", async () => {
    vi.useFakeTimers();
    mocks.initialize.mockRejectedValue(new Error("The service is unable to create new session."));
    const probe = vi.fn(async (): Promise<DetailedAvailability> => ({ text: "available", image: "available" })),
      c = createModelPreparation({ getAI: () => ai, supported: () => true, availability: probe });
    const stop = c.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(c.getSnapshot().status).toBe("error");
    const attempts = mocks.initialize.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.initialize.mock.calls.length).toBe(attempts);
    stop();
    vi.useRealTimers();
    mocks.initialize.mockReset();
  });
});
