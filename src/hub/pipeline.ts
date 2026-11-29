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
import { RuleEngine } from '@/rules/engine';
import type { NoteWriter } from '@/timeline/notes';
import { formatHomeTime } from '@/timeline/timeParse';
import { CoverageMonitor } from '@/vision/coverage';
import {
  clearFeatureCache,
  computeFeatures,
  formatPoseContext,
} from '@/vision/features';
import { FrameRingBuffer, PrivacyModeError } from '@/vision/frameGrab';
import { TRACK_LOST_MS, Tracker } from '@/vision/tracker';

export interface PipelineSnapshot {
  tracks: Track[];
  featuresByTrack: Record<string, FeatureSample>;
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
  grabFrame?: () => Promise<{ base64: string; bytes: number } | null>;
  onSnapshot?: (snap: PipelineSnapshot) => void;
  onEvent?: (ev: DetectorEvent) => void;
  onEpisodeOpened?: (ep: Episode) => void;
  onAlertCreated?: (alertId: string, ep?: Episode) => void;
  onVisibilityWarning?: (hidden: boolean) => void;
  hubId?: string;
  getAiAvailability?: () => Availability;
}

export interface PipelineController {
  start(): Promise<void>;
  stop(): void;
  handleVisibilityChange(hidden: boolean): void;
  getSnapshot(): PipelineSnapshot;
}

