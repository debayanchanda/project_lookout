/**
 * Development harness: plays a video through the real hub path (MediaPipe pose, object
 * detection, pipeline, notes, alerts, rules) with AI abstaining, and records what the
 * on-device layers produced. Used from the browser console in a dev build:
 *
 *   const h = await import('/src/dev/videoHarness.ts');
 *   const r = await h.runVideo({ url: '/demos/fall.mp4' });
 */
import type { AlertDoc, NoteDoc, Zone } from '@contract/types';
import type { HybridRouter } from '@/ai/router';
import { createAlertService } from '@/alerts/alertService';
import { CONFIG_DEFAULTS } from '@/data/config';
import { createMemoryRepos, type WithId } from '@/data/repos';
import { createPrivacyController } from '@/hub/commandHandler';
import { createPipeline, type PipelineSnapshot } from '@/hub/pipeline';
import { ALL_DAYS } from '@/rules/schedule';
import { NoteWriter } from '@/timeline/notes';
import type { Clock, DetectorEvent, PoseFrame, RuleClause, RuleDoc } from '@/types/app';
import { clearFeatureCache } from '@/vision/features';
import { createObjectRunner } from '@/vision/objects';
import { createPoseRunner } from '@/vision/pose';

export interface VideoRunOptions {
  url: string;
  zones?: Zone[];
  rules?: RuleDoc[];
  playbackRate?: number;
  /** Run on-device object detection (default true). */
  objects?: boolean;
  /** Pose only: skip the pipeline (to measure raw pose throughput). */
  poseOnly?: boolean;
}

export interface VideoRunResult {
  url: string;
  durationS: number;
  frames: number;
  fps: number;
  /** Label changes over video time: "3.2s P1 standing". */
  labels: string[];
  events: string[];
  notes: string[];
  alerts: string[];
  counters: string[];
  objectsSeen: string[];
  /** Raw pose frames (t from 0), for saving as eval fixtures. */
  poseFrames: PoseFrame[];
}

const ALL = { all_day: true, start_hhmm: null, end_hhmm: null, days: [...ALL_DAYS] };

export function testRule(id: string, text: string, clause: Partial<RuleClause>): RuleDoc {
  return {
    id, text, state: 'active', cooldownMin: 1, urgent: false, createdBy: 'dev', updatedAt: 0, version: 1,
    compiled: {
      clauses: [{ event_type: 'person_present', zone_name: null, schedule: ALL, duration_min: null, visual_question: null, ...clause }],
      ambiguities: [], unsupported: [], human_summary: text,
    },
  };
}

function frameStream() {
  const queue: PoseFrame[] = [];
  let waiter: ((r: IteratorResult<PoseFrame>) => void) | null = null;
  let closed = false;
  return {
    push(f: PoseFrame) {
      if (closed) return;
      if (waiter) { const w = waiter; waiter = null; w({ value: f, done: false }); return; }
      queue.push(f);
    },
    close() {
      closed = true;
      if (waiter) { const w = waiter; waiter = null; w({ value: undefined as never, done: true }); }
    },
    iterable: {
      [Symbol.asyncIterator]: () => ({
        next: () => queue.length
          ? Promise.resolve({ value: queue.shift()!, done: false })
          : closed ? Promise.resolve({ value: undefined as never, done: true })
            : new Promise<IteratorResult<PoseFrame>>(r => { waiter = r; }),
      }),
    },
  };
}

