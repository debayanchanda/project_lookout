import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  Cpu,
  EyeOff,
  Info,
  Loader2,
  LogOut,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Video,
} from 'lucide-react';
import type { AlertDoc, AnswerDoc, NoteDoc, RouteStep } from '@contract/types';
import type {
  AiLogEntry,
  AppConfig,
  Availability,
  Clock as AppClock,
  CoverageHealth,
  Episode,
  Policy,
  PoseFrame,
} from '@/types/app';
import { getAvailability } from '@/ai/availability';
import { createModelPorts } from '@/ai/hybridClient';
import { createHybridRouter, type HybridRouter } from '@/ai/router';
import { telemetry as defaultTelemetry, type TelemetryStore } from '@/ai/telemetry';
import { createAlertService, sendBrowserNotification } from '@/alerts/alertService';
import { COPY, DECISION_LABELS, DEMO_PREVIEW_BANNER } from '@/alerts/copy';
import { LOCAL_DEMO_UID } from '@/data/auth';
import { CONFIG_DEFAULTS, loadConfig } from '@/data/config';
import { ai } from '@/data/firebase';
import {
  createMemoryRepos,
  firestoreRepos,
  msToTimestamp,
  type LookoutRepos,
  type WithId,
} from '@/data/repos';
import {
  DEMO_ASK_CHIPS,
  DEMO_STEP_ORDER,
  demoReducer,
  initialDemoState,
  type DemoState,
  type DemoStep,
} from '@/demo/demoMachine';
import {
  createDemoSeedData,
  ensureDemoHome,
  type DemoSeedData,
} from '@/demo/seed';
import { createPrivacyController } from '@/hub/commandHandler';
import {
  createPipeline,
  type PipelineController,
  type PipelineSnapshot,
} from '@/hub/pipeline';
import { askQuestion, summarizeDay } from '@/timeline/ask';
import { NoteWriter } from '@/timeline/notes';
import {
  formatHomeTime,
  homeWallClockToEpochMs,
} from '@/timeline/timeParse';
import { grabFrame } from '@/vision/frameGrab';
import {
  createPoseRunner,
  preloadPoseModel,
  type PoseRunnerHandle,
} from '@/vision/pose';
import { openSource, type VideoSourceHandle } from '@/vision/source';
import {
  AlertCard,
  AnswerBubble,
  AskBar,
  BehindTheScenesTrace,
  ChatPreview,
  Disclaimer,
  EmailPreview,
  EscalationTimeline,
  NoteRow,
  RouteBadge,
  StatusPill,
  StickFigureCanvas,
  TelemetryBar,
  Toast,
  ZoneOverlay,
  type StickFigureTrack,
} from '@/ui';

export interface DemoPageDeps {
  preloadPoseModel?: (onProgress?: (pct: number) => void) => Promise<void>;
  ensureDemoHome?: typeof ensureDemoHome;
  getAvailability?: () => Promise<Availability>;
  createPoseRunner?: typeof createPoseRunner;
  openSource?: typeof openSource;
  createPipeline?: typeof createPipeline;
  askQuestion?: typeof askQuestion;
  summarizeDay?: typeof summarizeDay;
  telemetryStore?: TelemetryStore;
  config?: AppConfig;
  initialState?: Partial<DemoState>;
  initialAlert?: WithId<AlertDoc> | null;
}

export interface DemoPageProps {
  initialDeps?: DemoPageDeps;
}

interface ChatTurn {
  id: string;
  question: string;
  answer?: Pick<
    AnswerDoc,
    'answer' | 'noteTimes' | 'confidence' | 'source' | 'latencyMs'
  > & { viaHub?: boolean };
  pending?: boolean;
  error?: string;
}

const STEP_LABELS: Record<(typeof DEMO_STEP_ORDER)[number], string> = {
  watch: 'Watch',
  fall: 'Fall',
  alert: 'Alert',
  ask: 'Ask',
  done: 'Done',
};

function createFrameStream() {
  let closed = false;
  const queue: PoseFrame[] = [];
  let waiter: ((result: IteratorResult<PoseFrame>) => void) | null = null;

  return {
    push(frame: PoseFrame) {
      if (closed) return;
      if (waiter) {
        const resolve = waiter;
        waiter = null;
        resolve({ value: frame, done: false });
        return;
      }
      if (queue.length >= 2) {
        queue.shift();
      }
      queue.push(frame);
    },
    close() {
      if (closed) return;
      closed = true;
      if (waiter) {
        const resolve = waiter;
        waiter = null;
        resolve({ value: undefined as unknown as PoseFrame, done: true });
      }
    },
    iterable: {
      [Symbol.asyncIterator](): AsyncIterator<PoseFrame> {
        return {
          next(): Promise<IteratorResult<PoseFrame>> {
            if (queue.length > 0) {
              return Promise.resolve({ value: queue.shift()!, done: false });
            }
            if (closed) {
              return Promise.resolve({
                value: undefined as unknown as PoseFrame,
                done: true,
              });
            }
            return new Promise((resolve) => {
              waiter = resolve;
            });
          },
          return(): Promise<IteratorResult<PoseFrame>> {
            closed = true;
            queue.length = 0;
            waiter = null;
            return Promise.resolve({
              value: undefined as unknown as PoseFrame,
              done: true,
            });
          },
        };
      },
    },
  };
}

function formatImageKb(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
}

function detectNonChromeBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isFirefox = /Firefox\//i.test(ua);
  const isSafariOnly = /Safari\//i.test(ua) && !/Chrome\/|Chromium\/|Edg\//i.test(ua);
  return isFirefox || isSafariOnly;
}

function getDemoSimEpochMs(seed: DemoSeedData, hour: number, minute: number): number {
  const [y, m, d] = seed.simulatedDay.split('-').map(Number);
  return homeWallClockToEpochMs(y || 2026, m || 11, d || 29, hour, minute, 0, seed.tz);
}

function createSimulatedClock(baseEpochMs: number): AppClock {
  const monoStart =
    typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    epochMs: () => {
      const elapsed =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) -
        monoStart;
      return Math.round(baseEpochMs + Math.max(0, elapsed));
    },
  };
}

function makeFallbackAlert(
  alertId: string,
  zone: string | null,
  detectedAt: number,
  steps: RouteStep[],
): WithId<AlertDoc> {
  const z = zone ?? 'living room';
  return {
    id: alertId,
    type: 'fall',
    severity: 'urgent',
    status: 'open',
    title: `Possible fall in the ${z.replace(/_/g, ' ')}`,
    contextLine: DECISION_LABELS.unconfirmed,
    zone: zone ?? undefined,
    detectedAt,
    serverAt: msToTimestamp(detectedAt),
    decision: 'unconfirmed',
    route: { steps },
    hasImage: false,
    escalationLevel: 0,
  };
}

