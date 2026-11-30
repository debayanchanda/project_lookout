/**
 * Core Home Hub real-time vision, detection, rule, note, and hybrid-AI
 * orchestration pipeline (Spec §5–§10, §29.3 Rule A, Review Focus #1).
 *
 * Key safety invariants:
 *  - Rule A: Strong falls (poseScore >= 0.8), slow-floor falls, privacy-mode falls,
 *    help gestures, absence, and stillness alerts fire IMMEDIATELY and deterministically
 *    from Tier 1 pose tracking — NEVER blocked by AI availability, latency, or errors.
 *  - If `router.checkFall` throws, an episode alert is still guaranteed with
 *    `decision: 'unconfirmed'`.
 *  - Review Focus #1: When the Hub tab becomes hidden, `hubStatus` is immediately
 *    beaten with `state: 'limited'`; when visible again, `fallDetector.tickAt(clock.now())`
 *    runs immediately so overdue 60 s no-movement / 120 s backstops fire without
 *    waiting for new video frames.
 */
import type { Posture, Zone } from '@contract/types';
import {
  systemClock,
  type AppConfig,
  type Availability,
  type Clock,
  type CoverageHealth,
  type DetectorEvent,
  type Episode,
  type FallVerdict,
  type FeatureSample,
  type Policy,
  type PoseFrame,
  type PrivacyController,
  type RuleDoc,
  type Track,
} from '@/types/app';
import type { HybridRouter } from '@/ai/router';
import type { AlertService } from '@/alerts/alertService';
import type { LookoutRepos } from '@/data/repos';
import { AbsenceTimer } from '@/detect/absence';
import { EpisodeManager } from '@/detect/episodes';
import { FallDetector } from '@/detect/fall';
import { HelpDetector } from '@/detect/help';
import { StillDetector } from '@/detect/still';
import { ZoneTracker, zonesAt } from '@/detect/zones';
import { HUB_VERSION } from '@/hub/heartbeat';
import { effectiveRules, RuleEngine, type CounterStore, type CountUpdate, type RuleCounter } from '@/rules/engine';
import { DurationTracker } from '@/detect/dwell';
import { ZoneOccupancy } from '@/detect/occupancy';
import { VisualCheckScheduler } from '@/rules/visualChecks';
import { IdentityBinder, type BoundIdentity, type IdentityObservation } from '@/people/identity';
import type { NoteWriter } from '@/timeline/notes';
import { formatHomeTime } from '@/timeline/timeParse';
import { CoverageMonitor } from '@/vision/coverage';
import {
  clearFeatureCache,
  computeFeatures,
  formatPoseContext,
} from '@/vision/features';
import { FrameRingBuffer, PrivacyModeError, type BufferedFrame, type GrabbedFrame } from '@/vision/frameGrab';
import { FOCUS_PROMPT_NOTE, bboxToRect, focusForTarget, type FrameFocus } from '@/vision/crop';
import { TRACK_LOST_MS, Tracker } from '@/vision/tracker';
import { TrackingContinuity } from '@/vision/continuity';
import { ActivityRecognizer } from '@/activity/recognizer';
import { activityLabel, type ActivityState, type ObjectFrame } from '@/activity/types';

export interface PipelineSnapshot {
  tracks: Track[];
  featuresByTrack: Record<string, FeatureSample>;
  /** Current activity per visible track (absent when none is evident). */
  activitiesByTrack: Record<string, ActivityState>;
  /** Counting rules' current windows ("bathroom visits tonight: 3"). */
  ruleCounters: RuleCounter[];
  /** Enrolled people recognized on tracks (face recognition), by track id. */
  identitiesByTrack: Record<string, BoundIdentity>;
  openEpisodes: Episode[];
  coverage: CoverageHealth;
  fps: number;
  lastFrameAt: number;
  privacyActive: boolean;
  tabHidden: boolean;
}

export interface PipelineDeps {
  clock?: Clock;
  source: AsyncIterable<PoseFrame>;
  router: HybridRouter;
  alerts: AlertService;
  noteWriter: NoteWriter;
  repos: LookoutRepos;
  config: AppConfig;
  homeId: string;
  getZones: () => Zone[];
  getRules?: () => RuleDoc[];
  getPolicy: () => Policy;
  getTimezone?: () => string;
  privacy: PrivacyController;
  /** Captures the current camera image; with `focus`, a crop around the target person. */
  grabFrame?: (request?: { focus?: FrameFocus }) => Promise<GrabbedFrame | null>;
  /** Crops an already-buffered JPEG to a focus region; null when unsupported. */
  cropFrame?: (base64: string, focus: FrameFocus) => Promise<GrabbedFrame | null>;
  /** Latest on-device object detection (activity layer); null/absent = pose cues only. */
  getObjects?: () => ObjectFrame | null;
  /** Activity recognizer tuning (e.g. shorter sleep threshold in demos). */
  activityOptions?: ConstructorParameters<typeof ActivityRecognizer>[0];
  /** Persists counting-rule counters across hub reloads (e.g. localStorage). */
  counterStore?: CounterStore;
  onNoteError?: (error: unknown) => void;
  onSnapshot?: (snap: PipelineSnapshot) => void;
  onEvent?: (ev: DetectorEvent) => void;
  onEpisodeOpened?: (ep: Episode) => void;
  onEpisodeReviewed?: (ep: Episode, verdict: FallVerdict) => void;
  onAlertCreated?: (alertId: string, ep?: Episode) => void;
  onVisibilityWarning?: (hidden: boolean) => void;
  hubId?: string;
  reportVisibilityHeartbeat?: boolean;
  manageHomeAbsence?: boolean;
  hasPresenceOnOtherCameras?: () => boolean;
  getAiAvailability?: () => Availability;
  /** Periodic monotonic watchdog interval (ms) for stalled cameras & overdue backstops (default 2000; 0 disables). */
  watchdogIntervalMs?: number;
}

export interface PipelineController {
  start(): Promise<void>;
  stop(): void;
  resetTracking?(): void;
  handleVisibilityChange(hidden: boolean): void;
  getSnapshot(): PipelineSnapshot;
  /** A recognized face matched an enrolled person near this track. */
  observeIdentity?(obs: Omit<IdentityObservation, 't'>): void;
}

const MAX_FEATURE_HISTORY = 150;
const FPS_WINDOW_SIZE = 20;
const FRAME_GRAB_INTERVAL_MS = 1800;
const STRONG_POSE_THRESHOLD = 0.8;
/** At most this many history images are prepared for a fall review (router samples from them). */
const MAX_FALL_HISTORY_FRAMES = 12;