export async function runVideo(opts: VideoRunOptions): Promise<VideoRunResult> {
  clearFeatureCache();
  const video = document.createElement('video');
  video.src = opts.url;
  video.muted = true;
  video.playsInline = true;
  video.style.cssText = 'position:fixed;right:0;bottom:0;width:320px;z-index:99999';
  document.body.appendChild(video);
  await new Promise<void>((resolve, reject) => {
    video.onloadeddata = () => resolve();
    video.onerror = () => reject(new Error(`Cannot load ${opts.url}`));
    video.load();
  });

  const clock: Clock = { now: () => performance.now(), epochMs: () => Date.now() };
  const homeId = 'video-test';
  const repos = createMemoryRepos();
  const privacy = createPrivacyController(null, clock);
  const router: HybridRouter = {
    checkFall: async () => ({ action: 'watch', decision: 'unconfirmed', steps: [] }),
    checkVisualRule: async () => ({ answer: 'unclear', reason: '', steps: [] }),
    askText: (async () => ({ value: undefined, route: 'pose_only', steps: [], latencyMs: 0 })) as never,
    writeNote: async () => ({ route: 'pose_only', steps: [], latencyMs: 0 }),
  };
  const stream = frameStream();
  const vt = () => `${video.currentTime.toFixed(1)}s`;
  const labels: string[] = [];
  const lastLabel = new Map<string, string>();
  const events: string[] = [];
  let frames = 0;
  let lastSnapshot: PipelineSnapshot | null = null;
  const objectsSeen = new Set<string>();

  const objects = opts.objects === false ? null
    : await createObjectRunner(video, {}, f => f.objects.forEach(o => objectsSeen.add(`${o.label} ${o.score.toFixed(2)}`)));
  const pipeline = createPipeline({
    clock,
    source: stream.iterable,
    router,
    repos,
    config: CONFIG_DEFAULTS,
    homeId,
    privacy,
    alerts: createAlertService({ repos, homeId, privacy, clock, notifyBrowser: false,
      getSettings: () => ({ cloudFramesAllowed: false, alertImagesEnabled: false, strictLocal: true }) }),
    noteWriter: new NoteWriter({ repos, homeId, clock, heartbeatMs: 3000 }),
    getZones: () => opts.zones ?? [],
    getRules: () => opts.rules ?? [],
    getTimezone: () => 'UTC',
    getPolicy: () => ({ cloudFramesAllowed: false, privacy: false, strictLocal: true, cloudCapReached: false, frameCapReached: false }),
    getObjects: () => objects?.latest() ?? null,
    onEvent: (ev: DetectorEvent) => {
      if (ev.type !== 'posture_change') events.push(`${vt()} ${ev.trackId} ${ev.type}${ev.zone ? ` @${ev.zone}` : ''}${ev.detail ? ` — ${ev.detail}` : ''}`);
    },
    onSnapshot: (snap) => {
      frames += 1;
      lastSnapshot = snap;
      for (const tr of snap.tracks.filter(t => t.lostForMs === 0)) {
        const f = snap.featuresByTrack[tr.id];
        const a = snap.activitiesByTrack[tr.id];
        const label = `${f?.stance ?? f?.posture ?? '?'}${a ? ` · ${a.kind}` : ''}`;
        if (lastLabel.get(tr.id) !== label) {
          lastLabel.set(tr.id, label);
          labels.push(`${vt()} ${tr.id} ${label}`);
        }
      }
    },
  });
  const done = pipeline.start();
  let poseFrames = 0;
  const recorded: PoseFrame[] = [];
  const runner = await createPoseRunner(video, { numPoses: 4, targetFps: 15, minConfidence: CONFIG_DEFAULTS.detect.minPoseConfidence },
    f => {
      poseFrames += 1;
      recorded.push({ ...f, poses: f.poses.map(p => p.map(l => ({ x: +l.x.toFixed(4), y: +l.y.toFixed(4), z: 0, visibility: +(l.visibility ?? 0).toFixed(3) }))) });
      if (!opts.poseOnly) stream.push(f);
    });
  video.playbackRate = opts.playbackRate ?? 1;
  const t0 = performance.now();
  await video.play();
  await new Promise<void>(resolve => { video.onended = () => resolve(); });
  const wallS = (performance.now() - t0) / 1000;
  runner.stop();
  objects?.stop();
  await new Promise(r => setTimeout(r, 500));
  stream.close();
  pipeline.stop();
  await done;
  video.remove();

  let notes: WithId<NoteDoc>[] = [];
  repos.notes.watchRange(homeId, 0, Number.MAX_SAFE_INTEGER, list => { notes = list; })();
  let alerts: WithId<AlertDoc>[] = [];
  repos.alerts.watch(homeId, list => { alerts = list; })();
  const snap = lastSnapshot as PipelineSnapshot | null;
  return {
    url: opts.url,
    durationS: Math.round(video.duration * 10) / 10,
    frames: opts.poseOnly ? poseFrames : frames,
    fps: Math.round(((opts.poseOnly ? poseFrames : frames) / wallS) * 10) / 10,
    labels,
    events,
    notes: notes.map(n => `${n.trackId ?? '-'} ${n.activity} | ${n.summary}${n.details ? ` | ${JSON.stringify(n.details)}` : ''}`),
    alerts: alerts.map(a => `${a.type}/${a.severity}: ${a.title} — ${a.contextLine}`),
    counters: (snap?.ruleCounters ?? []).map(c => `${c.label}: ${c.count}`),
    objectsSeen: [...objectsSeen],
    poseFrames: recorded.map(f => ({ ...f, t: Math.round(f.t - (recorded[0]?.t ?? 0)) })),
  };
}