export function DemoPage({ initialDeps }: DemoPageProps = {}) {
  const navigate = useNavigate();

  const telemetryStore = initialDeps?.telemetryStore ?? defaultTelemetry;
  const preloadFn = initialDeps?.preloadPoseModel ?? preloadPoseModel;
  const ensureDemoHomeFn = initialDeps?.ensureDemoHome ?? ensureDemoHome;
  const getAvailabilityFn = initialDeps?.getAvailability ?? getAvailability;
  const createPoseRunnerFn = initialDeps?.createPoseRunner ?? createPoseRunner;
  const openSourceFn = initialDeps?.openSource ?? openSource;
  const createPipelineFn = initialDeps?.createPipeline ?? createPipeline;
  const askQuestionFn = initialDeps?.askQuestion ?? askQuestion;
  const summarizeDayFn = initialDeps?.summarizeDay ?? summarizeDay;

  const [state, dispatch] = useReducer(demoReducer, {
    ...initialDemoState,
    ...(initialDeps?.initialState ?? {}),
  });

  const [config, setConfig] = useState<AppConfig>(
    initialDeps?.config ?? CONFIG_DEFAULTS,
  );
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [strictLocal, setStrictLocal] = useState(false);
  const [viewMode, setViewMode] = useState<'camera' | 'stick'>('camera');
  const [mobileTraceOpen, setMobileTraceOpen] = useState(false);
  const [preloadError, setPreloadError] = useState<string | null>(null);
  const [isClipPaused, setIsClipPaused] = useState(false);
  const [runNonce, setRunNonce] = useState(0);

  // Seeded demo data ready synchronously so Ask/Zones always work immediately
  const [seedData, setSeedData] = useState<DemoSeedData>(() =>
    createDemoSeedData({
      ownerUid: LOCAL_DEMO_UID,
      tz: 'Asia/Kolkata',
    }),
  );
  const reposRef = useRef<LookoutRepos>(createMemoryRepos());
  const homeIdRef = useRef<string>('demo-local-home');
  const uidRef = useRef<string>(LOCAL_DEMO_UID);
  const routerRef = useRef<HybridRouter | null>(null);

  // Live telemetry subscription
  const [traceEntries, setTraceEntries] = useState<AiLogEntry[]>(() =>
    telemetryStore.getEntries(),
  );
  const [counters, setCounters] = useState(() => telemetryStore.counters());

  // Live vision stage state
  const [snapshot, setSnapshot] = useState<PipelineSnapshot | null>(null);
  const [capturedThumb, setCapturedThumb] = useState<string | null>(null);
  const [fallCountdownMs, setFallCountdownMs] = useState(3000);
  const [activeAlert, setActiveAlert] = useState<WithId<AlertDoc> | null>(
    initialDeps?.initialAlert ?? null,
  );
  const [pendingAlertId, setPendingAlertId] = useState<string | null>(
    initialDeps?.initialAlert?.id ?? null,
  );

  // Notification permission feedback (never auto-prompted)
  const [notifStatus, setNotifStatus] = useState<
    'idle' | 'granted' | 'denied' | 'unsupported'
  >(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      return 'unsupported';
    }
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';
    return 'idle';
  });
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Step 4: Ask chat state
  const [chatTurns, setChatTurns] = useState<ChatTurn[]>([]);
  const [askPending, setAskPending] = useState(false);
  const [selectedNoteTime, setSelectedNoteTime] = useState<string | null>(null);
  const [liveNotes, setLiveNotes] = useState<NoteDoc[]>([]);

  // Refs for cleanup
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sourceHandleRef = useRef<VideoSourceHandle | null>(null);
  const poseRunnerRef = useRef<PoseRunnerHandle | null>(null);
  const pipelineRef = useRef<PipelineController | null>(null);
  const frameStreamRef = useRef<ReturnType<typeof createFrameStream> | null>(null);
  const strictLocalRef = useRef(strictLocal);
  const stateRef = useRef(state);
  const fallStartedAtMonoRef = useRef<number | null>(null);

  strictLocalRef.current = strictLocal;
  stateRef.current = state;

  const isNonChrome = useMemo(() => detectNonChromeBrowser(), []);
  const homeTz = seedData.tz;
  const demoSimClockAtFall = useMemo(
    () => getDemoSimEpochMs(seedData, 14, 2),
    [seedData],
  );
  const demoSimClockForAsk = useMemo(
    () => getDemoSimEpochMs(seedData, 19, 30),
    [seedData],
  );

  // Subscribe to telemetry store
  useEffect(() => {
    setTraceEntries(telemetryStore.getEntries());
    setCounters(telemetryStore.counters());
    return telemetryStore.subscribe(() => {
      setTraceEntries(telemetryStore.getEntries());
      setCounters(telemetryStore.counters());
    });
  }, [telemetryStore]);

  // Reset telemetry on fresh demo entry (unless test provided initialState)
  useEffect(() => {
    if (!initialDeps?.initialState) {
      telemetryStore.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load config + check browser availability on mount
  useEffect(() => {
    let active = true;
    if (!initialDeps?.config) {
      void loadConfig().then((loaded) => {
        if (active) setConfig(loaded);
      });
    }
    void getAvailabilityFn().then((avail) => {
      if (active) setAvailability(avail);
    });
    return () => {
      active = false;
    };
  }, [getAvailabilityFn, initialDeps?.config]);

  // Keep HybridRouter in sync with config / availability / telemetryStore
  const getOrCreateRouter = useCallback((): HybridRouter => {
    if (routerRef.current) return routerRef.current;
    const ports = createModelPorts(ai, config);
    const created = createHybridRouter({
      ports,
      getAvailability: getAvailabilityFn,
      config,
      telemetry: telemetryStore,
    });
    routerRef.current = created;
    return created;
  }, [config, getAvailabilityFn, telemetryStore]);

  useEffect(() => {
    routerRef.current = null;
  }, [config, getAvailabilityFn, telemetryStore]);

  // Preload pose model + ensureDemoHome
  const runPreload = useCallback(async () => {
    setPreloadError(null);
    let cancelled = false;

    const homePromise = ensureDemoHomeFn(firestoreRepos, { tz: 'Asia/Kolkata' })
      .then((res) => {
        if (cancelled) return;
        reposRef.current = res.repos;
        homeIdRef.current = res.homeId;
        uidRef.current = res.uid;
        if (res.seedData) {
          setSeedData(res.seedData);
        }
      })
      .catch(() => {
        // Fallback to local in-memory seeded repo cleanly
        const mem = createMemoryRepos();
        const seed = createDemoSeedData({ ownerUid: LOCAL_DEMO_UID, tz: 'Asia/Kolkata' });
        mem.seedRaw({
          homes: { 'demo-local-home': seed.home },
          notes: {
            'demo-local-home': Object.fromEntries(
              seed.notes.map((n, idx) => [`note-${idx + 1}`, n]),
            ),
          },
          rollups: {
            'demo-local-home': Object.fromEntries(
              seed.rollups.map((r) => [r.key, r.doc]),
            ),
          },
          alerts: {
            'demo-local-home': Object.fromEntries(
              seed.alerts.map((a) => [a.id, a.doc]),
            ),
          },
        });
        reposRef.current = mem;
        homeIdRef.current = 'demo-local-home';
        uidRef.current = LOCAL_DEMO_UID;
        setSeedData(seed);
      });

    try {
      await Promise.all([
        preloadFn((pct) => {
          if (!cancelled) {
            dispatch({ type: 'PRELOAD_PROGRESS', progress: pct });
          }
        }),
        homePromise,
      ]);
      if (!cancelled) {
        dispatch({ type: 'READY' });
      }
    } catch (err) {
      if (!cancelled) {
        const msg =
          err instanceof Error ? err.message : 'Could not load vision model.';
        setPreloadError(msg);
      }
    }

    return () => {
      cancelled = true;
    };
  }, [ensureDemoHomeFn, preloadFn]);

  useEffect(() => {
    if (state.step !== 'preload' || state.ready) return;
    void runPreload();
  }, [state.step, state.ready, runPreload]);

  // Stop all active vision/pipeline resources cleanly
  const stopStageResources = useCallback(() => {
    try {
      poseRunnerRef.current?.stop();
    } catch {
      // ignore
    }
    poseRunnerRef.current = null;

    try {
      frameStreamRef.current?.close();
    } catch {
      // ignore
    }
    frameStreamRef.current = null;

    try {
      pipelineRef.current?.stop();
    } catch {
      // ignore
    }
    pipelineRef.current = null;

    try {
      sourceHandleRef.current?.stop();
    } catch {
      // ignore
    }
    sourceHandleRef.current = null;
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopStageResources();
    };
  }, [stopStageResources]);

  // Watch active alert in repos so AI enrichment updates live in Step 2 & Step 3
  useEffect(() => {
    const targetId = state.alertId ?? pendingAlertId;
    if (!targetId) return;
    const unsub = reposRef.current.alerts.watch(homeIdRef.current, (alerts) => {
      const found = alerts.find((a) => a.id === targetId);
      if (found) {
        setActiveAlert(found);
      }
    });
    return () => {
      unsub();
    };
  }, [state.alertId, pendingAlertId]);

  // Start real video + pose runner + pipeline when entering Step 1 (watch)
  useEffect(() => {
    if (state.step !== 'watch') return;

    let cancelled = false;
    setSnapshot(null);
    setCapturedThumb(null);
    setPendingAlertId(null);
    setActiveAlert(initialDeps?.initialAlert ?? null);
    setIsClipPaused(false);
    fallStartedAtMonoRef.current = null;

    const startWatching = async () => {
      const videoEl = videoRef.current;
      if (!videoEl) return;

      stopStageResources();

      try {
        const handle = await openSourceFn(videoEl, 'clip', 'fall');
        if (cancelled) {
          handle.stop();
          return;
        }
        sourceHandleRef.current = handle;

        const stream = createFrameStream();
        frameStreamRef.current = stream;

        const privacy = createPrivacyController(null);
        const router = getOrCreateRouter();
        const simClock = createSimulatedClock(demoSimClockAtFall);

        const alertService = createAlertService({
          repos: reposRef.current,
          homeId: homeIdRef.current,
          getSettings: () => ({
            cloudFramesAllowed: !strictLocalRef.current,
            alertImagesEnabled: false,
            strictLocal: strictLocalRef.current,
          }),
          privacy,
          clock: simClock,
          notifyBrowser: true,
        });

        const noteWriter = new NoteWriter({
          repos: reposRef.current,
          homeId: homeIdRef.current,
          clock: simClock,
          simulated: true,
        });

        const pipeline = createPipelineFn({
          clock: simClock,
          source: stream.iterable,
          router,
          alerts: alertService,
          noteWriter,
          repos: reposRef.current,
          config,
          homeId: homeIdRef.current,
          getZones: () => seedData.zones,
          getRules: () => seedData.rules,
          getTimezone: () => seedData.tz,
          privacy,
          getPolicy: (): Policy => ({
            cloudFramesAllowed: !strictLocalRef.current,
            strictLocal: strictLocalRef.current,
            privacy: false,
            cloudCapReached:
              telemetryStore.counters().cloud >= config.caps.demoCloudCallsPerSession,
            frameCapReached: false,
          }),
          grabFrame: async () => {
            if (!videoRef.current || videoRef.current.videoWidth === 0) {
              return null;
            }
            try {
              return await grabFrame(videoRef.current, { longSide: 512, quality: 0.7 });
            } catch {
              return null;
            }
          },
          onSnapshot: (snap) => {
            if (!cancelled) {
              setSnapshot(snap);
            }
          },
          onEpisodeOpened: (ep: Episode) => {
            if (cancelled) return;
            fallStartedAtMonoRef.current =
              typeof performance !== 'undefined' ? performance.now() : Date.now();
            setFallCountdownMs(3000);
            dispatch({
              type: 'EPISODE_OPENED',
              episodeId: ep.id,
              zone: ep.zone,
              poseScore: ep.poseScore,
            });
            // Grab a single local preview thumbnail (never uploaded) if not strictLocal
            if (videoRef.current && videoRef.current.videoWidth > 0 && !strictLocalRef.current) {
              void grabFrame(videoRef.current, { longSide: 512, quality: 0.7 })
                .then((g) => {
                  if (!cancelled && g?.base64) {
                    setCapturedThumb(`data:image/jpeg;base64,${g.base64}`);
                  }
                })
                .catch(() => {});
            }
          },
          onAlertCreated: (alertId: string) => {
            if (cancelled) return;
            setPendingAlertId(alertId);
            void reposRef.current.alerts.get(homeIdRef.current, alertId).then((doc) => {
              if (!cancelled && doc) {
                setActiveAlert(doc);
              }
            });
          },
        });

        pipelineRef.current = pipeline;
        void pipeline.start();

        const runner = await createPoseRunnerFn(
          videoEl,
          {
            numPoses: 4,
            targetFps: 15,
            minConfidence: config.detect.minPoseConfidence,
          },
          (frame) => {
            stream.push(frame);
          },
        );
        if (cancelled) {
          runner.stop();
          return;
        }
        poseRunnerRef.current = runner;
      } catch (err) {
        if (!cancelled) {
          setToastMsg(
            err instanceof Error
              ? err.message
              : 'Could not start demo video playback.',
          );
        }
      }
    };

    void startWatching();

    return () => {
      cancelled = true;
    };
    // Only re-trigger on entering watch or explicit replay via runNonce
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.step === 'watch', runNonce]);

  // Stop vision loop once we leave watch/fall (entering alert/ask/done/no_trigger)
  useEffect(() => {
    if (state.step !== 'watch' && state.step !== 'fall') {
      stopStageResources();
    }
  }, [state.step, stopStageResources]);

  // Step 2 (fall): 3-second countdown ring + Rule A safe advance to Step 3 (alert)
  useEffect(() => {
    if (state.step !== 'fall') return;

    const nowMono = () =>
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (fallStartedAtMonoRef.current === null) {
      fallStartedAtMonoRef.current = nowMono();
    }

    const timer = window.setInterval(() => {
      if (stateRef.current.pausedByTabHidden || isClipPaused) return;
      const elapsed = nowMono() - (fallStartedAtMonoRef.current ?? nowMono());
      const remaining = Math.max(0, 3000 - elapsed);
      setFallCountdownMs(remaining);

      const hasFallCheckStep = telemetryStore
        .getEntries()
        .some((e) => e.task === 'fall_check');
      const alertReadyId = pendingAlertId ?? activeAlert?.id;

      // Advance once alert exists AND either AI step completed (after min 1.4s for readability) or 3.1s elapsed
      if (
        alertReadyId &&
        ((hasFallCheckStep && elapsed >= 1400) || elapsed >= 3100)
      ) {
        dispatch({ type: 'ALERT_CREATED', alertId: alertReadyId });
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [state.step, pendingAlertId, activeAlert?.id, isClipPaused, telemetryStore]);

  // Tab visibility pause / resume (Spec §17.3)
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const onVisChange = () => {
      const hidden = document.hidden;
      const curStep = stateRef.current.step;
      if (hidden) {
        dispatch({ type: 'TAB_HIDDEN' });
        pipelineRef.current?.handleVisibilityChange(true);
        if (videoRef.current && !videoRef.current.paused) {
          try {
            videoRef.current.pause();
          } catch {
            // ignore
          }
        }
      } else {
        dispatch({ type: 'TAB_VISIBLE' });
        pipelineRef.current?.handleVisibilityChange(false);
        if (
          videoRef.current &&
          (curStep === 'watch' || curStep === 'fall') &&
          !isClipPaused
        ) {
          void videoRef.current.play().catch(() => {});
        }
      }
    };

    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, [isClipPaused]);

  // Collect live notes from repos for Ask step
  useEffect(() => {
    const startOfDay = getDemoSimEpochMs(seedData, 0, 0);
    const endOfDay = getDemoSimEpochMs(seedData, 23, 59);
    const unsub = reposRef.current.notes.watchRange(
      homeIdRef.current,
      startOfDay,
      endOfDay,
      (notes) => {
        setLiveNotes(notes);
      },
    );
    return () => unsub();
  }, [seedData, state.step]);

  const handleVideoEnded = () => {
    if (stateRef.current.step === 'watch') {
      dispatch({ type: 'CLIP_ENDED_NO_EPISODE' });
    }
  };

  const handleTogglePauseClip = () => {
    const videoEl = videoRef.current;
    if (!videoEl) return;
    if (videoEl.paused) {
      setIsClipPaused(false);
      void videoEl.play().catch(() => {});
    } else {
      setIsClipPaused(true);
      videoEl.pause();
    }
  };

  const handleReplayClip = () => {
    stopStageResources();
    setIsClipPaused(false);
    setRunNonce((n) => n + 1);
    dispatch({ type: 'RESTART', alreadyLoaded: true });
  };

  const handleRestart = () => {
    stopStageResources();
    telemetryStore.reset();
    setChatTurns([]);
    setSelectedNoteTime(null);
    setActiveAlert(null);
    setPendingAlertId(null);
    setCapturedThumb(null);
    setIsClipPaused(false);
    setRunNonce((n) => n + 1);
    dispatch({ type: 'RESTART', alreadyLoaded: state.ready });
  };

  const handleExit = () => {
    stopStageResources();
    dispatch({ type: 'EXIT' });
    navigate('/');
  };

  const resolvedAlert: WithId<AlertDoc> = useMemo(() => {
    if (activeAlert) return activeAlert;
    const fallSteps = traceEntries.filter((e) => e.task === 'fall_check');
    return makeFallbackAlert(
      state.alertId ?? 'alert-demo-live',
      state.episodeZone,
      demoSimClockAtFall,
      fallSteps,
    );
  }, [activeAlert, state.alertId, state.episodeZone, demoSimClockAtFall, traceEntries]);

  const handleAcknowledge = async () => {
    dispatch({ type: 'ACK' });
    setActiveAlert((prev) =>
      prev
        ? {
            ...prev,
            status: 'acknowledged',
            ackBy: uidRef.current,
            ackByName: 'You (Demo)',
            ackAt: msToTimestamp(Date.now()),
          }
        : {
            ...resolvedAlert,
            status: 'acknowledged',
            ackBy: uidRef.current,
            ackByName: 'You (Demo)',
            ackAt: msToTimestamp(Date.now()),
          },
    );
    if (state.alertId) {
      try {
        await reposRef.current.alerts.acknowledge(
          homeIdRef.current,
          state.alertId,
          uidRef.current,
          'You (Demo)',
          'real',
        );
      } catch {
        // Ignore if local fallback alert ID wasn't in repo
      }
    }
  };

  const handleAllowNotifications = async () => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      setNotifStatus('unsupported');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        setNotifStatus('granted');
        sendBrowserNotification(
          resolvedAlert.title,
          `${DEMO_PREVIEW_BANNER} ${resolvedAlert.contextLine}`,
          resolvedAlert.id,
        );
        setToastMsg('Browser notification sent! Check your system notifications.');
      } else {
        setNotifStatus('denied');
      }
    } catch {
      setNotifStatus('denied');
    }
  };

  const allDayNotes: NoteDoc[] = useMemo(() => {
    if (liveNotes.length >= seedData.notes.length) {
      return liveNotes;
    }
    // Merge seed notes with any newly created live notes
    const seen = new Set(seedData.notes.map((n) => `${n.detectedAt}:${n.activity}`));
    const extras = liveNotes.filter((n) => !seen.has(`${n.detectedAt}:${n.activity}`));
    return [...seedData.notes, ...extras].sort((a, b) => a.detectedAt - b.detectedAt);
  }, [liveNotes, seedData.notes]);

  const handleAskSubmit = async (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || askPending) return;

    const turnId = `turn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setChatTurns((prev) => [...prev, { id: turnId, question: trimmed, pending: true }]);
    setAskPending(true);

    const cloudCapReached =
      telemetryStore.counters().cloud >= config.caps.demoCloudCallsPerSession;
    const router = getOrCreateRouter();

    const askTextAdapter = async (
      task: 'ask' | 'summary',
      input: { prompt: string; origin: 'hub' | 'caregiver_device' },
    ) =>
      router.askText(task, {
        ...input,
        policy: {
          cloudFramesAllowed: !strictLocal,
          strictLocal,
          privacy: false,
          cloudCapReached,
          frameCapReached: false,
        },
      });

    try {
      const isSummaryChip =
        /^summaris[ez]\s+her\s+day$/i.test(trimmed) ||
        trimmed.toLowerCase() === 'summarise her day';

      if (isSummaryChip) {
        const res = await summarizeDayFn({
          notes: allDayNotes,
          rollups: seedData.rollups.map((r) => r.doc),
          alerts: [resolvedAlert, ...seedData.alerts.map((a) => a.doc)],
          tz: homeTz,
          askText: askTextAdapter,
          origin: 'hub',
          nowEpochMs: demoSimClockForAsk,
        });

        const parts = [res.value.headline];
        if (res.value.bullets.length > 0) {
          parts.push(res.value.bullets.map((b) => `• ${b}`).join(' '));
        }
        if (res.value.concerns.length > 0) {
          parts.push(`Concerns: ${res.value.concerns.join('; ')}`);
        }

        const extractedTimes = Array.from(
          new Set(parts.join(' ').match(/\b([01]\d|2[0-3]):[0-5]\d\b/g) ?? []),
        ).slice(0, 6);

        setChatTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  pending: false,
                  answer: {
                    answer: parts.join('\n'),
                    noteTimes: extractedTimes,
                    confidence: res.route === 'blocked' ? 'not_found' : 'found',
                    source: res.route,
                    latencyMs: res.latencyMs,
                  },
                }
              : t,
          ),
        );
      } else {
        const res = await askQuestionFn({
          question: trimmed,
          origin: 'hub',
          homeId: homeIdRef.current,
          uid: uidRef.current,
          tz: homeTz,
          notes: allDayNotes,
          rollups: seedData.rollups.map((r) => r.doc),
          repos: reposRef.current,
          askText: askTextAdapter,
          nowEpochMs: demoSimClockForAsk,
        });

        const answerText =
          res.source === 'blocked' && cloudCapReached
            ? COPY.cloudCap
            : res.answer;

        setChatTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  pending: false,
                  answer: {
                    answer: answerText,
                    noteTimes: res.noteTimes,
                    confidence: res.confidence,
                    source: res.source,
                    latencyMs: res.latencyMs,
                    viaHub: res.viaHub,
                  },
                }
              : t,
          ),
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not reach AI right now. Check your connection or session limit.';
      setChatTurns((prev) =>
        prev.map((t) =>
          t.id === turnId ? { ...t, pending: false, error: msg } : t,
        ),
      );
    } finally {
      setAskPending(false);
    }
  };

  // Match notes for a clicked HH:MM citation chip
  const matchedNotesForTime = useMemo(() => {
    if (!selectedNoteTime) return [];
    const exact = allDayNotes.filter(
      (n) =>
        formatHomeTime(n.detectedAt, homeTz) === selectedNoteTime ||
        formatHomeTime(n.untilAt, homeTz) === selectedNoteTime,
    );
    if (exact.length > 0) return exact;
    const [hh, mm] = selectedNoteTime.split(':').map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return [];
    const targetMin = hh! * 60 + mm!;
    return [...allDayNotes]
      .sort((a, b) => {
        const [ah, am] = formatHomeTime(a.detectedAt, homeTz).split(':').map(Number);
        const [bh, bm] = formatHomeTime(b.detectedAt, homeTz).split(':').map(Number);
        return (
          Math.abs(ah! * 60 + am! - targetMin) -
          Math.abs(bh! * 60 + bm! - targetMin)
        );
      })
      .slice(0, 2);
  }, [selectedNoteTime, allDayNotes, homeTz]);

  const handleTimeClick = (hhmm: string) => {
    setSelectedNoteTime(hhmm);
    // If video element is mounted and seekable, seek to proportional moment
    if (videoRef.current && Number.isFinite(videoRef.current.duration) && videoRef.current.duration > 0) {
      const [hh, mm] = hhmm.split(':').map(Number);
      if (Number.isFinite(hh) && Number.isFinite(mm)) {
        const ratio = Math.min(0.95, Math.max(0.05, ((hh! - 7) * 60 + mm!) / (12 * 60)));
        try {
          videoRef.current.currentTime = videoRef.current.duration * ratio;
        } catch {
          // ignore seek errors
        }
      }
    }
  };

  // Derive StickFigureCanvas tracks from live pipeline snapshot
  const stickTracks: StickFigureTrack[] = useMemo(() => {
    if (!snapshot) return [];
    const fallenIds = new Set(snapshot.openEpisodes.map((e) => e.trackId));
    return snapshot.tracks
      .filter((tr) => tr.lostForMs === 0)
      .map((tr) => {
        const feat = snapshot.featuresByTrack[tr.id];
        return {
          id: tr.id,
          landmarks: tr.landmarks,
          low: feat?.low,
          fallen: fallenIds.has(tr.id),
          label: feat?.posture,
        };
      });
  }, [snapshot]);

  const fallCheckEntries = useMemo(
    () => traceEntries.filter((e) => e.task === 'fall_check'),
    [traceEntries],
  );

  const coverage: CoverageHealth = snapshot?.coverage ?? {
    state: 'monitoring',
    fps: 0,
    frameAgeMs: 0,
    meanLuma: 128,
    visibility: 1,
  };

  const activeStepIdx = DEMO_STEP_ORDER.indexOf(
    (state.step === 'preload' || state.step === 'no_trigger'
      ? 'watch'
      : state.step) as (typeof DEMO_STEP_ORDER)[number],
  );

  const cloudCallsUsed = counters.cloud;
  const cloudCap = config.caps.demoCloudCallsPerSession;
  const showNoOnDeviceNotice =
    availability !== null &&
    (availability.text !== 'ready' || availability.image !== 'ready');

  const countdownRatio = Math.max(0, Math.min(1, fallCountdownMs / 3000));
  const ringCircumference = 2 * Math.PI * 18;
  const ringOffset = ringCircumference * (1 - countdownRatio);

  const stepSimTimeLabel =
    state.step === 'ask' || state.step === 'done' ? 'Home time 14:05' : 'Home time 14:02';

  return (
    <div className="min-h-screen bg-[#F8F7F4] text-[#171C26]">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#E5E1D8] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center gap-3">
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center gap-2 font-bold tracking-tight text-[#171C26]"
            >
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F766E] text-white">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <span>Lookout Demo</span>
            </Link>

            {/* Step Indicator Dots */}
            <nav aria-label="Demo steps" className="hidden items-center gap-1 md:flex">
              {DEMO_STEP_ORDER.map((stepKey, idx) => {
                const isCurrent =
                  state.step === stepKey ||
                  (state.step === 'no_trigger' && stepKey === 'watch');
                const isDone = idx < activeStepIdx && state.step !== 'preload';
                return (
                  <div key={stepKey} className="flex items-center gap-1">
                    <span
                      aria-current={isCurrent ? 'step' : undefined}
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold transition-colors ${
                        isCurrent
                          ? 'bg-[#0F766E] text-white'
                          : isDone
                            ? 'bg-[#E6F4F1] text-[#0D5F59]'
                            : 'bg-[#F1EFE9] text-[#525D70]'
                      }`}
                    >
                      {isDone ? (
                        <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
                      ) : (
                        <span className="font-mono text-[11px]">{idx + 1}</span>
                      )}
                      <span>{STEP_LABELS[stepKey]}</span>
                    </span>
                    {idx < DEMO_STEP_ORDER.length - 1 && (
                      <span className="text-[#D6D1C4]" aria-hidden="true">
                        ·
                      </span>
                    )}
                  </div>
                );
              })}
            </nav>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Simulated Clock Badge */}
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-[#F8F7F4] px-3 py-1.5 font-mono text-xs font-semibold text-[#171C26]">
              <Clock className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
              <span>{stepSimTimeLabel}</span>
            </span>

            <button
              type="button"
              onClick={handleRestart}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4] sm:text-sm"
            >
              <RotateCcw className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
              <span>Restart</span>
            </button>

            <button
              type="button"
              onClick={handleExit}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#525D70] transition-colors hover:bg-[#F1EFE9] hover:text-[#171C26] sm:text-sm"
            >
              <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Exit demo</span>
            </button>
          </div>
        </div>

        {/* Mobile compact step bar */}
        <div className="flex items-center justify-between border-t border-[#E5E1D8] bg-[#F8F7F4] px-4 py-1.5 text-xs md:hidden">
          <span className="font-semibold text-[#0F766E]">
            Step {Math.max(1, activeStepIdx + 1)} of {DEMO_STEP_ORDER.length}:{' '}
            {STEP_LABELS[DEMO_STEP_ORDER[Math.max(0, activeStepIdx)]!]}
          </span>
          <span className="font-mono text-[#525D70]">
            Cloud {cloudCallsUsed}/{cloudCap}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6 lg:px-8">
        {/* Honest browser / on-device availability banner */}
        {(showNoOnDeviceNotice || isNonChrome) && (
          <div
            role="status"
            className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-950 sm:text-sm"
          >
            <div className="flex items-center gap-2">
              <Info className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <span>
                <strong className="font-semibold">
                  No on-device model in this browser → cloud
                </strong>
                {isNonChrome ? ' · Best in desktop Chrome for on-device Gemini Nano.' : ''}
              </span>
            </div>
            <span className="font-mono text-xs text-amber-900">
              Session cloud cap: {cloudCallsUsed} / {cloudCap}
            </span>
          </div>
        )}

        {/* Toast feedback */}
        {toastMsg && (
          <div className="mb-4">
            <Toast
              open
              variant="info"
              message={toastMsg}
              onDismiss={() => setToastMsg(null)}
              durationMs={6000}
            />
          </div>
        )}

        {/* 60% Stage / 40% Behind the Scenes Desktop Grid */}
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          {/* LEFT 60%: STAGE */}
          <div className="space-y-4">
            {/* PRELOAD STEP */}
            {state.step === 'preload' && (
              <section
                aria-label="Loading demo assets"
                className="rounded-3xl border border-[#E5E1D8] bg-white p-6 shadow-xs sm:p-8"
              >
                <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-[#99D5C9] bg-[#E6F4F1] text-[#0F766E]">
                  <Sparkles className="h-6 w-6" aria-hidden="true" />
                </div>

                <h1 className="mt-4 text-2xl font-bold tracking-tight text-[#171C26]">
                  Guided interactive demo
                </h1>
                <p className="mt-2 max-w-xl text-sm leading-relaxed text-[#525D70]">
                  Watch real on-device pose tracking detect a staged fall, check it with hybrid
                  AI, preview family alert delivery, and ask plain-English questions over the
                  day&apos;s notes.
                </p>

                {/* Honest Preload Progress Bar */}
                <div className="mt-6 rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] p-4">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="inline-flex items-center gap-2 font-medium text-[#171C26]">
                      {state.ready ? (
                        <CheckCircle2
                          className="h-4 w-4 text-emerald-700"
                          aria-hidden="true"
                        />
                      ) : (
                        <Loader2
                          className="h-4 w-4 text-[#0F766E] motion-safe:animate-spin"
                          aria-hidden="true"
                        />
                      )}
                      <span>
                        {state.ready
                          ? 'Vision model and demo home ready'
                          : 'Loading vision model (8 MB)…'}
                      </span>
                    </span>
                    <span className="font-mono text-xs font-semibold text-[#525D70]">
                      {Math.round(state.preloadProgress)}%
                    </span>
                  </div>

                  <div
                    role="progressbar"
                    aria-label="Loading vision model"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(state.preloadProgress)}
                    className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-[#E5E1D8]"
                  >
                    <div
                      className="h-full rounded-full bg-[#0F766E] transition-[width] duration-200"
                      style={{ width: `${Math.max(4, state.preloadProgress)}%` }}
                    />
                  </div>

                  {preloadError && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
                      <span>{preloadError}</span>
                      <button
                        type="button"
                        onClick={() => void runPreload()}
                        className="inline-flex min-h-[36px] items-center rounded-lg bg-rose-700 px-3 font-semibold text-white hover:bg-rose-800"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                </div>

                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={!state.ready}
                    onClick={() => dispatch({ type: 'START' })}
                    className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-[#0F766E] px-7 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Play className="h-4 w-4 fill-current shrink-0" aria-hidden="true" />
                    <span>Start</span>
                  </button>
                  <span className="text-xs text-[#525D70]">
                    Runs locally in your browser · Video never leaves this computer
                  </span>
                </div>
              </section>
            )}

            {/* STEP 1 (WATCH) & STEP 2 (FALL): SHARED LIVE VIDEO STAGE */}
            {(state.step === 'watch' || state.step === 'fall') && (
              <section
                aria-label={
                  state.step === 'watch'
                    ? 'Step 1: Watching with local pose tracking'
                    : 'Step 2: Possible fall detected'
                }
                className="overflow-hidden rounded-3xl border border-slate-800 bg-[#0B111B] text-slate-100 shadow-lg"
              >
                {/* Stage Top Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#121A28] px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill
                      state={state.pausedByTabHidden ? 'limited' : coverage.state}
                      fps={snapshot?.fps ?? 0}
                      dark
                      size="sm"
                    />
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-slate-300">
                      {Math.round(snapshot?.fps ?? 0)} fps
                    </span>
                  </div>

                  {/* Camera view | Stick figure toggle */}
                  <div
                    role="radiogroup"
                    aria-label="Stage view mode"
                    className="inline-flex rounded-xl border border-slate-700 bg-[#0B111B] p-0.5"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={viewMode === 'camera'}
                      onClick={() => setViewMode('camera')}
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                        viewMode === 'camera'
                          ? 'bg-[#0F766E] text-white'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Camera view</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={viewMode === 'stick'}
                      onClick={() => setViewMode('stick')}
                      className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                        viewMode === 'stick'
                          ? 'bg-slate-200 text-[#0B111B]'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Stick figure</span>
                    </button>
                  </div>
                </div>

                {/* Step 2 Episode Banner with 3-second countdown ring */}
                {state.step === 'fall' && (
                  <div
                    role="alert"
                    aria-live="assertive"
                    className="flex flex-wrap items-center justify-between gap-3 border-b border-rose-500/40 bg-rose-950/75 px-4 py-3 text-rose-50"
                  >
                    <div className="flex items-center gap-3">
                      <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
                        <svg
                          viewBox="0 0 44 44"
                          className="h-11 w-11 -rotate-90"
                          aria-hidden="true"
                        >
                          <circle
                            cx="22"
                            cy="22"
                            r="18"
                            fill="none"
                            stroke="rgba(255,255,255,0.2)"
                            strokeWidth="3.5"
                          />
                          <circle
                            cx="22"
                            cy="22"
                            r="18"
                            fill="none"
                            stroke="#FB7185"
                            strokeWidth="3.5"
                            strokeLinecap="round"
                            strokeDasharray={ringCircumference}
                            strokeDashoffset={ringOffset}
                          />
                        </svg>
                        <span className="absolute font-mono text-xs font-bold text-white">
                          {(fallCountdownMs / 1000).toFixed(1)}s
                        </span>
                      </div>

                      <div>
                        <p className="text-sm font-semibold text-white">
                          Possible fall detected · checking…
                        </p>
                        <p className="text-xs text-rose-200">
                          {state.episodeZone
                            ? `Zone: ${state.episodeZone.replace(/_/g, ' ')} · `
                            : ''}
                          Rule A armed: safety alert fires even if AI is unavailable.
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleTogglePauseClip}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-900/60 px-3 text-xs font-semibold text-white hover:bg-rose-900"
                      >
                        {isClipPaused ? (
                          <>
                            <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>Resume</span>
                          </>
                        ) : (
                          <>
                            <Pause className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>Pause</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={handleReplayClip}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-400/50 bg-rose-900/60 px-3 text-xs font-semibold text-white hover:bg-rose-900"
                      >
                        <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Replay clip</span>
                      </button>

                      {(pendingAlertId || activeAlert) && (
                        <button
                          type="button"
                          onClick={() =>
                            dispatch({
                              type: 'ALERT_CREATED',
                              alertId: pendingAlertId ?? activeAlert!.id,
                            })
                          }
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-white px-3.5 text-xs font-semibold text-rose-950 hover:bg-rose-50"
                        >
                          <span>View alert</span>
                          <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Video + StickFigureCanvas + ZoneOverlay Container */}
                <div className="relative aspect-video w-full bg-[#0B111B]">
                  <video
                    ref={videoRef}
                    muted
                    playsInline
                    onEnded={handleVideoEnded}
                    className={`h-full w-full object-contain transition-opacity ${
                      viewMode === 'stick' ? 'opacity-0' : 'opacity-100'
                    }`}
                  />

                  <div className="pointer-events-none absolute inset-0">
                    <StickFigureCanvas
                      tracks={stickTracks}
                      privacyOnly={viewMode === 'stick'}
                      showTrackIds
                    />
                  </div>

                  <ZoneOverlay zones={seedData.zones} showLabels />

                  {state.pausedByTabHidden && (
                    <div className="absolute inset-0 flex items-center justify-center bg-[#0B111B]/80 p-4 text-center">
                      <p className="rounded-xl border border-amber-400/50 bg-amber-950/90 px-4 py-2 text-sm font-medium text-amber-100">
                        Clip paused while tab was hidden — resuming now…
                      </p>
                    </div>
                  )}
                </div>

                {/* Live AI Check Card during Step 2 */}
                {state.step === 'fall' && (
                  <div className="border-t border-slate-800 bg-[#121A28] px-4 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-teal-300">
                        Hybrid AI fall verification
                      </p>
                      <span className="font-mono text-[11px] text-slate-400">
                        {fallCheckEntries.length === 0
                          ? 'Checking via Firebase AI Logic…'
                          : `${fallCheckEntries.length} AI step(s) recorded`}
                      </span>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {fallCheckEntries.length === 0 ? (
                        <span className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs text-slate-300">
                          <Loader2
                            className="h-3.5 w-3.5 text-teal-300 motion-safe:animate-spin"
                            aria-hidden="true"
                          />
                          <span>Running structured scene check…</span>
                        </span>
                      ) : (
                        fallCheckEntries.map((entry) => (
                          <span
                            key={entry.id}
                            className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100"
                          >
                            <RouteBadge route={entry.route} compact dark />
                            {entry.result && (
                              <span className="font-mono text-[11px] text-teal-200">
                                {entry.result}
                              </span>
                            )}
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                )}

                {/* Caption footer */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-[#0B111B] px-4 py-2.5 text-xs text-slate-300">
                  <span>Pose tracking runs on this computer, 15 times a second.</span>
                  <span className="font-mono text-[11px] text-emerald-300">
                    Video bytes to cloud: 0 B
                  </span>
                </div>
              </section>
            )}

            {/* HONEST NO-TRIGGER SCREEN (NEVER FABRICATES AN ALERT) */}
            {state.step === 'no_trigger' && (
              <section
                aria-label="Detection did not trigger"
                className="rounded-3xl border border-amber-300 bg-white p-6 text-center shadow-xs sm:p-8"
              >
                <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-300 bg-amber-50 text-amber-800">
                  <AlertTriangle className="h-6 w-6" aria-hidden="true" />
                </div>
                <h2 className="mt-4 text-xl font-bold text-[#171C26]">
                  Detection didn&apos;t trigger. Replay
                </h2>
                <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[#525D70]">
                  Lookout never fakes an alert. If your browser dropped frames or paused
                  playback during the clip, replay to run real pose tracking again.
                </p>
                <div className="mt-6 flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setRunNonce((n) => n + 1);
                      dispatch({ type: 'START' });
                    }}
                    className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-[#0F766E] px-6 text-sm font-semibold text-white hover:bg-[#0D5F59]"
                  >
                    <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Replay</span>
                  </button>
                </div>
              </section>
            )}

            {/* STEP 3: ALERT DELIVERY & ESCALATION */}
            {state.step === 'alert' && (
              <section aria-label="Step 3: Alert delivery preview" className="space-y-4">
                {/* Required exact preview banner */}
                <div
                  role="note"
                  className="flex items-center gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-950"
                >
                  <Info className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                  <span>{DEMO_PREVIEW_BANNER}</span>
                </div>

                {/* Live Alert Card */}
                <AlertCard
                  alert={resolvedAlert}
                  tz={homeTz}
                  onAcknowledge={() => void handleAcknowledge()}
                />

                {/* Escalation Timeline (10x demo clock) */}
                <EscalationTimeline
                  autoDemo
                  speedMultiplier={10}
                  acknowledged={state.acknowledged}
                  acknowledgedBy={state.acknowledged ? 'You (Demo)' : undefined}
                  onAcknowledge={() => void handleAcknowledge()}
                />

                {/* Email & Chat Previews side by side */}
                <div className="grid gap-4 xl:grid-cols-2">
                  <EmailPreview
                    title={resolvedAlert.title}
                    contextLine={resolvedAlert.contextLine}
                    detectedAt={resolvedAlert.detectedAt}
                    decision={resolvedAlert.decision}
                    tz={homeTz}
                    homeName={seedData.home.name}
                    onAcknowledgeClick={() => void handleAcknowledge()}
                  />
                  <ChatPreview
                    homeName={seedData.home.name}
                    title={resolvedAlert.title}
                    contextLine={resolvedAlert.contextLine}
                    detectedAt={resolvedAlert.detectedAt}
                    decision={resolvedAlert.decision}
                    tz={homeTz}
                    thumbnailUrl={capturedThumb}
                    allowThumbnail={!strictLocal && Boolean(capturedThumb)}
                  />
                </div>

                {/* Inline browser notification permission + Continue CTA */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={notifStatus === 'unsupported'}
                      onClick={() => void handleAllowNotifications()}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F1EFE9] disabled:opacity-50"
                    >
                      <Bell className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                      <span>
                        {notifStatus === 'granted'
                          ? 'Send browser notification again'
                          : 'Allow notifications'}
                      </span>
                    </button>
                    {notifStatus === 'denied' && (
                      <span className="text-xs text-[#525D70]">
                        Browser notifications blocked — previews above show exact content.
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {!state.acknowledged && (
                      <span className="text-xs text-[#525D70]">
                        Click Acknowledge to stop escalation and continue
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={!state.acknowledged}
                      onClick={() => dispatch({ type: 'NEXT' })}
                      className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-[#0F766E] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span>Continue to Ask →</span>
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* STEP 4: ASK THE DAY */}
            {state.step === 'ask' && (
              <section
                aria-label="Step 4: Ask questions about the day"
                className="space-y-4 rounded-3xl border border-[#E5E1D8] bg-white p-5 shadow-xs sm:p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-bold tracking-tight text-[#171C26]">
                      Ask about her day
                    </h2>
                    <p className="mt-1 text-sm text-[#525D70]">
                      Grounded in {allDayNotes.length} calm text notes across the simulated day
                      (07:10–19:30). No video scrubbing needed.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => dispatch({ type: 'NEXT' })}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59]"
                  >
                    <span>Finish demo →</span>
                  </button>
                </div>

                {/* Chat Transcript */}
                <div className="space-y-3" aria-live="polite">
                  {chatTurns.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[#E5E1D8] bg-[#F8F7F4]/80 p-5 text-center text-sm text-[#525D70]">
                      Pick a suggested question below or type your own to run a real hybrid AI
                      query over today&apos;s timeline notes.
                    </div>
                  ) : (
                    chatTurns.map((turn) => (
                      <div key={turn.id} className="space-y-2">
                        {/* User bubble */}
                        <div className="flex justify-end">
                          <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#0F766E] px-4 py-2.5 text-sm font-medium text-white shadow-xs">
                            {turn.question}
                          </div>
                        </div>

                        {/* Typing indicator / AnswerBubble / Error */}
                        {turn.pending ? (
                          <div
                            role="status"
                            className="inline-flex items-center gap-2 rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] px-4 py-3 text-sm text-[#525D70]"
                          >
                            <Loader2
                              className="h-4 w-4 text-[#0F766E] motion-safe:animate-spin"
                              aria-hidden="true"
                            />
                            <span>Reading today&apos;s notes…</span>
                          </div>
                        ) : turn.error ? (
                          <div
                            role="alert"
                            className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
                          >
                            {turn.error}
                          </div>
                        ) : turn.answer ? (
                          <AnswerBubble
                            question={turn.question}
                            answer={turn.answer}
                            onTimeClick={handleTimeClick}
                          />
                        ) : null}
                      </div>
                    ))
                  )}
                </div>

                {/* Selected timeline note drawer when user clicks an HH:MM chip */}
                {selectedNoteTime && matchedNotesForTime.length > 0 && (
                  <div className="rounded-2xl border border-[#99D5C9] bg-[#E6F4F1]/40 p-4">
                    <div className="mb-2.5 flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[#0D5F59]">
                        Timeline moment near {selectedNoteTime} (home time)
                      </p>
                      <button
                        type="button"
                        onClick={() => setSelectedNoteTime(null)}
                        className="text-xs font-semibold text-[#525D70] hover:text-[#171C26]"
                      >
                        Close
                      </button>
                    </div>
                    <div className="space-y-2">
                      {matchedNotesForTime.map((n, idx) => (
                        <NoteRow
                          key={`${n.detectedAt}-${idx}`}
                          note={n}
                          tz={homeTz}
                          highlighted
                          defaultExpanded
                        />
                      ))}
                    </div>
                  </div>
                )}

                {/* AskChips (exact 4 DEMO_ASK_CHIPS) + Ask your own input */}
                <AskBar
                  chips={DEMO_ASK_CHIPS}
                  showChips
                  pending={askPending}
                  pendingCaption="Running hybrid AI over today's notes…"
                  placeholder="Ask your own…"
                  onSubmit={(q) => void handleAskSubmit(q)}
                />
              </section>
            )}

            {/* STEP 5: DONE SUMMARY CARD */}
            {state.step === 'done' && (
              <section
                aria-label="Step 5: Demo summary"
                className="rounded-3xl border border-[#E5E1D8] bg-white p-6 shadow-xs sm:p-8"
              >
                <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3.5 py-1 text-xs font-semibold text-emerald-900">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Demo complete</span>
                </div>

                <h2 className="mt-4 text-2xl font-bold tracking-tight text-[#171C26]">
                  Here&apos;s what just ran on your machine
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-[#525D70]">
                  Real local pose detection, explicit hybrid AI routing via Firebase AI Logic,
                  Rule A safety guarantees, and zero uploaded video.
                </p>

                {/* Honest Live Telemetry Summary Grid */}
                <dl className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] p-4">
                    <dt className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                      <Cpu className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                      <span>On-device calls</span>
                    </dt>
                    <dd className="mt-1.5 font-mono text-2xl font-bold text-[#171C26]">
                      {counters.onDevice}
                    </dd>
                  </div>

                  <div className="rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] p-4">
                    <dt className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                      <Cloud className="h-3.5 w-3.5 text-indigo-700" aria-hidden="true" />
                      <span>Cloud calls</span>
                    </dt>
                    <dd className="mt-1.5 font-mono text-2xl font-bold text-[#171C26]">
                      {counters.cloud}
                    </dd>
                  </div>

                  <div className="rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] p-4">
                    <dt className="text-xs font-medium text-[#525D70]">
                      Image bytes to cloud
                    </dt>
                    <dd className="mt-1.5 font-mono text-2xl font-bold text-[#171C26]">
                      {formatImageKb(counters.imageBytes)}
                    </dd>
                  </div>

                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
                    <dt className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Video bytes to cloud</span>
                    </dt>
                    <dd className="mt-1.5 font-mono text-2xl font-bold text-emerald-900">
                      0 B
                    </dd>
                  </div>
                </dl>

                {/* End CTAs */}
                <div className="mt-7 flex flex-wrap items-center gap-3">
                  <Link
                    to="/try"
                    className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-[#0F766E] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59]"
                  >
                    <Video className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Try it yourself</span>
                  </Link>

                  <Link
                    to="/home/demo"
                    className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-[#E5E1D8] bg-white px-5 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
                  >
                    <span>Explore Caregiver Portal</span>
                  </Link>

                  <Link
                    to="/signin"
                    className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl border border-[#E5E1D8] bg-white px-5 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
                  >
                    <span>Set up a real home</span>
                  </Link>

                  <button
                    type="button"
                    onClick={handleRestart}
                    className="inline-flex min-h-[48px] items-center gap-1.5 rounded-2xl px-4 text-sm font-semibold text-[#0F766E] hover:bg-[#E6F4F1]"
                  >
                    <RotateCcw className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>Run again</span>
                  </button>
                </div>
              </section>
            )}

            {/* Live TelemetryBar below Stage */}
            <TelemetryBar
              counters={counters}
              entries={traceEntries}
              strictLocal={strictLocal}
              onToggleStrictLocal={setStrictLocal}
              aiAvailability={availability ?? undefined}
            />
          </div>

          {/* RIGHT 40%: BEHIND THE SCENES TRACE */}
          <aside className="space-y-4">
            {/* Mobile collapsible toggle */}
            <div className="lg:hidden">
              <button
                type="button"
                aria-expanded={mobileTraceOpen}
                onClick={() => setMobileTraceOpen((v) => !v)}
                className="flex min-h-[44px] w-full items-center justify-between rounded-2xl border border-[#E5E1D8] bg-white px-4 py-2.5 text-sm font-semibold text-[#171C26] shadow-xs"
              >
                <span className="inline-flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>Behind the scenes ({traceEntries.length})</span>
                </span>
                {mobileTraceOpen ? (
                  <ChevronUp className="h-4 w-4 text-[#525D70]" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[#525D70]" aria-hidden="true" />
                )}
              </button>
            </div>

            <div className={mobileTraceOpen ? 'block' : 'hidden lg:block'}>
              <BehindTheScenesTrace
                entries={traceEntries}
                counters={counters}
                tz={homeTz}
                emptyMessage="No AI steps yet. Pose tracking runs locally on this device (target 15 fps)."
              />
            </div>

            <Disclaimer compact />
          </aside>
        </div>
      </main>
    </div>
  );
}

export default DemoPage;