/** Evenly samples `items` down to `max`, always keeping the newest `keepLatest`. */
export function sampleHistory<T>(items: T[], max: number, keepLatest = 3): T[] {
  if (items.length <= max) return items.slice();
  const tail = items.slice(-Math.min(keepLatest, max));
  const head = items.slice(0, items.length - tail.length);
  const want = max - tail.length;
  const picked: T[] = [];
  for (let i = 0; i < want; i++) {
    picked.push(head[Math.floor((i * head.length) / want)]!);
  }
  return [...picked, ...tail];
}

let nextFeatureCacheNamespace = 0;

function primaryZoneName(hitZones: Zone[]): string | undefined {
  if (hitZones.length === 0) return undefined;
  return (
    hitZones.find((z) => z.type === 'normal')?.name ??
    hitZones.find((z) => z.type === 'exit')?.name ??
    hitZones[0]?.name
  );
}

export function createPipeline(deps: PipelineDeps): PipelineController {
  const clock = deps.clock ?? systemClock;
  const hubId = deps.hubId ?? 'hub-local';
  const featureCacheNamespace = nextFeatureCacheNamespace++;
  const featureCacheId = (id: string) => `${featureCacheNamespace}:${id}`;

  let tracker = new Tracker();
  let continuity = new TrackingContinuity();
  let zoneTracker = new ZoneTracker();
  let fallDetector = new FallDetector(deps.config.detect);
  const episodeManager = new EpisodeManager();
  let helpDetector = new HelpDetector({
    helpHoldSec: deps.config.detect.helpHoldSec,
  });
  let absenceTimer = new AbsenceTimer({
    timezone: deps.getTimezone?.() ?? 'UTC',
  });
  let stillDetector = new StillDetector({
    stillMin: deps.config.detect.stillMin,
    timezone: deps.getTimezone?.() ?? 'UTC',
  });
  const RULE_TICK_MS = 5_000;
  let lastRuleTickAt = -Infinity;
  const onCount = (update: CountUpdate) => {
    if (stopped) return;
    const rule = deps.getRules?.().find(r => r.id === update.counter.ruleId);
    const clause = rule?.compiled.clauses[update.counter.clauseIndex];
    if (!rule || !clause) return;
    const tz = deps.getTimezone?.() ?? 'UTC';
    const epochMs = update.event.detectedAt ?? clock.epochMs();
    enqueueNote(() => deps.noteWriter.onCount(update, clause, epochMs, tz));
  };
  const newRuleEngine = () => new RuleEngine({ onCount, ...(deps.counterStore ? { store: deps.counterStore } : {}) });
  let ruleEngine = newRuleEngine();
  let durations = new DurationTracker();
  const occupancy = new ZoneOccupancy();
  const identities = new IdentityBinder();
  /** Events produced asynchronously (AI visual checks), handled with the next frame. */
  let asyncEvents: DetectorEvent[] = [];
  const visualChecks = new VisualCheckScheduler({
    router: deps.router,
    grabForTarget: (trackId) => grabForTarget(trackId),
    getPolicy: () => effectivePolicy(),
    emit: (ev) => { if (!stopped) asyncEvents.push(ev); },
  });
  /** Areas named by active rules: only these get "unattended / away" notes. */
  const ruleAreas = (): Set<string> => new Set(
    effectiveRules(deps.getRules?.() ?? [])
      .filter(r => r.state === 'active')
      .flatMap(r => r.compiled?.clauses ?? [])
      .map(c => (c.zone_name ?? '').trim().toLowerCase())
      .filter(Boolean),
  );
  let activities = new ActivityRecognizer(deps.activityOptions);
  let activitiesByTrack: Record<string, ActivityState> = {};
  const frameRingBuffer = new FrameRingBuffer({
    maxFrames: 61,
    minIntervalMs: FRAME_GRAB_INTERVAL_MS,
    privacy: deps.privacy,
  });
  const coverageMonitor = new CoverageMonitor();

  const featureHistories = new Map<string, FeatureSample[]>();
  const lastZoneByTrack = new Map<string, string | undefined>();
  const presentTrackIds = new Set<string>();
  /** First sighting and visible-frame count per track, to ignore brief ghost detections. */
  const trackSightings = new Map<string, { first: number; frames: number }>();
  /** A track becomes a person (arrivals, areas, activities, notes) after this much evidence.
   *  Misplaced pose estimates can persist ~1.7 s (seen on the real fall clip), so 2 s; the
   *  frame minimum stays low so a slow, busy device (a few FPS) is not delayed further.
   *  Safety detectors (fall, help, stillness) still see every track from its first frame. */
  const CONFIRM_FRAMES = 3;
  const CONFIRM_MS = 2000;
  const notifiedAlertIds = new Set<string>();
  const pendingTasks = new Set<Promise<unknown>>();

  let tracks: Track[] = [];
  let featuresByTrack: Record<string, FeatureSample> = {};
  let frameTimestamps: number[] = [];
  let fps = 0;
  let lastFrameAt = -1;
  let lastFrameClockAt = -1;
  let lastMeanLuma = 128;
  let lastMeanVisibility = 1;
  let lastFrameGrabAt = -Infinity;
  const lastTrackingReviewAt = new Map<string, number>();
  let generation = 0;
  let lastZone: string | undefined;
  let lastExitZone: string | undefined;
  let wasInBed = false;
  let tabHidden = false;
  let stopped = false;
  let started = false;

  let activeIterator: AsyncIterator<PoseFrame> | null = null;
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let noteTickPending = false;
  let noteChain: Promise<unknown> = Promise.resolve();
  let backstopChain: Promise<unknown> = Promise.resolve();
  let visibilityListenerAttached = false;

  let coverage: CoverageHealth = {
    state: deps.privacy.active() ? 'privacy' : 'monitoring',
    fps: 0,
    frameAgeMs: Infinity,
    meanLuma: 128,
    visibility: 1,
  };

  function trackTask<T>(promise: Promise<T>): Promise<T> {
    pendingTasks.add(promise);
    void promise.finally(() => {
      pendingTasks.delete(promise);
    });
    return promise;
  }

  function enqueueNote(fn: () => Promise<unknown>, onSettled?: () => void): void {
    const queuedGeneration = generation;
    const next = noteChain
      .then(()=>{if (!stopped && generation===queuedGeneration && !deps.privacy.active()) return fn();})
      .catch(error => deps.onNoteError?.(error)).finally(onSettled);
    noteChain = next;
    trackTask(next);
  }

  function emitAlertCreatedOnce(alertId: string, ep?: Episode): void {
    if (notifiedAlertIds.has(alertId)) return;
    notifiedAlertIds.add(alertId);
    deps.onAlertCreated?.(alertId, ep);
  }

  function computeFps(frameT: number): number {
    frameTimestamps.push(frameT);
    if (frameTimestamps.length > FPS_WINDOW_SIZE) {
      frameTimestamps.shift();
    }
    if (frameTimestamps.length < 2) {
      return 15;
    }
    const spanMs = frameTimestamps[frameTimestamps.length - 1]! - frameTimestamps[0]!;
    if (spanMs <= 0) {
      return 15;
    }
    return Math.round((((frameTimestamps.length - 1) * 1000) / spanMs) * 10) / 10;
  }

  function getSnapshot(): PipelineSnapshot {
    return {
      tracks: tracks.map((t) => ({
        ...t,
        hipCenter: [t.hipCenter[0], t.hipCenter[1]] as [number, number],
        bbox: { ...t.bbox },
      })),
      featuresByTrack: { ...featuresByTrack },
      activitiesByTrack: { ...activitiesByTrack },
      ruleCounters: ruleEngine.getCounters(),
      identitiesByTrack: identities.all(),
      openEpisodes: episodeManager.getActive(),
      coverage: { ...coverage },
      fps,
      lastFrameAt,
      privacyActive: deps.privacy.active(),
      tabHidden,
    };
  }

  function effectivePolicy(): Policy {
    const base = deps.getPolicy();
    return {
      ...base,
      privacy: base.privacy || deps.privacy.active(),
    };
  }

  async function safeGrabFrameOnce(focus?: FrameFocus): Promise<GrabbedFrame | null> {
    if (!deps.grabFrame || deps.privacy.active()) {
      frameRingBuffer.clear();
      return null;
    }
    try {
      const grabbed = await (focus ? deps.grabFrame({ focus }) : deps.grabFrame());
      if (!grabbed || deps.privacy.active()) {
        if (deps.privacy.active()) frameRingBuffer.clear();
        return null;
      }
      return grabbed;
    } catch (err) {
      if (err instanceof PrivacyModeError) {
        frameRingBuffer.clear();
      }
      return null;
    }
  }

  /** Focus region for a target track: its current box plus any boxes from buffered history. */
  function focusForTrack(trackId: string, history: BufferedFrame[] = [], pad?: number): FrameFocus | undefined {
    const boxes = history.map(f => f.boxes?.[trackId]).filter((b): b is NonNullable<typeof b> => Boolean(b));
    const current = tracks.find(tr => tr.id === trackId);
    if (current) boxes.push(current.bbox);
    return focusForTarget(boxes, { trackId, ...(pad !== undefined ? { pad } : {}) });
  }

  /** Grabs a fresh image focused on `trackId` when it is visible; otherwise the full scene. */
  async function grabForTarget(trackId: string | undefined): Promise<GrabbedFrame | null> {
    const visible = trackId ? tracks.find(tr => tr.id === trackId && tr.lostForMs === 0) : undefined;
    const focus = visible ? focusForTrack(visible.id) : undefined;
    if (focus) {
      const cropped = await safeGrabFrameOnce(focus);
      if (cropped) return cropped;
    }
    return safeGrabFrameOnce();
  }

  async function maybeBufferFrame(frameT: number, visible: Track[] = []): Promise<void> {
    if (!deps.grabFrame || deps.privacy.active()) {
      if (deps.privacy.active()) frameRingBuffer.clear();
      return;
    }
    if (frameT - lastFrameGrabAt < FRAME_GRAB_INTERVAL_MS) {
      return;
    }
    const grabbed = await safeGrabFrameOnce();
    if (grabbed) {
      lastFrameGrabAt = frameT;
      const boxes = Object.fromEntries(visible.map(tr => [tr.id, { ...tr.bbox }]));
      frameRingBuffer.push({ ...grabbed, t: frameT, boxes });
    }
  }

  async function runFallAiEnrichment(
    ep: Episode,
    frames: string[],
    latestFrame: string | null,
    policy: Policy,
    focusNote = '',
  ): Promise<void> {
    const reviewGeneration = generation;
    let verdict: FallVerdict;
    try {
      verdict = await deps.router.checkFall({
        frames,
        poseScore: ep.poseScore,
        poseContext: ep.poseContext + ` Target track ${ep.trackId}, last hip position normalized x=${ep.lastPosition[0].toFixed(2)}, y=${ep.lastPosition[1].toFixed(2)}. Review this person only; another standing person does not prove recovery. If the target cannot be distinguished, answer unclear.${focusNote ? ' ' + focusNote : ''}`,
        policy,
      });
    } catch {
      // Rule A: router errors must NEVER suppress or block a fall alert.
      verdict = {
        action: ep.reason === 'tracking_lost' ? 'watch' : 'alert',
        decision: 'unconfirmed',
        steps: [
          {
            task: 'fall_check',
            route: 'pose_only',
            reason: 'no_on_device',
            result: 'router_error',
            at: clock.epochMs(),
          },
        ],
      };
    }

    try {
      if (reviewGeneration !== generation || stopped || !episodeManager.get(ep.id) || (ep.reason === 'tracking_lost' && episodeManager.get(ep.id)?.status === 'resolved')) return;
      const alertId = await deps.alerts.onFallEnriched(ep, verdict, latestFrame);
      if (alertId) {
        episodeManager.updateStatus(ep.id, 'alerted', { alertId });
        const updatedEp = episodeManager.get(ep.id) ?? {
          ...ep,
          alertId,
          status: 'alerted' as const,
        };
        emitAlertCreatedOnce(alertId, updatedEp);
      } else if (!episodeManager.get(ep.id)?.alertId) {
        episodeManager.updateStatus(ep.id, 'watching');
      }
      deps.onEpisodeReviewed?.(ep, verdict);
    } catch {
      // Do not propagate unhandled rejection out of background AI enrichment.
    }
  }

  async function handlePossibleFall(ev: DetectorEvent, epochMs: number): Promise<void> {
    const eventGeneration = generation;
    const sample = featuresByTrack[ev.trackId];
    const lastPos: [number, number] = sample
      ? [sample.hipX, sample.hipY]
      : [0.5, 0.5];
    const poseScore = ev.poseScore ?? 0.85;
    const reason: Episode['reason'] =
      ev.type === 'tracking_lost' ? 'tracking_lost' : ev.detail === 'slow_floor'
        ? 'slow_floor'
        : ev.detail === 'lost_sight_after_drop'
          ? 'lost_sight_after_drop'
          : ev.detail === 'posture_collapse' ? 'posture_collapse' : 'fast_drop';

    const lowHoldSec =
      reason === 'slow_floor'
        ? deps.config.detect.slowFloorSec
        : deps.config.detect.lowHoldSec;
    const poseContext = ev.type === 'tracking_lost'
      ? 'Tracking was lost inside the frame without an observed exit. This may be occlusion or a fall. Compare the recent images; do not assume a fall from missing landmarks.'
      : sample
      ? formatPoseContext(sample, ev.zone, lowHoldSec)
      : `pose: possible fall (${reason})${ev.zone ? `, zone: ${ev.zone}` : ''}`;

    const ep = episodeManager.open({
      id: ev.episodeId,
      trackId: ev.trackId,
      openedAt: ev.t,
      detectedAt: ev.detectedAt ?? epochMs,
      lastPosition: lastPos,
      zone: ev.zone,
      poseScore,
      poseContext,
      status: 'open',
      reason,
    });

    deps.onEpisodeOpened?.(ep);

    // A sustained low posture after a drop/collapse requests a check-in immediately;
    // absent AI must not silently suppress this movement-based signal.
    const privacyNow = deps.privacy.active();
    const shouldAlertImmediately =
      ep.poseScore >= STRONG_POSE_THRESHOLD ||
      (privacyNow && ep.reason !== 'tracking_lost') ||
      ep.reason === 'slow_floor' || ep.reason === 'posture_collapse' || ep.reason === 'fast_drop';

    if (shouldAlertImmediately) {
      trackTask(deps.alerts.onFallImmediate(ep, ep.reason === 'posture_collapse' || (ep.reason === 'fast_drop' && ep.poseScore < STRONG_POSE_THRESHOLD) ? 'check_in' : 'unconfirmed').then((alertId) => {
        episodeManager.updateStatus(ep.id, 'alerted', { alertId });
        ep.alertId = alertId;
        ep.status = 'alerted';
        emitAlertCreatedOnce(alertId, episodeManager.get(ep.id) ?? ep);
      }).catch(() => {
        // Keep going so enrichment/backstops still attempt alert creation.
      }));
    }

    // Gather recent local history; the router samples at most six images for cloud review.
    let history: BufferedFrame[] = [];
    if (!deps.privacy.active()) {
      history = frameRingBuffer.getFrames();
      if (history.length === 0) {
        const grabbed = await safeGrabFrameOnce();
        if (grabbed) {
          lastFrameGrabAt = ev.t;
          frameRingBuffer.push({ ...grabbed, t: ev.t });
          history = [{ ...grabbed, t: ev.t }];
        }
      }
    }
    history = sampleHistory(history, MAX_FALL_HISTORY_FRAMES);
    let frames = history.map(f => f.base64);
    // Include a current image even after pose tracking stopped seeing the person.
    // The full-scene version is kept for the caregiver snapshot.
    let latestScene: string | null = null;
    if (!deps.privacy.active()) {
      const current = await safeGrabFrameOnce();
      if (current) {
        latestScene = current.base64;
        frames = [...frames, current.base64];
      }
    }

    // Person-centric framing. History images share one crop (the union of the target's
    // recent boxes, each outlined where the person was then) so motion stays comparable;
    // the current image is cropped tightly around where the person is now.
    // Any failed history crop keeps the full-scene history.
    const lost = ev.type === 'tracking_lost';
    const historyFocus = frames.length > 0 ? focusForTrack(ev.trackId, history, lost ? 0.6 : undefined) : undefined;
    const currentFocus = lost ? historyFocus : focusForTrack(ev.trackId) ?? historyFocus;
    let focusNote = '';
    if (historyFocus && currentFocus && latestScene && !deps.privacy.active()) {
      const currentCrop = await safeGrabFrameOnce(currentFocus);
      if (currentCrop) {
        const historyCrops = deps.cropFrame
          ? await Promise.all(history.map(f => {
              const box = f.boxes?.[ev.trackId];
              const perFrame: FrameFocus = { ...historyFocus, outline: box ? bboxToRect(box) : undefined };
              return deps.cropFrame!(f.base64, perFrame).catch(() => null);
            }))
          : [];
        const allCropped = historyCrops.length === history.length && historyCrops.every(Boolean);
        frames = allCropped
          ? [...historyCrops.map(c => c!.base64), currentCrop.base64]
          // No cropper: full-scene history for context, then the focused current image last.
          : [...frames, currentCrop.base64];
        focusNote = allCropped
          ? FOCUS_PROMPT_NOTE
          : 'The final image is cropped around the target person, outlined with a green box.';
      }
    }
    if (eventGeneration !== generation || stopped) return;
    const policy = effectivePolicy();
    const latestFrame = latestScene ?? (frames.length > 0 ? frames[frames.length - 1]! : null);

    // Launch AI verification asynchronously so vision & Rule A never block on inference.
    const epForAi = episodeManager.get(ep.id) ?? ep;
    trackTask(runFallAiEnrichment(epForAi, frames, latestFrame, policy, focusNote));
  }

  function handleBackstopEvent(
    ev: DetectorEvent,
    decision: 'backstop_2min' | 'no_movement_60s' | 'lost_sight_after_drop',
    epochMs: number,
  ): void {
    const next = backstopChain
      .then(async () => {
        let ep = ev.episodeId ? episodeManager.get(ev.episodeId) : undefined;
        if (!ep) {
          const sample = featuresByTrack[ev.trackId];
          ep = episodeManager.open({
            id: ev.episodeId,
            trackId: ev.trackId,
            openedAt: ev.t,
            detectedAt: ev.detectedAt ?? epochMs,
            lastPosition: sample ? [sample.hipX, sample.hipY] : [0.5, 0.5],
            zone: ev.zone,
            poseScore: ev.poseScore ?? 0.85,
            poseContext: ev.detail ?? ev.type,
            status: 'open',
            reason:
              ev.type === 'lost_sight_after_drop'
                ? 'lost_sight_after_drop'
                : 'fast_drop',
          });
          deps.onEpisodeOpened?.(ep);
        }

        const alertId = await deps.alerts.onFallBackstop(ep, decision);
        episodeManager.updateStatus(ep.id, 'alerted', { alertId });
        emitAlertCreatedOnce(alertId, episodeManager.get(ep.id) ?? { ...ep, alertId, status: 'alerted' });
      })
      .catch(() => {
        // Never allow backstop error to break the pipeline.
      });
    backstopChain = next;
    trackTask(next);
  }

  function evaluateCustomRules(ev: DetectorEvent, epochMs: number, tz: string): boolean {
    if (!deps.getRules) return false;
    const allRules = effectiveRules(deps.getRules());

    // Locked fall/help rules use the direct safety paths; duration rules use their configured thresholds.
    const customRules = allRules.filter((r) => !r.builtIn ||
      (!r.locked && (ev.type === 'absence' || ev.type === 'still_too_long')));
    if (customRules.length === 0) return false;

    const matches = ruleEngine.onEvent(ev, {
      rules: customRules,
      tz,
      nowEpochMs: epochMs,
    });

    for (const match of matches) {
      if (match.visualQuestions.length === 0) {
        const onlyBuiltIns = match.matchedRuleIds.every((id) =>
          customRules.some((r) => r.id === id && r.builtIn));
        trackTask(
          (onlyBuiltIns && ev.type === 'absence'
            ? deps.alerts.onAbsence(ev, tz)
            : onlyBuiltIns && ev.type === 'still_too_long'
              ? deps.alerts.onStill(ev)
              : deps.alerts.onRuleMatch(match))
            .then((alertId) => {emitAlertCreatedOnce(alertId);trackTask(reviewIncident(alertId,ev).catch(()=>{}));})
            .catch(() => {}),
        );
        continue;
      }

      // P1 visual rule check via HybridRouter
      trackTask(
        (async () => {
          if (deps.privacy.active()) return;
          // A fresh image matches the triggering event; a buffered one may predate it by ~2 s.
          const grabbed = await grabForTarget(ev.type === 'absence' ? undefined : ev.trackId);
          let frame = grabbed?.base64 ?? null;
          if (!frame) {
            const buffered = frameRingBuffer.getBase64Frames();
            frame = buffered.length > 0 ? buffered[buffered.length - 1]! : null;
          }
          if (!frame) return;

          const sample = featuresByTrack[ev.trackId];
          const contextParts = [sample ? formatPoseContext(sample, ev.zone) : '', grabbed?.focus ? FOCUS_PROMPT_NOTE : '']
            .filter(Boolean);
          const poseContext = contextParts.length > 0 ? contextParts.join(' ') : undefined;
          const policy = effectivePolicy();

          for (const vq of match.visualQuestions) {
            try {
              const res = await deps.router.checkVisualRule({
                frame,
                question: vq.question,
                poseContext,
                policy,
              });
              if (res.answer === 'yes') {
                const alertId = await deps.alerts.onRuleMatch(match, res.reason, res.steps);
                emitAlertCreatedOnce(alertId);
                return;
              }
            } catch {
              // Ignore failed visual rule check; do not fire unverified visual rule.
            }
          }
        })(),
      );
    }
    return matches.length > 0;
  }

  async function reviewIncident(alertId:string, ev:DetectorEvent):Promise<void> {
    const epoch = generation;
    if (deps.privacy.active()) return;
    // The review questions describe a person's help gesture, absence or stillness; other
    // rule events (areas, counts, AI-checked activities) have nothing for them to check.
    if (ev.type !== 'help_gesture' && ev.type !== 'absence' && ev.type !== 'still_too_long') return;
    const current = await grabForTarget(ev.type === 'absence' ? undefined : ev.trackId);
    if (!current || stopped || epoch!==generation) return;
    const sample=featuresByTrack[ev.trackId];
    const question=ev.type==='help_gesture' ? 'Is the target person visibly holding a hand raised to request attention?' : ev.type==='absence' ? 'Is nobody visible in this camera view?' : 'Is the target person visibly stationary or resting?';
    const result=await deps.router.checkVisualRule({frame:current.base64,question,expectedAnswer:'yes',
      poseContext:'CV event: '+ev.type+'. Target track '+ev.trackId+(sample?' at hip x='+sample.hipX.toFixed(2)+', y='+sample.hipY.toFixed(2):'')+'. Do not substitute another person for the target. A single image cannot confirm duration.'+(current.focus?' '+FOCUS_PROMPT_NOTE:''),policy:effectivePolicy()});
    if(stopped || epoch!==generation)return;
    await deps.repos.alerts.update(deps.homeId,alertId,{route:{steps:result.steps}});
  }

  async function handleDetectorEvent(ev: DetectorEvent): Promise<void> {
    // Attribute the event to a recognized person ("Mom"), if any.
    if (!ev.personName) {
      const who = identities.get(ev.trackId, clock.now());
      if (who) { ev.personId = who.personId; ev.personName = who.name; }
    }
    const epochMs = ev.detectedAt ?? clock.epochMs();
    const tz = deps.getTimezone?.() ?? 'UTC';
    const sample = featuresByTrack[ev.trackId];
    const posture: Posture | undefined = ev.posture ?? sample?.posture;

    // Fill the fine stance for posture rules ("when she reclines").
    if (ev.stance === undefined && featuresByTrack[ev.trackId]?.stance) ev.stance = featuresByTrack[ev.trackId]!.stance;
    // Minute-by-minute duration events feed rules only; they are not news for the UI.
    if (ev.type !== 'zone_dwell' && ev.type !== 'posture_hold' && ev.type !== 'zone_vacant') deps.onEvent?.(ev);

    switch (ev.type) {
      case 'possible_fall':
        await handlePossibleFall(ev, epochMs);
        break;

      case 'tracking_lost':
        if (ev.t - (lastTrackingReviewAt.get(ev.trackId) ?? -Infinity) >= 30_000 && !episodeManager.getActive().some(ep => ep.trackId === ev.trackId)) {
          lastTrackingReviewAt.set(ev.trackId, ev.t);
          await handlePossibleFall({ ...ev, poseScore: 0.4 }, epochMs);
        }
        break;

      case 'tracking_restored':
        for (const ep of episodeManager.getActive().filter(ep => ep.trackId === ev.trackId && ep.reason === 'tracking_lost' && !ep.alertId)) {
          episodeManager.resolve(ep.id);
        }
        break;

      case 'fall_backstop':
        handleBackstopEvent(ev, 'backstop_2min', epochMs);
        break;

      case 'no_movement':
        handleBackstopEvent(ev, 'no_movement_60s', epochMs);
        break;

      case 'lost_sight_after_drop':
        handleBackstopEvent(ev, 'lost_sight_after_drop', epochMs);
        break;

      case 'fall_resolved':
        if (ev.episodeId) {
          const timeStr = formatHomeTime(epochMs, tz);
          episodeManager.resolve(ev.episodeId);
          trackTask(
            deps.alerts
              .resolveEpisode(ev.episodeId, `got up at ${timeStr}`)
              .catch(() => {}),
          );
        }
        break;

      case 'help_gesture':
        trackTask(
          deps.alerts
            .onHelp({ ...ev, detectedAt: epochMs })
            .then((alertId) => {emitAlertCreatedOnce(alertId);trackTask(reviewIncident(alertId,ev).catch(()=>{}));})
            .catch(() => {}),
        );
        break;

      case 'absence':
        if (deps.getRules) break;
        trackTask(
          deps.alerts
            .onAbsence({ ...ev, detectedAt: epochMs }, tz)
            .then((alertId) => {emitAlertCreatedOnce(alertId);trackTask(reviewIncident(alertId,ev).catch(()=>{}));})
            .catch(() => {}),
        );
        break;

      case 'still_too_long':
        if (deps.getRules) break;
        trackTask(
          deps.alerts
            .onStill({ ...ev, detectedAt: epochMs })
            .then((alertId) => {emitAlertCreatedOnce(alertId);trackTask(reviewIncident(alertId,ev).catch(()=>{}));})
            .catch(() => {}),
        );
        break;

      default:
        break;
    }

    // "Counter unattended 10:02–10:15": only for areas a rule cares about.
    if (ev.type === 'zone_reoccupied' && ev.zone && ruleAreas().has(ev.zone.trim().toLowerCase())) {
      enqueueNote(() => deps.noteWriter.onAway({ ...ev, detectedAt: epochMs }, tz));
    }

    const matchedRule = evaluateCustomRules(ev, epochMs, tz);
    // Minute-by-minute duration observations drive thresholds, not repeated timeline entries.
    if (deps.getRules && !matchedRule &&
        (ev.type === 'absence' || ev.type === 'still_too_long')) return;

    enqueueNote(() =>
      deps.noteWriter.onEvent(
        { ...ev, detectedAt: epochMs },
        { epochMs, posture, zone: ev.zone },
      ),
    );
  }

  async function processFrame(frame: PoseFrame): Promise<void> {
    const epochMs = clock.epochMs();
    const zones = deps.getZones();
    const tz = deps.getTimezone?.() ?? 'UTC';
    const privacyActive = deps.privacy.active();

    if (privacyActive) {
      frameRingBuffer.clear();
    }

    lastFrameAt = frame.t;
    lastFrameClockAt = clock.now();
    fps = computeFps(frame.t);
    if (typeof frame.meanLuma === 'number' && Number.isFinite(frame.meanLuma)) {
      lastMeanLuma = frame.meanLuma;
    }

    const rawTracks = tracker.update(frame);
    tracks = rawTracks.filter(
      (tr) =>
        Boolean(episodeManager.getByTrack(tr.id)) ||
        !zonesAt(tr.hipCenter, zones).some((z) => z.type === 'ignore'),
    );

    const visibleTracks = tracks.filter((tr) => tr.lostForMs === 0);
    const activeTrackIds = new Set(tracks.map((tr) => tr.id));
    const events: DetectorEvent[] = asyncEvents;
    asyncEvents = [];
    const occupiedAreas = new Set<string>();
    const checkSubjects: Array<{ trackId: string; zones: string[] }> = [];

    // Buffer a frame periodically while someone is visible or an episode is active.
    if (visibleTracks.length > 0 || episodeManager.getActive().length > 0) {
      await maybeBufferFrame(frame.t, visibleTracks);
    }

    // Track arrivals & per-track features/detectors
    let visSum = 0;
    let primaryPosture: Posture | undefined;
    let primaryZone: string | undefined;
    let anyoneLyingInBed = false;

    for (const tr of visibleTracks) {
      const history = featureHistories.get(tr.id) ?? [];
      const sample = computeFeatures({ ...tr, id: featureCacheId(tr.id) }, history, {
        lowTorsoDeg: deps.config.detect.lowTorsoDeg,
        aspectRatio: frame.aspectRatio,
      });
      history.push(sample);
      if (history.length > MAX_FEATURE_HISTORY) {
        history.shift();
      }
      featureHistories.set(tr.id, history);
      featuresByTrack[tr.id] = sample;

      visSum += sample.visibility;

      const hitZones = zonesAt([sample.hipX, sample.hipY], zones);
      const zoneName = primaryZoneName(hitZones);
      lastZoneByTrack.set(tr.id, zoneName);

      if (zoneName) {
        lastZone = zoneName;
      }
      const exitHit = hitZones.find((z) => z.type === 'exit');
      if (exitHit) {
        lastExitZone = exitHit.name;
      }
      // Lying, or sitting/reclining on the bed: disappearing from there (e.g. under the
      // covers) is going to bed, not an unexplained absence.
      if (hitZones.some((z) => z.type === 'bed') && (sample.low || sample.posture === 'sitting')) {
        anyoneLyingInBed = true;
      }

      if (primaryPosture === undefined) {
        primaryPosture = sample.posture;
        primaryZone = zoneName;
      }

      const sighting = trackSightings.get(tr.id) ?? { first: frame.t, frames: 0 };
      sighting.frames += 1;
      trackSightings.set(tr.id, sighting);
      const confirmed = sighting.frames >= CONFIRM_FRAMES && frame.t - sighting.first >= CONFIRM_MS;

      if (confirmed && !presentTrackIds.has(tr.id)) {
        presentTrackIds.add(tr.id);
        events.push({
          type: 'person_arrived',
          trackId: tr.id,
          t: frame.t,
          detectedAt: epochMs,
          zone: zoneName,
          posture: sample.posture,
        });
        // Back through a doorway they left by: one "away" span.
        events.push(...occupancy.onPersonArrived(hitZones.find(z => z.type === 'exit'), tr.id, frame.t, epochMs));
      }
      if (confirmed) {
        for (const z of hitZones) occupiedAreas.add(z.name);
        checkSubjects.push({ trackId: tr.id, zones: hitZones.map(z => z.name) });
      }

      if (confirmed) events.push(...zoneTracker.update(tr.id, [sample.hipX, sample.hipY], zones, frame.t));
      events.push(...fallDetector.step(tr.id, sample, zones));
      events.push(...helpDetector.step(tr.id, tr.landmarks, frame.t, zoneName));
      if (deps.getRules && confirmed) {
        events.push(...durations.step(tr.id, frame.t, epochMs, hitZones.map(z => z.name), sample.posture, sample.stance));
      }
      events.push(...stillDetector.step(tr.id, sample, zones, epochMs, {
        timezone: tz, observeDuration: Boolean(deps.getRules),
      }));

      // Activity layer: describes what the person is doing; never drives safety alerts.
      if (!confirmed) continue;
      const activity = activities.step({
        trackId: tr.id,
        t: frame.t,
        landmarks: tr.landmarks,
        posture: sample.posture,
        stance: sample.stance,
        motionEnergy: sample.motionEnergy,
        zoneTypes: hitZones.map(z => z.type),
        objects: deps.privacy.active() ? null : deps.getObjects?.() ?? null,
      });
      if (activity.current) activitiesByTrack[tr.id] = activity.current;
      else delete activitiesByTrack[tr.id];
      if (activity.changed) {
        events.push({
          type: 'activity_change',
          trackId: tr.id,
          t: frame.t,
          detectedAt: epochMs,
          zone: zoneName,
          posture: sample.posture,
          detail: activity.changed.to
            ? `${activityLabel(activity.changed.to)} (${activity.changed.to.evidence.join('; ')})`
            : 'Previous activity no longer evident.',
          activity: activity.changed.to,
        });
      }
    }

    // Synchronize inherited/moved episodes with EpisodeManager
    for (const openSnap of fallDetector.getOpenEpisodes()) {
      const managed = episodeManager.get(openSnap.episodeId);
      if (managed) {
        if (managed.trackId !== openSnap.trackId) {
          episodeManager.reassignTrack(
            openSnap.episodeId,
            openSnap.trackId,
            openSnap.lastPosition,
          );
        } else {
          episodeManager.updatePosition(
            openSnap.episodeId,
            openSnap.lastPosition,
            openSnap.zone,
          );
        }
      }
    }

    // Reconcile lost tracks in FallDetector
    events.push(...fallDetector.stepLostTracks(tracks, frame.t, zones));
    events.push(...continuity.update(tracks, frame.t, zones));

    // Emit person_left when a previously present track disappears or is lost > 1.5 s
    for (const prevId of Array.from(presentTrackIds)) {
      const current = tracks.find((t) => t.id === prevId);
      if (!current || current.lostForMs > TRACK_LOST_MS) {
        presentTrackIds.delete(prevId);
        events.push({
          type: 'person_left',
          trackId: prevId,
          t: frame.t,
          detectedAt: epochMs,
          zone: lastZoneByTrack.get(prevId),
        });
        const lastArea = lastZoneByTrack.get(prevId);
        occupancy.onPersonLeft(zones.find(z => z.name === lastArea), prevId, frame.t, epochMs);
        visualChecks.clearTrack(prevId, frame.t, epochMs);
      }
    }

    // Prune caches for fully removed tracks
    for (const trackId of Array.from(featureHistories.keys())) {
      if (!activeTrackIds.has(trackId)) {
        featureHistories.delete(trackId);
        delete featuresByTrack[trackId];
        lastZoneByTrack.delete(trackId);
        clearFeatureCache(featureCacheId(trackId));
        zoneTracker.clearTrack(trackId);
        helpDetector.clearTrack(trackId);
        stillDetector.clearTrack(trackId);
        durations.clearTrack(trackId);
        activities.clearTrack(trackId);
        trackSightings.delete(trackId);
        identities.clearTrack(trackId, clock.now());
        delete activitiesByTrack[trackId];
      }
    }

    // Area occupancy (anyone): "unattended for N min" rules and away spans.
    events.push(...occupancy.update(frame.t, epochMs, zones, occupiedAreas));
    // Open-vocabulary activities: at most one AI visual check in flight.
    if (deps.getRules && !privacyActive) {
      visualChecks.step(frame.t, epochMs, tz, effectiveRules(deps.getRules()), checkSubjects);
    }

    const anyoneVisible = visibleTracks.length > 0;
    if (anyoneLyingInBed) {
      wasInBed = true;
    } else if (anyoneVisible) {
      wasInBed = false;
    }

    if (deps.manageHomeAbsence !== false) {
      const homePresence = anyoneVisible || Boolean(deps.hasPresenceOnOtherCameras?.());
      events.push(...absenceTimer.onPresence(homePresence, frame.t, epochMs, {
        lastZone,
        lastExitZone,
        wentToBed: !homePresence && wasInBed,
        timezone: tz,
        observeDuration: Boolean(deps.getRules),
      }));
    }

    for (const ev of events) {
      await handleDetectorEvent(ev);
    }

    // Rule clock: roll counting windows over and run end-of-window ("fewer than") checks.
    if (deps.getRules && frame.t - lastRuleTickAt >= RULE_TICK_MS) {
      lastRuleTickAt = frame.t;
      const due = ruleEngine.tick({ rules: effectiveRules(deps.getRules()), tz, nowEpochMs: epochMs });
      for (const match of due) {
        trackTask(deps.alerts.onRuleMatch(match).then(id => emitAlertCreatedOnce(id)).catch(() => {}));
      }
    }

    lastMeanVisibility =
      visibleTracks.length > 0 ? visSum / visibleTracks.length : 1;

    coverage = coverageMonitor.evaluate({
      fps,
      lastFrameAt: frame.t,
      now: frame.t,
      meanLuma: lastMeanLuma,
      visibility: lastMeanVisibility,
      privacyActive,
      tabHidden,
    });

    // Coalesce frame ticks while a write/model request is pending; never build a 15 FPS backlog.
    if (!noteTickPending) {
      noteTickPending = true;
      const subjects = visibleTracks.filter(tr => presentTrackIds.has(tr.id)).map(tr=>({trackId:tr.id,personId:identities.get(tr.id)?.personId,personName:identities.get(tr.id)?.name,posture:featuresByTrack[tr.id]!.posture,stance:featuresByTrack[tr.id]!.stance,activity:activitiesByTrack[tr.id],motionEnergy:featuresByTrack[tr.id]!.motionEnergy,zone:lastZoneByTrack.get(tr.id),focus:focusForTrack(tr.id)}));
      enqueueNote(async () => {
        await deps.noteWriter.tick(frame.t, epochMs, {
          personVisible: anyoneVisible, posture: primaryPosture, zone: primaryZone, subjects,
        });
      }, () => { noteTickPending = false; });
    }

    deps.onSnapshot?.(getSnapshot());
  }

  function handleVisibilityChange(hidden: boolean): void {
    tabHidden = hidden;

    const nowMonotonic = clock.now();
    coverage = coverageMonitor.evaluate({
      fps,
      lastFrameAt: lastFrameAt >= 0 ? lastFrameAt : nowMonotonic,
      now: lastFrameAt >= 0 ? Math.max(nowMonotonic, lastFrameAt) : nowMonotonic,
      meanLuma: lastMeanLuma,
      visibility: lastMeanVisibility,
      privacyActive: deps.privacy.active(),
      tabHidden,
    });

    deps.onVisibilityWarning?.(hidden);
    deps.onSnapshot?.(getSnapshot());

    if (hidden) {
      if (deps.reportVisibilityHeartbeat === false) return;
      // Review Focus #1: immediately report `limited` hubStatus when Hub tab hides.
      const ai = deps.getAiAvailability?.() ?? {
        text: 'unavailable',
        image: 'unavailable',
      };
      const beatPromise = deps.repos.hubStatus
        .beat(deps.homeId, {
          hubId,
          state: 'limited',
          camera: lastFrameAt >= 0 ? 'ok' : 'offline',
          ai,
          fps: Math.max(0, Math.min(240, Math.round(fps * 10) / 10)),
          version: HUB_VERSION,
        })
        .catch(() => {
          // Ignore transient Firestore failures while tab is backgrounding.
        });
      trackTask(beatPromise);
      return;
    }

    // Review Focus #1: tab returned -> evaluate monotonic timers immediately so
    // overdue 60 s no-movement / 120 s backstops fire without waiting for frames.
    const overdue = fallDetector.tickAt(nowMonotonic);
    for (const ev of overdue) {
      trackTask(
        handleDetectorEvent(ev).catch(() => {
          // Keep processing remaining overdue events.
        }),
      );
    }
  }

  const onDocumentVisibilityChange = () => {
    if (typeof document !== 'undefined') {
      handleVisibilityChange(document.hidden);
    }
  };

  function attachVisibilityListener(): void {
    if (visibilityListenerAttached || typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', onDocumentVisibilityChange);
    visibilityListenerAttached = true;
  }

  function detachVisibilityListener(): void {
    if (!visibilityListenerAttached || typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', onDocumentVisibilityChange);
    visibilityListenerAttached = false;
  }

  const watchdogIntervalMs = deps.watchdogIntervalMs ?? 2000;

  function runWatchdogTick(): void {
    if (stopped || lastFrameAt < 0 || lastFrameClockAt < 0) return;
    const stallMs = Math.max(0, clock.now() - lastFrameClockAt);
    if (stallMs < watchdogIntervalMs) return;

    const effectiveNow = lastFrameAt + stallMs;
    const prevState = coverage.state;
    const prevReason = coverage.reason;
    const prevFps = fps;
    if (stallMs >= 5_000) {
      fps = 0;
    }

    coverage = coverageMonitor.evaluate({
      fps,
      lastFrameAt,
      now: effectiveNow,
      meanLuma: lastMeanLuma,
      visibility: lastMeanVisibility,
      privacyActive: deps.privacy.active(),
      tabHidden,
    });

    const overdue = fallDetector.tickAt(effectiveNow);
    for (const ev of overdue) {
      trackTask(
        handleDetectorEvent(ev).catch(() => {
          // Keep processing remaining overdue events.
        }),
      );
    }

    if (
      coverage.state !== prevState ||
      coverage.reason !== prevReason ||
      fps !== prevFps
    ) {
      deps.onSnapshot?.(getSnapshot());
    }
  }

  function startWatchdog(): void {
    if (watchdogTimer !== null || watchdogIntervalMs <= 0) return;
    watchdogTimer = setInterval(runWatchdogTick, watchdogIntervalMs);
  }

  function stopWatchdog(): void {
    if (watchdogTimer === null) return;
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }

  return {
    async start(): Promise<void> {
      if (started) return;
      started = true;
      stopped = false;
      attachVisibilityListener();
      startWatchdog();

      const iterator = deps.source[Symbol.asyncIterator]();
      activeIterator = iterator;

      try {
        while (!stopped) {
          const step = await iterator.next();
          if (stopped || step.done) {
            break;
          }
          await processFrame(step.value);
        }
      } finally {
        activeIterator = null;
        stopWatchdog();
        detachVisibilityListener();
        // Wait for any in-flight AI enrichment, backstop, or note writes to settle cleanly.
        while (pendingTasks.size > 0) {
          const snapshot = Array.from(pendingTasks);
          await Promise.allSettled(snapshot);
        }
      }
    },

    stop(): void {
      stopped = true;
      generation += 1;
      stopWatchdog();
      detachVisibilityListener();
      if (activeIterator && typeof activeIterator.return === 'function') {
        void activeIterator.return().catch(() => {});
      }
      frameRingBuffer.clear();
      for (const id of featureHistories.keys()) clearFeatureCache(featureCacheId(id));
    },

    resetTracking(): void {
      generation += 1;
      tracker = new Tracker();
      continuity = new TrackingContinuity();
      zoneTracker = new ZoneTracker();
      fallDetector = new FallDetector(deps.config.detect);
      helpDetector = new HelpDetector({ helpHoldSec: deps.config.detect.helpHoldSec });
      absenceTimer = new AbsenceTimer({ timezone: deps.getTimezone?.() ?? 'UTC' });
      stillDetector = new StillDetector({ stillMin: deps.config.detect.stillMin, timezone: deps.getTimezone?.() ?? 'UTC' });
      ruleEngine = newRuleEngine();
      durations = new DurationTracker();
      occupancy.reset();
      identities.reset();
      visualChecks.reset();
      asyncEvents = [];
      activities = new ActivityRecognizer(deps.activityOptions);
      activitiesByTrack = {};
      episodeManager.clear();
      for (const id of featureHistories.keys()) clearFeatureCache(featureCacheId(id));
      featureHistories.clear(); lastZoneByTrack.clear(); presentTrackIds.clear(); trackSightings.clear();
      frameRingBuffer.clear(); tracks = []; featuresByTrack = {};
      frameTimestamps = []; fps = 0; lastFrameAt = -1; lastFrameClockAt = -1;
      lastFrameGrabAt = -Infinity; lastTrackingReviewAt.clear();
      lastZone = undefined; lastExitZone = undefined; wasInBed = false;
    },

    handleVisibilityChange,

    observeIdentity(obs) {
      if (stopped || deps.privacy.active()) return;
      identities.observe({ ...obs, t: clock.now() });
    },

    getSnapshot,
  };
}
