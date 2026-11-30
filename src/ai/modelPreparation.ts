import { getGenerativeModel, InferenceMode, type AI } from "firebase/ai";
import type { DetailedAvailability } from "./availability";
export const IMAGE_WARMUP_TIMEOUT_MS = 120_000;
// A bundled 32x32 white PNG exercises image decoding/inference without camera access.
const WARMUP_IMAGE = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJklEQVR4nO3NMQ0AAAwDoPo33anosQQMkI5FIBAIBAKBQCAQ9Elwi1X0pql03eYAAAAASUVORK5CYII=";
export type PreparationState = {
  status:
    | "checking"
    | "ready"
    | "downloadable"
    | "downloading"
    | "preparing"
    | "warming"
    | "unavailable"
    | "error";
  message: string;
  progress?: number;
  detail?: string;
};
/** One controller per page: shared across routes and React StrictMode mounts. */
export function createModelPreparation(deps: {
  getAI: () => AI | null;
  supported: () => boolean;
  availability: () => Promise<DetailedAvailability>;
}) {
  let state: PreparationState = {
    status: "checking",
    message: "Checking Gemini Nano on this device...",
  };
  const listeners = new Set<() => void>();
  let warmupPromise: Promise<string | undefined> | undefined;
  let subscribers = 0,
    timer: ReturnType<typeof setInterval> | undefined,
    checking = false,
    preparing = false,
    generation = 0;
  const publish = (next: PreparationState) => {
    state = next;
    listeners.forEach((cb) => cb());
  };
  const unavailable = (textReady = false) =>
    publish({
      status: "unavailable",
      message: textReady
        ? "Gemini Nano text is available, but image input is unavailable. Area suggestions need the image model."
        : "Gemini Nano image input is unavailable on this device. Check Chrome setup and model requirements.",
    });
  const sdkModel = (signal?: AbortSignal) => {
    const ai = deps.getAI();
    if (!ai) throw new Error("Firebase AI is not configured for this app.");
    return getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: {
        createOptions: {
          signal,
          expectedInputs: [
            { type: "text", languages: ["en"] },
            { type: "image" },
          ],
          expectedOutputs: [{ type: "text", languages: ["en"] }],
        },
      },
    });
  };
  const warmImageModel = async () => {
    if (!warmupPromise) {
      publish({
        status: "warming",
        message: "Warming up Gemini Nano with a built-in test image. This runs locally and may take up to 2 minutes.",
      });
      // Shared for the lifetime of this page, including route/StrictMode remounts.
      // A failure does not trigger an automatic retry loop or cloud fallback.
      warmupPromise = (async () => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const deadline = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error("Background image warm-up timed out."));
            }, IMAGE_WARMUP_TIMEOUT_MS);
          });
          const response = await Promise.race([
            sdkModel(controller.signal).generateContent({ contents: [{
              role: "user",
              parts: [
                { type: "text", text: "Look at this test image and reply with only OK." },
                { type: "inlineData", inlineData: { mimeType: "image/png", data: WARMUP_IMAGE } },
              ],
            }] }, { signal: controller.signal }),
            deadline,
          ]);
          if (!response.response.text().trim()) throw new Error("The image warm-up returned no response.");
          return undefined;
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        } finally {
          clearTimeout(timer);
          controller.abort();
        }
      })();
    }
    const detail = await warmupPromise;
    publish({
      status: "ready",
      message: detail
        ? "Gemini Nano is available, but background image warm-up did not finish. You can still try suggesting areas."
        : "Gemini Nano is ready. Background image warm-up completed on this device.",
      ...(detail ? { detail } : {}),
    });
  };
  const check = async () => {
    if (checking || preparing) return;
    const version = generation;
    checking = true;
    try {
      if (!deps.supported()) {
        publish({
          status: "unavailable",
          message:
            "This browser does not expose Gemini Nano. Open Lookout in Google Chrome on desktop with the Prompt API enabled.",
        });
        return;
      }
      const a = await deps.availability();
      if (version !== generation) return;
      if (a.image === "available") {
        // Validate availability, then exercise actual image inference locally.
        await sdkModel().initializeDeviceModel();
        if (version !== generation) return;
        await warmImageModel();
      } else if (a.image === "downloadable")
        publish({
          status: "downloadable",
          message:
            "Gemini Nano needs its first download. Chrome requires a click to start it; future visits check readiness automatically.",
        });
      else if (a.image === "downloading")
        publish({
          status: "downloading",
          message:
            "Chrome is downloading Gemini Nano in the background. This page will update when it is ready.",
        });
      else unavailable(a.text === "available");
    } catch (e) {
      if (version === generation)
        publish({
          status: "error",
          message: "Could not prepare Gemini Nano.",
          detail: e instanceof Error ? e.message : String(e),
        });
    } finally {
      checking = false;
    }
  };
  const prepare = async () => {
    if (preparing || state.status === "warming") return;
    generation++;
    preparing = true;
    publish({
      status: "preparing",
      message:
        "Preparing Gemini Nano. The first download can take several minutes.",
    });
    try {
      if (!deps.supported()) {
        publish({
          status: "unavailable",
          message:
            "This browser does not expose Gemini Nano. Open Lookout in Google Chrome on desktop with the Prompt API enabled.",
        });
        return;
      }
      // Invoke from the click handler without first awaiting a background readiness check.
      await sdkModel().initializeDeviceModel((p) =>
        publish({
          status: "preparing",
          message: "Downloading Gemini Nano...",
          progress: Math.round(Math.max(0, Math.min(1, p)) * 100),
        }),
      );
      const a = await deps.availability();
      if (a.image === "available")
        await warmImageModel();
      else if (a.image === "downloading")
        publish({
          status: "downloading",
          message:
            "Chrome is still downloading Gemini Nano. Readiness will update automatically.",
        });
      else if (a.image === "downloadable")
        publish({
          status: "downloadable",
          message:
            "The download has not started. Click Download Gemini Nano to retry.",
        });
      else unavailable(a.text === "available");
    } catch (e) {
      publish({
        status: "error",
        message:
          "Gemini Nano preparation failed. No cloud fallback was enabled.",
        detail: e instanceof Error ? e.message : String(e),
      });
    } finally {
      preparing = false;
    }
  };
  return {
    getSnapshot: () => state,
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    start: () => {
      subscribers++;
      if (subscribers === 1) {
        void check();
        timer = setInterval(() => {
          // Keep following a download, but never retry a failed initialization in the
          // background: when Chrome reports the model available yet cannot open a session,
          // each retry starts the model again ("unable to create new session") and starves
          // the camera's pose model of CPU. The user can retry from the preparation button.
          if (state.status !== "ready" && state.status !== "error") void check();
        }, 5000);
      }
      return () => {
        subscribers--;
        if (!subscribers) {
          clearInterval(timer);
          timer = undefined;
        }
      };
    },
    prepare,
    check,
  };
}
