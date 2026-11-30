import { useEffect, useMemo, useRef, useState } from "react";
import type { Zone } from "@contract/types";
import type { AppConfig } from "@/types/app";
import { createModelPorts } from "@/ai/hybridClient";
import { suggestZones } from "@/ai/zoneSuggestions";
import { useModelPreparation } from "@/ai/useModelPreparation";
import { TelemetryStore } from "@/ai/telemetry";
import { ai } from "@/data/firebase";
import { reserveCloudUsage } from "@/data/aiBudget";
import { CONFIG_DEFAULTS } from "@/data/config";
import { ZoneOverlay } from "./ZoneOverlay";
import { ZoneShapeEditor } from "./ZoneShapeEditor";
import { RouteBadge } from "./RouteBadge";
import { SetupDialog } from "./SetupDialog";
export function AutoZones({
  getFrame,
  onApply,
  strictLocal = true,
  cloudAllowed = false,
  privacy = false,
  homeId,
  config = CONFIG_DEFAULTS,
  telemetry,
}: {
  getFrame: () => Promise<string | null>;
  onApply: (zones: Zone[]) => void;
  strictLocal?: boolean;
  cloudAllowed?: boolean;
  privacy?: boolean;
  homeId?: string;
  config?: AppConfig;
  telemetry?: TelemetryStore;
}) {
  const { state: preparation, prepare } = useModelPreparation();
  const preparing = ["preparing", "warming"].includes(preparation.status);
  const policyRef = useRef({
    privacy,
    strictLocal,
    cloudFramesAllowed: cloudAllowed,
    cloudCapReached: false,
    frameCapReached: false,
  });
  policyRef.current = {
    ...policyRef.current,
    privacy,
    strictLocal,
    cloudFramesAllowed: cloudAllowed,
  };
  const sandboxUses = useRef(0);
  const request = useRef<AbortController | null>(null);
  const ports = useMemo(() => createModelPorts(ai, config), [config]);
  const [elapsed, setElapsed] = useState(0);
  const [stage, setStage] = useState<"on_device" | "in_cloud">("on_device");
  const [pending, setPending] = useState(false),
    [cloud, setCloud] = useState(false),
    [error, setError] = useState(""),
    [source, setSource] = useState("");
  const [proposals, setProposals] = useState<Zone[]>([]),
    [frame, setFrame] = useState("");
  const [editing, setEditing] = useState<Zone | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const captureVersion = useRef(0);
  const [localTelemetry] = useState(() => new TelemetryStore());
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    captureVersion.current++;
  }, []);
  useEffect(() => {
    request.current?.abort();
    setProposals([]);
    setEditing(null);
    setPreview(null);
    setCapturing(false);
    captureVersion.current++;
  }, [privacy, strictLocal, cloudAllowed, homeId]);
  useEffect(() => {
    if (!pending) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [pending]);
  const openPreview = async () => {
    const version = ++captureVersion.current;
    setCapturing(true);
    setError("");
    try {
      const image = await getFrame();
      if (version !== captureVersion.current) return;
      if (!image) throw new Error("Open the camera or video first. Suggestions need a current frame.");
      setCloud(!strictLocal && cloudAllowed);
      setPreview(image.startsWith("data:") ? image : "data:image/jpeg;base64," + image);
    } catch (e) {
      if (version === captureVersion.current) setError(e instanceof Error ? e.message : String(e));
    } finally { if (version === captureVersion.current) setCapturing(false); }
  };
  const run = async () => {
    if (request.current || !preview) return;
    const image = preview;
    setPreview(null);
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setElapsed(0);
    setStage("on_device");
    setError("");
    setProposals([]);
    try {
      if (controller.signal.aborted) return;
      setFrame(
        image.startsWith("data:") ? image : "data:image/jpeg;base64," + image,
      );
      const result = await suggestZones({
        frame: image,
        ports,
        signal: controller.signal,
        onStage: setStage,
        policy: policyRef.current,
        getPolicy: () => policyRef.current,
        confirmCloud: cloud,
        telemetry: telemetry ?? localTelemetry,
        reserveCloud: () =>
          homeId
            ? reserveCloudUsage(homeId, 1)
            : Promise.resolve(++sandboxUses.current <= 10),
      });
      if (controller.signal.aborted) return;
      setProposals(result.zones);
      setReviewOpen(result.zones.length > 0);
      setSource(result.source);
      if (!result.zones.length)
        setError("No reliable areas found. You can draw them manually.");
    } catch (e) {
      if (request.current === controller)
        setError(controller.signal.aborted ? "Area suggestions cancelled." : e instanceof Error ? e.message : String(e));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  };
  return (
    <section
      aria-label="Automatic area suggestions"
      className="space-y-3 text-sm text-slate-800"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>Review the current frame before requesting area suggestions.</p>
        <button disabled={pending || privacy || capturing} onClick={() => void openPreview()} className="rounded-lg bg-teal-800 px-4 py-2.5 font-semibold text-white disabled:opacity-50">{pending ? "Reviewing this frame…" : capturing ? "Capturing frame…" : "Suggest areas"}</button>
      </div>
      {preview && <SetupDialog title="Request suggestions for this frame" onCancel={() => setPreview(null)}>
      <img src={preview} alt="Current frame for area suggestions" className="mb-4 max-h-[40vh] w-full rounded-lg bg-slate-950 object-contain"/>
      <p className="mb-3 text-sm">Gemini Nano reviews this frame first. Cloud confirmation can improve the outlines. Nothing is marked until you review and use an area.</p>
      <div role="status" aria-live="polite" className="space-y-2">
        <p>{preparation.message}</p>
        {preparation.progress !== undefined && (
          <progress
            aria-label="Gemini Nano download"
            value={preparation.progress}
            max={100}
          />
        )}
        {preparation.progress !== undefined && (
          <span> {preparation.progress}%</span>
        )}
        {preparation.detail && (
          <details>
            <summary>Preparation details</summary>
            <p>{preparation.detail}</p>
          </details>
        )}
      </div>
      {preparation.status !== "ready" && (
        <button
          disabled={pending || preparing}
          onClick={() => {
            setError("");
            void prepare();
          }}
          className="underline"
        >
          {preparing
            ? "Preparing Gemini Nano..."
            : preparation.status === "downloadable"
              ? "Download Gemini Nano"
              : "Prepare local model"}
        </button>
      )}
      {["unavailable", "error"].includes(preparation.status) && (
        <a
          className="block underline"
          href="https://firebase.google.com/docs/ai-logic/hybrid/web/get-started#step_1_set_up_chrome_and_the_prompt_api_for_on-device_inference"
          target="_blank"
          rel="noreferrer"
        >
          Chrome setup and model requirements
        </a>
      )}
      <label className="flex gap-2">
        <input
          type="checkbox"
          disabled={strictLocal || !cloudAllowed}
          checked={cloud}
          onChange={(e) => setCloud(e.target.checked)}
        />
        Use cloud confirmation for this frame
      </label>
      {(strictLocal || !cloudAllowed) && <p className="my-2 text-sm text-slate-500">Cloud confirmation is off in Strict local AI.</p>}
      <button
        disabled={
          pending ||
          privacy ||
          preparing ||
          (!cloud &&
            ["checking", "downloadable", "downloading"].includes(
              preparation.status,
            ))
        }
        onClick={() => void run()}
        className="rounded bg-teal-800 px-3 py-2 text-white disabled:opacity-50"
      >
        Request suggestions
      </button>
      <button onClick={() => setPreview(null)} className="ml-3 rounded-lg border px-3 py-2">Cancel</button>
      </SetupDialog>}
      {pending && (
        <div className="space-y-2">
          <p role="status">
            {stage === "on_device" ? "Gemini Nano is reviewing this frame locally" : "Reviewing with cloud confirmation"}
            {" — "}{elapsed}s elapsed.
            {stage === "on_device" && " Image review can take up to 2 minutes, even after background warm-up."}
          </p>
          <button className="underline" onClick={() => request.current?.abort()}>
            Cancel area suggestions
          </button>
        </div>
      )}
      {error && <p role="status">{error}</p>}
      {proposals.length > 0 && <button onClick={() => setReviewOpen(true)} className="rounded-lg border border-teal-300 bg-teal-50 px-4 py-2 font-semibold text-teal-900">Review suggested areas ({proposals.length})</button>}
      {proposals.length > 0 && reviewOpen && (
        <SetupDialog title="Review suggested areas" onCancel={() => setReviewOpen(false)}>
          <div className="space-y-2"><RouteBadge route={source.startsWith('cloud') ? 'in_cloud' : 'on_device'}/><p>Nothing is saved yet. Adjust each outline before using it. Bed and sofa suggestions include a little space above the furniture for a resting body. Keep surrounding floor outside the outline.</p></div>
          <div className="relative mx-auto max-w-xl">
            <img src={frame} alt="Frame used for proposed areas" />
            <ZoneOverlay zones={proposals} />
          </div>
          <ul>
            {proposals.map((z) => (
              <li key={z.id} className="my-3 flex flex-wrap items-center gap-2 rounded-lg border border-teal-200 bg-white p-2">
                <input
                  aria-label="Proposed area name"
                  value={z.name}
                  onChange={(e) =>
                    setProposals((p) =>
                      p.map((a) =>
                        a.id === z.id ? { ...a, name: e.target.value } : a,
                      ),
                    )
                  }
                  className="min-w-0 w-full rounded border p-2"
                />
                <span>{z.type}</span>
                <button aria-label={`Adjust ${z.name} outline`} onClick={() => setEditing(z)} className="rounded-md bg-teal-100 px-2 py-1 font-semibold text-teal-900">Adjust outline</button>
                <button
                  onClick={() => {
                    onApply([z]);
                    setProposals((p) => p.filter((a) => a.id !== z.id));
                  }}
                  disabled={!z.name.trim()}
                  className="font-semibold"
                >
                  Use area
                </button>
                <button
                  onClick={() =>
                    setProposals((p) => p.filter((a) => a.id !== z.id))
                  }
                >
                  Discard
                </button>
              </li>
            ))}
          </ul>
          <button onClick={() => setReviewOpen(false)} className="rounded-lg border px-4 py-2">Done reviewing</button>
        </SetupDialog>
      )}
      {editing && <ZoneShapeEditor key={editing.id} zone={editing} image={frame} onCancel={() => setEditing(null)} onSave={updated => {setProposals(p => p.map(z => z.id === updated.id ? updated : z));setEditing(null);}}/>}
    </section>
  );
}
