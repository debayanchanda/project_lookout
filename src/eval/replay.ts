/**
 * Replays a labeled pose stream through the real Hub pipeline (tracker, features,
 * detectors, episodes, alerts, notes) with in-memory repos and a recording AI router.
 *
 * Nothing here touches Firebase, the camera, or a model: the router abstains
 * ("unclear") so the scores measure the deterministic CV layer, and every AI image
 * request is captured so framing (crops) can be scored too.
 */
import type { Posture } from '@contract/types';
import type { HybridRouter } from '@/ai/router';
import { createAlertService } from '@/alerts/alertService';
import { CONFIG_DEFAULTS } from '@/data/config';
import { createMemoryRepos } from '@/data/repos';
import { createPrivacyController } from '@/hub/commandHandler';
import { createPipeline } from '@/hub/pipeline';
import { NoteWriter } from '@/timeline/notes';
import type { AppConfig, BoundingBox, Clock, DetectorEvent, Policy, Stance } from '@/types/app';
import { clearFeatureCache } from '@/vision/features';
import type { FrameFocus } from '@/vision/crop';
import type { EvalScenario } from './types';
import type { ActivityKind, ObjectFrame } from '@/activity/types';

export interface TrackSample {
  t: number;
  trackId: string;
  posture: Posture;
  stance?: Stance;
  activity?: ActivityKind;
  hipX: number;
  bbox?: BoundingBox;
}

export interface AiImageRequest {
  task: 'fall_check' | 'visual_rule' | 'frame_grab';
  t: number;
  trackId?: string;
  focus?: FrameFocus;
}

export interface ReplayResult {
  scenario: string;
  samples: TrackSample[];
  events: DetectorEvent[];
  alertTypes: string[];
  imageRequests: AiImageRequest[];
  durationMs: number;
}

const POLICY: Policy = {
  cloudFramesAllowed: true,
  privacy: false,
  strictLocal: false,
  cloudCapReached: false,
  frameCapReached: false,
};

function abstainingRouter(record: (r: AiImageRequest) => void, now: () => number): HybridRouter {
  return {
    async checkFall(input) {
      record({ task: 'fall_check', t: now() });
      void input;
      return { action: 'watch', decision: 'unconfirmed', steps: [] };
    },
    async checkVisualRule() {
      record({ task: 'visual_rule', t: now() });
      return { answer: 'unclear', reason: 'eval', steps: [] };
    },
    async askText() {
      return { value: undefined, route: 'pose_only', steps: [], latencyMs: 0 } as never;
    },
    async writeNote() {
      return { route: 'pose_only', steps: [], latencyMs: 0 };
    },
  };
}

function latestObjects(frames: ObjectFrame[], now: number): ObjectFrame | null {
  let found: ObjectFrame | null = null;
  for (const f of frames) {
    if (f.t > now) break;
    found = f;
  }
  return found;
}

export async function replayScenario(
  scenario: EvalScenario,
  opts: { config?: AppConfig } = {},
): Promise<ReplayResult> {
  clearFeatureCache();
  const config = opts.config ?? CONFIG_DEFAULTS;
  let nowMs = 0;
  const epoch0 = 1_764_410_000_000;
  const clock: Clock = { now: () => nowMs, epochMs: () => epoch0 + nowMs };

  const repos = createMemoryRepos();
  const homeId = `eval-${scenario.name}`;
  const privacy = createPrivacyController(null, clock);
  const imageRequests: AiImageRequest[] = [];
  const router = abstainingRouter(r => imageRequests.push(r), () => nowMs);
  const alerts = createAlertService({
    repos,
    homeId,
    getSettings: () => ({ cloudFramesAllowed: true, alertImagesEnabled: false, strictLocal: false }),
    privacy,
    clock,
    notifyBrowser: false,
  });
  const noteWriter = new NoteWriter({ repos, homeId, clock });

  const samples: TrackSample[] = [];
  const events: DetectorEvent[] = [];

  async function* source() {
    for (const frame of scenario.frames) {
      nowMs = frame.t;
      yield frame;
    }
  }

  const pipeline = createPipeline({
    clock,
    source: source(),
    router,
    alerts,
    noteWriter,
    repos,
    config,
    homeId,
    getZones: () => scenario.zones,
    getPolicy: () => POLICY,
    getTimezone: () => 'UTC',
    privacy,
    grabFrame: async (request) => {
      imageRequests.push({
        task: 'frame_grab',
        t: nowMs,
        ...(request?.focus ? { focus: request.focus, trackId: request.focus.trackId } : {}),
      });
      return { base64: 'ZXZhbA==', bytes: 4, ...(request?.focus ? { focus: request.focus } : {}) };
    },
    cropFrame: async (_base64, focus) => ({ base64: 'Y3JvcA==', bytes: 4, focus }),
    ...(scenario.objects ? { getObjects: () => latestObjects(scenario.objects!, nowMs) } : {}),
    ...(scenario.activityOptions ? { activityOptions: scenario.activityOptions } : {}),
    onEvent: (ev) => events.push(ev),
    onSnapshot: (snap) => {
      for (const tr of snap.tracks) {
        if (tr.lostForMs > 0) continue;
        const f = snap.featuresByTrack[tr.id];
        if (!f) continue;
        samples.push({ t: snap.lastFrameAt, trackId: tr.id, posture: f.posture, stance: f.stance, activity: snap.activitiesByTrack[tr.id]?.kind, hipX: f.hipX, bbox: tr.bbox });
      }
    },
  });

  await pipeline.start();

  const alertTypes: string[] = [];
  const unsub = repos.alerts.watch(homeId, list => {
    alertTypes.splice(0, alertTypes.length, ...list.map(a => a.type));
  });
  unsub();

  const last = scenario.frames[scenario.frames.length - 1];
  return {
    scenario: scenario.name,
    samples,
    events,
    alertTypes,
    imageRequests,
    durationMs: last ? last.t : 0,
  };
}
