import { useEffect, useRef, useState } from "react";
import type { Zone } from "@contract/types";
import type { Track } from "@/types/app";
import { zonesAt } from "@/detect/zones";
import type { PeopleStore, PeopleState, FaceSample } from "./types";
import { FACE_MODEL } from "./types";
import { matchFace, similarity } from "./matching";
import type { Human } from "@vladmandic/human";
let engine: Promise<Human> | undefined;
export async function faceEngine() {
  if (!engine)
    engine = import("@vladmandic/human")
      .then(async ({ Human }) => {
        const h = new Human({
          backend: "webgl",
          modelBasePath: "/face-models/",
          cacheSensitivity: 0,
          skipAllowed: false,
          filter: { enabled: false },
          body: { enabled: false },
          hand: { enabled: false },
          object: { enabled: false },
          segmentation: { enabled: false },
          gesture: { enabled: false },
          face: {
            enabled: true,
            detector: {
              maxDetected: 4,
              minConfidence: 0.7,
              minSize: 40,
              rotation: true,
            },
            mesh: { enabled: true },
            description: { enabled: true },
            iris: { enabled: false },
            emotion: { enabled: false },
            antispoof: { enabled: false },
            liveness: { enabled: false },
            gear: { enabled: false },
            attention: { enabled: false },
          },
        });
        await h.load();
        return h;
      })
      .catch((e) => {
        engine = undefined;
        throw e;
      });
  return engine;
}
export function usePeopleState(store: PeopleStore) {
  const [state, setState] = useState<PeopleState>({
    enabled: false,
    people: [],
    pending: [],
  });
  useEffect(() => store.watch(setState), [store]);
  return state;
}
export interface VisibleFace {
  box: [number, number, number, number];
  name: string;
  trackId?: string;
  sample: FaceSample;
}
export function useFaceRecognition(
  store: PeopleStore,
  getVideo: () => HTMLVideoElement | null,
  getTracks: () => Track[],
  active: boolean,
  /** Called when an approved person's face is matched next to a body track. */
  onMatch?: (m: { trackId: string; personId: string; name: string }) => void,
  getZones?: () => Zone[],
) {
  const state = usePeopleState(store),
    latest = useRef({ state, getVideo, getTracks, active, onMatch, getZones });
  latest.current = { state, getVideo, getTracks, active, onMatch, getZones };
  const [faces, setFaces] = useState<VisibleFace[]>([]),
    [status, setStatus] = useState("Off");
  useEffect(() => {
    if (!state.enabled || !active) {
      setFaces([]);
      setStatus(state.enabled ? "Paused" : "Off");
      return;
    }
    let stopped = false,
      busy = false;
    const seen: number[][] = [];
    const scan = async () => {
      const current = latest.current,
        video = current.getVideo();
      if (
        stopped ||
        busy ||
        !current.active ||
        !current.state.enabled ||
        !video?.videoWidth ||
        video.readyState < 2 ||
        video.paused
      )
        return;
      busy = true;
      try {
        if (!engine) setStatus("Loading local face model…");
        const h = await faceEngine();
        if (stopped) return;
        let syncError = "";
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = Math.round(
          (640 * video.videoHeight) / video.videoWidth,
        );
        canvas
          .getContext("2d")!
          .drawImage(video, 0, 0, canvas.width, canvas.height);
        const result = await h.detect(canvas);
        if (import.meta.env.DEV) console.debug('[face-check]', JSON.stringify({
          frame: [canvas.width, canvas.height],
          faces: result.face.map(face => ({ width: face.box[2], height: face.box[3], score: face.boxScore, embeddingLength: face.embedding?.length })),
        }));
        if (stopped || !latest.current.active || !latest.current.state.enabled)
          return;
        const visible: VisibleFace[] = [];
        for (const face of result.face) {
          if (
            !face.embedding ||
            face.embedding.length !== 1024 ||
            face.boxScore < 0.7
          )
            continue;
          const [x, y, w, height] = face.box;
          if (w < 40 || height < 40) continue;
          const box: [number, number, number, number] = [
            x / canvas.width,
            y / canvas.height,
            w / canvas.width,
            height / canvas.height,
          ];
          const cx = box[0] + box[2] / 2,
            cy = box[1] + box[3] / 2;
          const activeZones = latest.current.getZones?.() ?? [];
          if (zonesAt([cx, cy], activeZones).some((z) => z.type === "ignore")) {
            continue;
          }
          const crop = document.createElement("canvas");
          crop.width = 96;
          crop.height = 96;
          crop
            .getContext("2d")!
            .drawImage(canvas, x, y, w, height, 0, 0, 96, 96);
          const sample = {
            embedding: [...face.embedding],
            thumbnail: crop.toDataURL("image/jpeg", 0.65),
            model: FACE_MODEL,
          };
          crop.width = 0;
          crop.height = 0;
          const match = matchFace(sample, latest.current.state.people);
          const near = latest.current
            .getTracks()
            .filter(
              (t) => t.lostForMs === 0 && t.landmarks[0]?.visibility > 0.5,
            )
            .map((t) => ({
              id: t.id,
              d: Math.hypot(t.landmarks[0]!.x - cx, t.landmarks[0]!.y - cy),
            }))
            .sort((a, b) => a.d - b.d);
          const trackId =
            near[0] &&
            near[0].d < 0.12 &&
            (!near[1] || near[1].d - near[0].d > 0.04)
              ? near[0].id
              : undefined;
          if (match && trackId) {
            latest.current.onMatch?.({ trackId, personId: match.person.id, name: match.person.name });
          }
          visible.push({
            box,
            name: match
              ? "Possible match: " + match.person.name
              : "Unassigned face",
            trackId,
            sample,
          });
          // Only unknown candidates enter review. Known identities never train themselves.
          if (
            !match &&
            !seen.some((e) => similarity(e, sample.embedding) > 0.82) &&
            !latest.current.state.pending.some(
              (p) => similarity(p.embedding, sample.embedding) > 0.82,
            )
          ) {
            if (
              stopped ||
              !latest.current.active ||
              !latest.current.state.enabled
            )
              return;
            try {
              await store.observe(sample);
              seen.push(sample.embedding);
              if (seen.length > 20) seen.shift();
            } catch (e) {
              syncError =
                "Review queue: " + (e instanceof Error ? e.message : String(e));
            }
          }
        }
        if (!stopped) {
          setFaces(visible);
          setStatus(syncError || "Local face matching active");
        }
        canvas.width = 0;
        canvas.height = 0;
      } catch (e) {
        if (!stopped)
          setStatus(
            "Face matching: " + (e instanceof Error ? e.message : String(e)),
          );
      } finally {
        busy = false;
      }
    };
    void scan();
    const timer = window.setInterval(() => void scan(), 3000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [store, state.enabled, active]);
  return { state, faces, status };
}