const MAX_FEATURE_HISTORY = 150;
const FPS_WINDOW_SIZE = 20;
const FRAME_GRAB_INTERVAL_MS = 1800;
const STRONG_POSE_THRESHOLD = 0.8;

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

  const tracker = new Tracker();
  const zoneTracker = new ZoneTracker();
  const fallDetector = new FallDetector(deps.config.detect);
  const episodeManager = new EpisodeManager();
  const helpDetector = new HelpDetector({
    helpHoldSec: deps.config.detect.helpHoldSec,
  });
  const absenceTimer = new AbsenceTimer({
    timezone: deps.getTimezone?.() ?? 'UTC',
  });
  const stillDetector = new StillDetector({
    stillMin: deps.config.detect.stillMin,
    timezone: deps.getTimezone?.() ?? 'UTC',
  });
  const ruleEngine = new RuleEngine();
  const frameRingBuffer = new FrameRingBuffer({
    maxFrames: 3,
    minIntervalMs: FRAME_GRAB_INTERVAL_MS,
    privacy: deps.privacy,
  });
  const coverageMonitor = new CoverageMonitor();

  const featureHistories = new Map<string, FeatureSample[]>();
  const lastZoneByTrack = new Map<string, string | undefined>();
  const presentTrackIds = new Set<string>();
  const notifiedAlertIds = new Set<string>();
  const pendingTasks = new Set<Promise<unknown>>();

  let tracks: Track[] = [];
  let featuresByTrack: Record<string, FeatureSample> = {};
  let frameTimestamps: number[] = [];
  let fps = 0;
  let lastFrameAt = -1;
  let lastMeanLuma = 128;
  let lastMeanVisibility = 1;
  let lastFrameGrabAt = -Infinity;
  let lastZone: string | undefined;
  let lastExitZone: string | undefined;
  let wasInBed = false;
  let tabHidden = false;
  let stopped = false;
  let started = false;

  let activeIterator: AsyncIterator<PoseFrame> | null = null;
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

  function enqueueNote(fn: () => Promise<unknown>): void {
    const next = noteChain
      .then(fn)
      .catch(() => {
        // Isolate note writer failures from safety detection.
      });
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

  async function safeGrabFrameOnce(): Promise<{ base64: string; bytes: number } | null> {
    if (!deps.grabFrame || deps.privacy.active()) {
      frameRingBuffer.clear();
      return null;
    }
    try {
      const grabbed = await deps.grabFrame();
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

  async function maybeBufferFrame(frameT: number): Promise<void> {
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
      frameRingBuffer.push({ ...grabbed, t: frameT });
    }
  }

  async function runFallAiEnrichment(
    ep: Episode,
    frames: string[],
    latestFrame: string | null,
    policy: Policy,
  ): Promise<void> {
    let verdict: FallVerdict;
    try {
      verdict = await deps.router.checkFall({
        frames,
        poseScore: ep.poseScore,
        poseContext: ep.poseContext,
        policy,
      });
    } catch {
      // Rule A: router errors must NEVER suppress or block a fall alert.
      verdict = {
        action: 'alert',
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
    } catch {
      // Do not propagate unhandled rejection out of background AI enrichment.
    }
  }

  async function handlePossibleFall(ev: DetectorEvent, epochMs: number): Promise<void> {
    const sample = featuresByTrack[ev.trackId];
    const lastPos: [number, number] = sample
      ? [sample.hipX, sample.hipY]
      : [0.5, 0.5];
    const poseScore = ev.poseScore ?? 0.85;
    const reason: Episode['reason'] =
      ev.detail === 'slow_floor'
        ? 'slow_floor'
        : ev.detail === 'lost_sight_after_drop'
          ? 'lost_sight_after_drop'
          : 'fast_drop';

    const lowHoldSec =
      reason === 'slow_floor'
        ? deps.config.detect.slowFloorSec
        : deps.config.detect.lowHoldSec;
    const poseContext = sample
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

    // Rule A (§29.3): Strong pose, slow-floor, or privacy mode fires an alert IMMEDIATELY.
    const privacyNow = deps.privacy.active();
    const shouldAlertImmediately =
      ep.poseScore >= STRONG_POSE_THRESHOLD ||
      privacyNow ||
      ep.reason === 'slow_floor';

    if (shouldAlertImmediately) {
      try {
        const alertId = await deps.alerts.onFallImmediate(ep, 'unconfirmed');
        episodeManager.updateStatus(ep.id, 'alerted', { alertId });
        ep.alertId = alertId;
        ep.status = 'alerted';
        emitAlertCreatedOnce(alertId, episodeManager.get(ep.id) ?? ep);
      } catch {
        // Keep going so enrichment/backstops still attempt alert creation.
      }
    }

    // Gather up to 3 buffered frames (or capture 1 on-demand) unless privacy mode is active.
    let frames: string[] = [];
    if (!deps.privacy.active()) {
      frames = frameRingBuffer.getBase64Frames();
      if (frames.length === 0) {
        const grabbed = await safeGrabFrameOnce();
        if (grabbed) {
          lastFrameGrabAt = ev.t;
          frameRingBuffer.push({ ...grabbed, t: ev.t });
          frames = [grabbed.base64];
        }
      }
    }
    const latestFrame = frames.length > 0 ? frames[frames.length - 1]! : null;
    const policy = effectivePolicy();

    // Launch AI verification asynchronously so vision & Rule A never block on inference.
    const epForAi = episodeManager.get(ep.id) ?? ep;
    trackTask(runFallAiEnrichment(epForAi, frames, latestFrame, policy));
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

  function evaluateCustomRules(ev: DetectorEvent, epochMs: number, tz: string): void {
    const allRules = deps.getRules?.();
    if (!allRules || allRules.length === 0) return;

    // Built-in fall, help, absence, still alerts are handled directly by Tier 1 safety paths.
    const customRules = allRules.filter((r) => !r.builtIn);
    if (customRules.length === 0) return;

    const matches = ruleEngine.onEvent(ev, {
      rules: customRules,
      tz,
      nowEpochMs: epochMs,
    });

    for (const match of matches) {
      if (match.visualQuestions.length === 0) {
        trackTask(
          deps.alerts
            .onRuleMatch(match)
            .then((alertId) => emitAlertCreatedOnce(alertId))
            .catch(() => {}),
        );
        continue;
      }

      // P1 visual rule check via HybridRouter
      trackTask(
        (async () => {
          if (deps.privacy.active()) return;
          const buffered = frameRingBuffer.getBase64Frames();
          let frame = buffered.length > 0 ? buffered[buffered.length - 1]! : null;
          if (!frame) {
            const grabbed = await safeGrabFrameOnce();
            frame = grabbed?.base64 ?? null;
          }
          if (!frame) return;

          const sample = featuresByTrack[ev.trackId];
          const poseContext = sample ? formatPoseContext(sample, ev.zone) : undefined;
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
  }

  async function handleDetectorEvent(ev: DetectorEvent): Promise<void> {
    const epochMs = ev.detectedAt ?? clock.epochMs();
    const tz = deps.getTimezone?.() ?? 'UTC';
    const sample = featuresByTrack[ev.trackId];
    const posture: Posture | undefined = ev.posture ?? sample?.posture;

    deps.onEvent?.(ev);

    switch (ev.type) {
      case 'possible_fall':
        await handlePossibleFall(ev, epochMs);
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
            .then((alertId) => emitAlertCreatedOnce(alertId))
            .catch(() => {}),
        );
        break;

      case 'absence':
        trackTask(
          deps.alerts
            .onAbsence({ ...ev, detectedAt: epochMs }, tz)
            .then((alertId) => emitAlertCreatedOnce(alertId))
            .catch(() => {}),
        );
        break;

      case 'still_too_long':
        trackTask(
          deps.alerts
            .onStill({ ...ev, detectedAt: epochMs })
            .then((alertId) => emitAlertCreatedOnce(alertId))
            .catch(() => {}),
        );
        break;

      default:
        break;
    }

    evaluateCustomRules(ev, epochMs, tz);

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
    fps = computeFps(frame.t);
    if (typeof frame.meanLuma === 'number' && Number.isFinite(frame.meanLuma)) {
      lastMeanLuma = frame.meanLuma;
    }

    tracks = tracker.update(frame);

    const visibleTracks = tracks.filter((tr) => tr.lostForMs === 0);
    const activeTrackIds = new Set(tracks.map((tr) => tr.id));
    const events: DetectorEvent[] = [];

    // Buffer a frame periodically while someone is visible or an episode is active.
    if (visibleTracks.length > 0 || episodeManager.getActive().length > 0) {
      await maybeBufferFrame(frame.t);
    }

    // Track arrivals & per-track features/detectors
    let visSum = 0;
    let primaryPosture: Posture | undefined;
    let primaryZone: string | undefined;
    let anyoneLyingInBed = false;

    for (const tr of visibleTracks) {
      const history = featureHistories.get(tr.id) ?? [];
      const sample = computeFeatures(tr, history, {
        lowTorsoDeg: deps.config.detect.lowTorsoDeg,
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
      if (hitZones.some((z) => z.type === 'bed') && sample.low) {
        anyoneLyingInBed = true;
      }

      if (primaryPosture === undefined) {
        primaryPosture = sample.posture;
        primaryZone = zoneName;
      }

      if (!presentTrackIds.has(tr.id)) {
        presentTrackIds.add(tr.id);
        events.push({
          type: 'person_arrived',
          trackId: tr.id,
          t: frame.t,
          detectedAt: epochMs,
          zone: zoneName,
          posture: sample.posture,
        });
      }

      events.push(...zoneTracker.update(tr.id, [sample.hipX, sample.hipY], zones, frame.t));
      events.push(...fallDetector.step(tr.id, sample, zones));
      events.push(...helpDetector.step(tr.id, tr.landmarks, frame.t, zoneName));
      events.push(...stillDetector.step(tr.id, sample, zones, epochMs, { timezone: tz }));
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
      }
    }

    // Prune caches for fully removed tracks
    for (const trackId of Array.from(featureHistories.keys())) {
      if (!activeTrackIds.has(trackId)) {
        featureHistories.delete(trackId);
        delete featuresByTrack[trackId];
        lastZoneByTrack.delete(trackId);
        clearFeatureCache(trackId);
        zoneTracker.clearTrack(trackId);
        helpDetector.clearTrack(trackId);
        stillDetector.clearTrack(trackId);
      }
    }

    const anyoneVisible = visibleTracks.length > 0;
    if (anyoneLyingInBed) {
      wasInBed = true;
    } else if (anyoneVisible) {
      wasInBed = false;
    }

    events.push(
      ...absenceTimer.onPresence(anyoneVisible, frame.t, epochMs, {
        lastZone,
        lastExitZone,
        wentToBed: !anyoneVisible && wasInBed,
        timezone: tz,
      }),
    );

    for (const ev of events) {
      await handleDetectorEvent(ev);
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

    enqueueNote(() =>
      deps.noteWriter.tick(frame.t, epochMs, {
        personVisible: anyoneVisible,
        posture: primaryPosture,
        zone: primaryZone,
      }),
    );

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

  return {
    async start(): Promise<void> {
      if (started) return;
      started = true;
      stopped = false;
      attachVisibilityListener();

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
      detachVisibilityListener();
      if (activeIterator && typeof activeIterator.return === 'function') {
        void activeIterator.return().catch(() => {});
      }
      frameRingBuffer.clear();
    },

    handleVisibilityChange,

    getSnapshot,
  };
}
