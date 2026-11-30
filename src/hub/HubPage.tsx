import { createPeopleStore } from '@/people/store';
import { useFaceRecognition } from '@/people/usePeople';
import { PeoplePanel, FaceOverlay } from '@/people/PeoplePanel';
import { IncidentNotice } from '@/ui/IncidentNotice';
import { LookoutMark } from '@/ui/LookoutBrand';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  Camera,
  CheckCircle2,
  Cpu,
  ExternalLink,
  EyeOff,
  Loader2,
  MapPin,
  Maximize2,
  Minimize2,
  Monitor,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RefreshCw,
  Settings,
  Sun,
} from 'lucide-react';
import type {
  AlertDoc,
  HomeDoc,
  HubState,
  HubStatusDoc,
  NoteDoc,
  Zone,
} from '@contract/types';
import type {
  AiLogEntry,
  AppConfig,
  Availability,
  Policy,
  PoseFrame,
  RuleDoc,
} from '@/types/app';
import {
  getAvailability,
  prepareOnDeviceModel,
  watchAvailability,
} from '@/ai/availability';
import { createModelPorts } from '@/ai/hybridClient';
import { sharedOnDeviceQueue } from '@/ai/queue';
import { createHybridRouter, type HybridRouter } from '@/ai/router';
import { telemetry as defaultTelemetry } from '@/ai/telemetry';
import { createAlertService } from '@/alerts/alertService';
import { COPY } from '@/alerts/copy';
import { LOCAL_DEMO_UID } from '@/data/auth';
import { CONFIG_DEFAULTS, loadConfig } from '@/data/config';
import { reserveCloudUsage } from '@/data/aiBudget';
import { ai, auth, firebaseConfigured } from '@/data/firebase';
import type { CameraConfig, CameraState } from '@/data/cameraCatalog';
import {
  firestoreRepos,
  sortAlertsOpenFirst,
  timestampToMs,
  type LookoutRepos,
  type WithId,
} from '@/data/repos';
import { createDemoSeedData, ensureDemoHome } from '@/demo/seed';
import { CameraCatalogSetup } from '@/hub/CameraCatalogSetup';
import { hubCameraWebRtcUrl, loadHubCameraCatalog, rememberPrimaryHubCamera } from '@/hub/cameraSetup';
import { monitorCamera } from '@/hub/cameraMonitor';
import { createSharedIncidentClaims, zonesForCamera } from '@/hub/cameraZones';
import { startRemoteCameraPublisher } from '@/hub/remoteCameraPublisher';
import {
  createPrivacyController,
  startCommandHandler,
  type CommandHandlerHandle,
} from '@/hub/commandHandler';
import {
  createHeartbeat,
  isClockSkewed,
  type HeartbeatController,
} from '@/hub/heartbeat';
import {
  acquireHubLeadership,
  getOrCreateHubId,
  isLeaseHeldByOtherHub,
  type HubLeadershipHandle,
} from '@/hub/leader';
import {
  clearActiveHubHome,
  loadActiveHubHome,
  PairPage,
  saveActiveHubHome,
  type PairedHubHome,
} from '@/hub/PairPage';
import {
  createPipeline,
  type PipelineController,
  type PipelineSnapshot,
} from '@/hub/pipeline';
import {
  createWakeLockController,
  type WakeLockController,
} from '@/hub/wakeLock';
import {
  HUB_SNAPSHOT_SESSION_KEY,
  hubZonesStorageKey,
  ZoneEditor,
} from '@/hub/ZoneEditor';
import { NoteWriter } from '@/timeline/notes';
import { formatHomeTime } from '@/timeline/timeParse';
import { cropEncodedFrame, grabFrame } from '@/vision/frameGrab';
import { trackLabel } from '@/activity/types';
import { localCounterStore } from '@/rules/counterStore';
import { createObjectRunner, type ObjectRunnerHandle } from '@/vision/objects';
import { FOCUS_PROMPT_NOTE, type FrameFocus } from '@/vision/crop';
import {
  createPoseRunner,
  preloadPoseModel,
  type PoseRunnerHandle,
} from '@/vision/pose';
import {
  DEMO_CLIPS,
  openSource,
  openWebRtcSource,
  type VideoSourceHandle,
} from '@/vision/source';
import {
  AckSheet,
  AlertCard,
  BehindTheScenesTrace,
  ConfirmDialog,
  Disclaimer,
  NoteRow,
  StatusPill,
  StickFigureCanvas,
  TelemetryBar,
  Toast,
  ZoneOverlay,
  type AckSheetSavePayload,
  type StickFigureTrack,
} from '@/ui';

type HubMode = 'pair' | 'setup' | 'running';
type CameraSourceChoice = 'webrtc' | 'webcam' | 'clip';
type DrawerTab = 'alerts' | 'notes' | 'people' | 'trace';

const DEFAULT_GO2RTC_URL = 'http://localhost:1984/api/webrtc?src=living_room';
const HUB_SOURCE_PREFS_KEY = 'lookout_hub_source_prefs';
const BACKOFF_STEPS_SEC = [2, 4, 8, 16, 32, 60];
const EMPTY_CAMERA_CATALOG: CameraConfig[] = [];

interface HubSourcePrefs {
  choice: CameraSourceChoice;
  webrtcUrl: string;
  clipId: string;
  catalogMode?: boolean;
}

function loadSourcePrefs(): HubSourcePrefs {
  try {
    const raw = localStorage.getItem(HUB_SOURCE_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<HubSourcePrefs>;
      return {
        choice:
          p.choice === 'webrtc' || p.choice === 'webcam' || p.choice === 'clip'
            ? p.choice
            : 'clip',
        webrtcUrl: p.webrtcUrl || DEFAULT_GO2RTC_URL,
        clipId: p.clipId || DEMO_CLIPS[0]!.id,
        catalogMode: p.catalogMode,
      };
    }
  } catch {
    // ignore
  }
  return {
    choice: 'clip',
    webrtcUrl: DEFAULT_GO2RTC_URL,
    clipId: DEMO_CLIPS[0]!.id,
  };
}

function saveSourcePrefs(prefs: HubSourcePrefs): void {
  try {
    localStorage.setItem(HUB_SOURCE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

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

function readLocalZones(homeId: string): Zone[] | null {
  try {
    const raw = localStorage.getItem(hubZonesStorageKey(homeId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Zone[];
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Cloud AI notes (only when Gemini Nano is unavailable): at most one per 30 s after a
 *  change, otherwise one per 5 min while someone is in view. */
const CLOUD_NOTE_CHANGE_GAP_MS = 30_000;
const CLOUD_NOTE_PERIODIC_MS = 5 * 60_000;

export function HubPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const myHubId = useMemo(() => getOrCreateHubId(), []);

  // Paired home + Hub mode
  const [pairedHome, setPairedHome] = useState<PairedHubHome | null>(() =>
    loadActiveHubHome(),
  );
  const [mode, setMode] = useState<HubMode>(() =>
    loadActiveHubHome() ? 'setup' : 'pair',
  );

  // Config & repos
  const [config, setConfig] = useState<AppConfig>(CONFIG_DEFAULTS);
  const reposRef = useRef<LookoutRepos>(firestoreRepos);
  const uidRef = useRef<string>(LOCAL_DEMO_UID);

  // Home data (zones, rules, settings, privacy)
  const defaultSeed = useMemo(
    () => createDemoSeedData({ ownerUid: LOCAL_DEMO_UID, tz: 'Asia/Kolkata' }),
    [],
  );
  const [homeDoc, setHomeDoc] = useState<HomeDoc>(defaultSeed.home);
  const [zones, setZones] = useState<Zone[]>(defaultSeed.zones);
  const [rules, setRules] = useState<RuleDoc[]>(defaultSeed.rules);
  const [alerts, setAlerts] = useState<WithId<AlertDoc>[]>([]);
  const [notes, setNotes] = useState<WithId<NoteDoc>[]>([]);
  const [strictLocal, setStrictLocal] = useState(false);

  // Setup checklist state
  const initialPrefs = useMemo(() => loadSourcePrefs(), []);
  const [cameraChoice, setCameraChoice] = useState<CameraSourceChoice>(
    initialPrefs.choice,
  );
  const [webrtcUrl, setWebrtcUrl] = useState<string>(initialPrefs.webrtcUrl);
  const [catalogMode, setCatalogMode] = useState(initialPrefs.catalogMode ?? true);
  const activeHomeId = pairedHome?.homeId;
  const [cameraCatalogState, setCameraCatalogState] = useState(() => ({
    homeId: activeHomeId,
    cameras: activeHomeId ? loadHubCameraCatalog(activeHomeId) : EMPTY_CAMERA_CATALOG,
  }));
  const setCameraCatalog = useCallback((cameras: CameraConfig[]) => {
    setCameraCatalogState({ homeId: activeHomeId, cameras });
  }, [activeHomeId]);
  const cameraCatalog = cameraCatalogState.homeId === activeHomeId
    ? cameraCatalogState.cameras
    : EMPTY_CAMERA_CATALOG;
  const [viewCameraId, setViewCameraId] = useState<string>();
  const [cameraStates, setCameraStates] = useState<Record<string, CameraState>>({});
  const monitoringCameras = useMemo(
    () => cameraChoice === 'webrtc' && catalogMode ? cameraCatalog : [],
    [cameraChoice, catalogMode, cameraCatalog],
  );
  const rememberedPrimary = useMemo(
    () => activeHomeId && rememberPrimaryHubCamera(activeHomeId),
    [activeHomeId, cameraCatalog],
  );
  const primaryCamera = monitoringCameras.find(({ id }) => id === rememberedPrimary)
    ?? monitoringCameras[0];
  const primaryZoneCameraId = primaryCamera ? rememberedPrimary || primaryCamera.id : undefined;
  const viewedCamera = monitoringCameras.find(({ id }) => id === viewCameraId) ?? primaryCamera;
  const [clipId, setClipId] = useState<string>(initialPrefs.clipId);
  const [webrtcTesting, setWebrtcTesting] = useState(false);
  const [webrtcTestResult, setWebrtcTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [cameraPermStatus, setCameraPermStatus] = useState<
    'idle' | 'granted' | 'denied'
  >('idle');
  const [notifPermStatus, setNotifPermStatus] = useState<
    'idle' | 'granted' | 'denied' | 'unsupported'
  >(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      return 'unsupported';
    }
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';
    return 'idle';
  });
  const [aiAvailability, setAiAvailability] = useState<Availability>({
    text: 'unavailable',
    image: 'unavailable',
  });
  const [preparingAi, setPreparingAi] = useState(false);
  const [aiPrepProgress, setAiPrepProgress] = useState<number | null>(null);
  const [aiPrepMessage, setAiPrepMessage] = useState<string | null>(null);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [wakeLockUnsupported, setWakeLockUnsupported] = useState(false);
  const [posePreloading, setPosePreloading] = useState(false);

  // Running mode state
  const [leaderBlocked, setLeaderBlocked] = useState(false);
  const [leadershipAttempt, setLeadershipAttempt] = useState(0);
  const [otherHubStatus, setOtherHubStatus] = useState<HubStatusDoc | null>(null);
  const [leaseTakenOver, setLeaseTakenOver] = useState(false);
  const [viewMode, setViewMode] = useState<'camera' | 'stick'>('camera');
  const [videoAspect, setVideoAspect] = useState<number>(16 / 9);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('alerts');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [pauseDialogOpen, setPauseDialogOpen] = useState(false);
  const [privacyUntilMs, setPrivacyUntilMs] = useState<number | null>(null);
  const [cameraStatus, setCameraStatus] = useState<'ok' | 'offline' | 'paused'>(
    'ok',
  );
  const [clockSkewWarn, setClockSkewWarn] = useState(false);
  const [snapshot, setSnapshot] = useState<PipelineSnapshot | null>(null);
  const [incidentNotice, setIncidentNotice] = useState<{id:string;title:string;detail:string}|null>(null);
  const [toast, setToast] = useState<{
    message: string;
    variant: 'info' | 'warning' | 'error' | 'success';
  } | null>(null);
  const [ackAlert, setAckAlert] = useState<WithId<AlertDoc> | null>(null);
  const [ackSaving, setAckSaving] = useState(false);
  const [alertSync, setAlertSync] = useState<Record<string, 'pending' | 'failed'>>({});
  const [zonesModalOpen, setZonesModalOpen] = useState(false);
  const [hubZoneSnapshot, setHubZoneSnapshot] = useState<string | null>(null);

  // Telemetry subscription
  const [traceEntries, setTraceEntries] = useState<AiLogEntry[]>(() =>
    defaultTelemetry.getEntries(),
  );
  const [counters, setCounters] = useState(() => defaultTelemetry.counters());

  // Refs for runtime engines
  const stageRootRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wakeLockRef = useRef<WakeLockController | null>(null);
  const leaderHandleRef = useRef<HubLeadershipHandle | null>(null);
  const heartbeatRef = useRef<HeartbeatController | null>(null);
  const commandHandlerRef = useRef<CommandHandlerHandle | null>(null);
  const cameraMonitorsRef = useRef(new Map<string, ReturnType<typeof monitorCamera>>());
  const cameraVideosRef = useRef(new Map<string, HTMLVideoElement>());
  const cameraTracksRef = useRef(new Map<string, MediaStreamTrack>());
  const cameraStatesRef = useRef(new Map<string, CameraState>());
  const cameraSnapshotsRef = useRef(new Map<string, PipelineSnapshot>());
  const remotePublisherRef = useRef<(() => void) | null>(null);
  const viewedCameraRef = useRef(viewedCamera?.id);
  const routerRef = useRef<HybridRouter | null>(null);
  const privacyCtrlRef = useRef(createPrivacyController(null));

  const zonesRef = useRef(zones);
  const rulesRef = useRef(rules);
  const homeDocRef = useRef(homeDoc);
  const strictLocalRef = useRef(strictLocal);
  const aiAvailRef = useRef(aiAvailability);
  const cameraStatusRef = useRef(cameraStatus);
  const pausedRef = useRef(paused);
  const snapshotRef = useRef(snapshot);
  /** Running pipeline per camera id ('' = the single local source). */
  const cameraPipelinesRef = useRef(new Map<string, PipelineController>());
  const peopleStore = useMemo(() => createPeopleStore(pairedHome?.homeId ?? 'unpaired', !!pairedHome?.demo), [pairedHome?.homeId, pairedHome?.demo]);
  // Face recognition runs on the camera being viewed; matches name tracks in that camera's pipeline.
  const people = useFaceRecognition(
    peopleStore,
    () => (viewedCameraRef.current ? cameraVideosRef.current.get(viewedCameraRef.current) : undefined) ?? videoRef.current,
    () => snapshotRef.current?.tracks ?? [],
    mode === 'running' && !paused && !privacyCtrlRef.current.active(),
    (m) => cameraPipelinesRef.current.get(viewedCameraRef.current ?? '')?.observeIdentity?.(m),
  );
  const notesRef = useRef(notes);

  zonesRef.current = zones;
  rulesRef.current = rules;
  homeDocRef.current = homeDoc;
  strictLocalRef.current = strictLocal;
  aiAvailRef.current = aiAvailability;
  cameraStatusRef.current = cameraStatus;
  pausedRef.current = paused;
  snapshotRef.current = snapshot;
  notesRef.current = notes;
  viewedCameraRef.current = viewedCamera?.id;

  useEffect(() => {
    setCameraCatalog(activeHomeId ? loadHubCameraCatalog(activeHomeId) : EMPTY_CAMERA_CATALOG);
    setViewCameraId(undefined);
  }, [activeHomeId, setCameraCatalog]);

  useEffect(() => {
    if (activeHomeId && primaryCamera && !rememberedPrimary) {
      rememberPrimaryHubCamera(activeHomeId, primaryCamera.id);
    }
  }, [activeHomeId, primaryCamera, rememberedPrimary]);

  useEffect(() => {
    setSnapshot(cameraSnapshotsRef.current.get(viewedCamera?.id ?? '') ?? null);
    const video = viewedCamera && cameraVideosRef.current.get(viewedCamera.id);
    if (video?.videoWidth && video.videoHeight) setVideoAspect(video.videoWidth / video.videoHeight);
  }, [viewedCamera?.id]);

  // Handle ?demo=1 query param automatically
  useEffect(() => {
    if (searchParams.get('demo') === '1' && !pairedHome) {
      void ensureDemoHome(firestoreRepos, { tz: 'Asia/Kolkata' })
        .then((res) => {
          reposRef.current = res.repos;
          uidRef.current = res.uid;
          const next: PairedHubHome = {
            homeId: res.homeId,
            homeName: res.seedData?.home.name ?? "Mum's flat (Demo)",
            role: 'owner',
            demo: true,
          };
          saveActiveHubHome(next);
          setPairedHome(next);
          setMode('setup');
        })
        .catch(() => {
          const next: PairedHubHome = {
            homeId: 'demo-local-home',
            homeName: "Mum's flat (Demo)",
            role: 'owner',
            demo: true,
          };
          saveActiveHubHome(next);
          setPairedHome(next);
          setMode('setup');
        });
    }
  }, [searchParams, pairedHome]);

  // Subscribe to telemetry & availability polling
  useEffect(() => {
    return defaultTelemetry.subscribe(() => {
      setTraceEntries(defaultTelemetry.getEntries());
      setCounters(defaultTelemetry.counters());
    });
  }, []);

  useEffect(() => {
    void loadConfig().then(setConfig);
    const stopWatch = watchAvailability((avail) => {
      setAiAvailability(avail);
    }, 600_000);
    return () => {
      stopWatch();
    };
  }, []);

  // Initialize WakeLock controller once
  useEffect(() => {
    const ctrl = createWakeLockController();
    wakeLockRef.current = ctrl;
    return () => {
      void ctrl.release();
    };
  }, []);

  // Initialize repo for active paired home (local memory demo fallback vs Firestore)
  useEffect(() => {
    if (!pairedHome) return;

    let active = true;
    const initHomeRepo = async () => {
      if (pairedHome.demo || !firebaseConfigured) {
        const res = await ensureDemoHome(firestoreRepos, { tz: 'Asia/Kolkata' });
        if (!active) return;
        reposRef.current = res.repos;
        uidRef.current = res.uid;
        if (res.seedData) {
          setHomeDoc(res.seedData.home);
          const localZones = readLocalZones(pairedHome.homeId);
          setZones(localZones ?? res.seedData.zones);
          setRules(res.seedData.rules);
        }
      } else {
        reposRef.current = firestoreRepos;
      }

      const repos = reposRef.current;
      const homeId = pairedHome.homeId;

      const unsubHome = repos.homes.watch(homeId, (doc) => {
        if (!active || !doc) return;
        setHomeDoc(doc);
        setStrictLocal(Boolean(doc.settings.strictLocal));
        const localZones = readLocalZones(homeId);
        if (doc.zones && doc.zones.length > 0) {
          setZones(doc.zones);
        } else if (localZones) {
          setZones(localZones);
        }
        const privMs = timestampToMs(doc.privacyUntil) ?? null;
        privacyCtrlRef.current.setUntil(privMs);
        setPrivacyUntilMs(privacyCtrlRef.current.untilMs());
      });

      const unsubRules = repos.rules.watch(homeId, (list) => {
        if (active) setRules(list);
      });

      const unsubAlerts = repos.alerts.watch(homeId, (list) => {
        if (active) setAlerts(sortAlertsOpenFirst(list));
      });

      let unsubNotes = () => {};
      const refreshNotes = () => {
        unsubNotes();
        const now = Date.now();
        unsubNotes = repos.notes.watchRange(homeId, now - 24 * 3_600_000, now + 24 * 3_600_000, (list) => {
          if (active) setNotes([...list].reverse());
        });
      };
      refreshNotes();
      const notesRefreshTimer = window.setInterval(refreshNotes, 3_600_000);

      const unsubStatus = repos.hubStatus.watch(homeId, (st) => {
        if (!active) return;
        if (st && isLeaseHeldByOtherHub(st, myHubId)) {
          setOtherHubStatus(st);
        } else {
          setOtherHubStatus(null);
        }
        if (st?.lastBeatAt) {
          const serverMs = timestampToMs(st.lastBeatAt);
          if (serverMs !== undefined) {
            setClockSkewWarn(isClockSkewed(Date.now(), serverMs));
          }
        }
      });

      return () => {
        unsubHome();
        unsubRules();
        unsubAlerts();
        window.clearInterval(notesRefreshTimer);
        unsubNotes();
        unsubStatus();
      };
    };

    let cleanupFns: (() => void) | undefined;
    void initHomeRepo().then((fn) => {
      if (active) cleanupFns = fn;
      else fn?.();
    });

    return () => {
      active = false;
      cleanupFns?.();
    };
  }, [pairedHome, myHubId]);

  const getOrCreateRouter = useCallback((): HybridRouter => {
    if (routerRef.current) return routerRef.current;
    const ports = createModelPorts(ai, config);
    const created = createHybridRouter({
      ports,
      queue: sharedOnDeviceQueue,
      getAvailability,
      config,
      telemetry: defaultTelemetry,
      reserveCloudUsage: (frames) => pairedHome?.demo
        ? Promise.resolve(true)
        : reserveCloudUsage(pairedHome?.homeId ?? '', frames),
    });
    routerRef.current = created;
    return created;
  }, [config, pairedHome?.homeId, pairedHome?.demo]);

  useEffect(() => {
    routerRef.current = null;
  }, [config, pairedHome?.homeId, pairedHome?.demo]);

  // Stop all running monitoring processes
  const stopRunningEngine = useCallback(() => {
    remotePublisherRef.current?.();
    remotePublisherRef.current = null;
    for (const monitor of cameraMonitorsRef.current.values()) monitor.stop();
    cameraMonitorsRef.current.clear();
    cameraTracksRef.current.clear();
    cameraSnapshotsRef.current.clear();
    cameraStatesRef.current.clear();
    try {
      heartbeatRef.current?.stop();
    } catch {
      // ignore
    }
    heartbeatRef.current = null;
    try {
      commandHandlerRef.current?.stop();
    } catch {
      // ignore
    }
    commandHandlerRef.current = null;
    try {
      leaderHandleRef.current?.release();
    } catch {
      // ignore
    }
    leaderHandleRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      stopRunningEngine();
    };
  }, [stopRunningEngine]);

  // Listen for fullscreen changes
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Periodic privacy expiry check (every 5s)
  useEffect(() => {
    if (!privacyUntilMs) return;
    const timer = window.setInterval(() => {
      const next = privacyCtrlRef.current.untilMs();
      if (next !== privacyUntilMs) {
        setPrivacyUntilMs(next);
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [privacyUntilMs]);

  // Effect 1: Hub session lifecycle (leadership, heartbeat, remote commands, AlertService, NoteWriter, Pipeline).
  // Kept independent of camera reconnect attempts so open fall episodes, absence timers, and notes survive drops.
  useEffect(() => {
    if (mode !== 'running' || typeof document === 'undefined') return;
    const onVis = () => {
      if (document.hidden) {
        setToast({
          variant: 'warning',
          message: 'This tab is hidden: monitoring may slow down',
        });
        void heartbeatRef.current?.beatNow('limited');
      } else {
        void heartbeatRef.current?.beatNow();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [mode]);

  // Start Hub Running Engine (leadership, heartbeat, commandHandler, camera + pipeline)
  useEffect(() => {
    if (mode !== 'running' || !pairedHome) return;
    if (paused) return;
    if (otherHubStatus && !leaseTakenOver) return;

    let cancelled = false;
    const startedCameraIds = new Set<string>();
    const homeId = pairedHome.homeId;

    const startAll = async () => {
      stopRunningEngine();
      setLeaderBlocked(false);

      // 1. Web Locks single-tab election
      const leader = await acquireHubLeadership();
      if (cancelled) {
        leader.release();
        return;
      }
      if (!leader.acquired) {
        setLeaderBlocked(true);
        return;
      }
      leaderHandleRef.current = leader;
      const hubUid = !pairedHome.demo ? auth?.currentUser?.uid : undefined;
      if (hubUid) uidRef.current = hubUid;
      const repos = reposRef.current;
      const cameraStates = cameraStatesRef.current;
      for (const { id } of monitoringCameras) cameraStates.set(id, 'connecting');
      setCameraStates(Object.fromEntries(cameraStates));
      const claims = primaryCamera
        ? createSharedIncidentClaims(() => zonesRef.current, primaryZoneCameraId!)
        : undefined;

      // 2. Heartbeat every 30s
      const hb = createHeartbeat({
        homeId,
        hubId: myHubId,
        hubUid,
        repos,
        getSnapshot: () => {
          const isPriv = privacyCtrlRef.current.active();
          const scopes = Array.from(cameraStates.values());
          const anyCameraOnline = scopes.includes('online');
          const camera = cameraStates.size > 0 && scopes.includes('offline') && !anyCameraOnline
            ? 'offline'
            : cameraStates.size > 0 ? 'ok' : cameraStatusRef.current;
          const snapshots = Array.from(cameraSnapshotsRef.current.values());
          const limited = scopes.some((state) => state !== 'online') ||
            snapshots.some((snapshot) => snapshot.coverage.state === 'limited');
          const state: HubState = pausedRef.current || document.hidden
            ? 'limited'
            : isPriv
              ? 'privacy'
              : camera === 'offline' || limited
                ? 'limited'
                : snapshotRef.current?.coverage.state ?? 'monitoring';
          return {
            state,
            camera,
            ai: aiAvailRef.current,
            fps: cameraStates.size > 0
              ? snapshots.reduce((fps, snapshot) => fps + snapshot.fps, 0)
              : snapshotRef.current?.fps ?? 0,
          };
        },
      });
      heartbeatRef.current = hb;
      hb.start();

      // 3. Remote command handler (ask & privacy commands from caregiver portal/mobile)
      const router = getOrCreateRouter();
      const cmdHandler = startCommandHandler({
        homeId,
        repos: reposRef.current,
        router,
        getHome: () => ({
          timezone: homeDocRef.current.timezone || 'UTC',
          zones: zonesRef.current,
        }),
        getNotesAndRollups: async () => {
          const rollups = await reposRef.current.rollups
            .list(homeId)
            .catch(() => []);
          return {
            notes: notesRef.current,
            rollups,
          };
        },
        onPrivacyChange: (untilMs) => {
          privacyCtrlRef.current.setUntil(untilMs);
          setPrivacyUntilMs(privacyCtrlRef.current.untilMs());
          if (untilMs !== null) {
            setViewMode('stick');
          }
          void hb.beatNow(untilMs !== null ? 'privacy' : 'monitoring');
        },
      });
      commandHandlerRef.current = cmdHandler;

      // 4. Every camera owns its source, inference, and reconnect lifecycle.
      const startFeed = (video: HTMLVideoElement, camera?: CameraConfig) => {
        const id = camera?.id ?? '';
        if (camera) startedCameraIds.add(id);
        const monitors = cameraMonitorsRef.current;
        const networkCamera = Boolean(camera) || cameraChoice === 'webrtc';
        const isPrimary = !camera || camera.id === primaryCamera?.id;
        const readFrame = async (request?: { focus?: FrameFocus }) => {
          if (!video.videoWidth || privacyCtrlRef.current.active()) return null;
          try {
            return await grabFrame(video, {
              longSide: 512, quality: 0.7, privacy: privacyCtrlRef.current, focus: request?.focus,
            });
          } catch {
            return null;
          }
        };

        const alerts = createAlertService({
          repos,
          homeId,
          camera: camera ? { id, name: camera.name } : undefined,
          claimSharedIncident: claims,
          getSettings: () => ({
            cloudFramesAllowed: homeDocRef.current.settings.cloudFramesAllowed && !strictLocalRef.current,
            alertImagesEnabled: homeDocRef.current.settings.alertImagesEnabled,
            strictLocal: strictLocalRef.current,
          }),
          privacy: privacyCtrlRef.current,
          onAlertCreated: (alert) => {
            if (cancelled) return;
            setIncidentNotice({ id: alert.id, title: alert.title, detail: alert.contextLine });
            setAlerts((current) => sortAlertsOpenFirst([
              { ...alert, serverAt: { seconds: Math.floor(alert.detectedAt / 1000), nanoseconds: 0 } },
              ...current.filter((existing) => existing.id !== alert.id),
            ]));
          },
          onSyncState: (alertId, state) => {
            if (cancelled) return;
            setAlertSync((current) => {
              const next = { ...current };
              if (state === 'saved') delete next[alertId];
              else next[alertId] = state;
              return next;
            });
          },
        });

        const monitor = monitorCamera({
          retries: networkCamera ? BACKOFF_STEPS_SEC.map((seconds) => seconds * 1000) : [],
          frameTimeoutMs: networkCamera ? 15000 : false,
          onState(state) {
            if (camera) {
              cameraStates.set(id, state);
              if (state !== 'online') {
                cameraTracksRef.current.delete(id);
                cameraSnapshotsRef.current.delete(id);
                if (viewedCameraRef.current === id) setSnapshot(null);
              }
              setCameraStates(Object.fromEntries(cameraStates));
              if (!pairedHome.demo && firebaseConfigured) void repos.cameras.setState(homeId, id, state).catch(() => {});
            } else {
              setCameraStatus(state === 'offline' ? 'offline' : 'ok');
              if (state === 'offline') setToast({ message: 'The camera is offline.', variant: 'warning' });
            }
            void hb.beatNow();
          },
          async connect({ signal, frameReceived, disconnected }) {
            let source: { stop(): void; pc?: RTCPeerConnection } | undefined;
            let runner: PoseRunnerHandle | undefined;
            let pipeline: ReturnType<typeof createPipeline> | undefined;
            let objects: ObjectRunnerHandle | null = null;
            let lastCloudNoteAt = -Infinity;
            const stream = createFrameStream();
            const dispose = () => {
              signal.removeEventListener('abort', dispose);
              runner?.stop();
              runner = undefined;
              objects?.stop();
              objects = null;
              if (cameraPipelinesRef.current.get(id) === pipeline) cameraPipelinesRef.current.delete(id);
              stream.close();
              pipeline?.stop();
              pipeline = undefined;
              source?.stop();
              source = undefined;
            };
            signal.addEventListener('abort', dispose, { once: true });
            try {
              source = networkCamera
                ? await openWebRtcSource(video, camera ? hubCameraWebRtcUrl(camera) : webrtcUrl, { signal })
                : await openSource(video, cameraChoice, clipId);
              signal.throwIfAborted();
              if (cameraChoice === 'clip') video.loop = true;
              const peer = source.pc;
              if (peer) {
                peer.oniceconnectionstatechange = () => {
                  if (peer.iceConnectionState === 'failed' || peer.iceConnectionState === 'disconnected') disconnected();
                };
              }

              const noteWriter = new NoteWriter({
                repos,
                homeId,
                heartbeatMs: config.notes.heartbeatMin * 60_000,
                simulated: pairedHome.demo,
                // Gemini Nano describes what the person is doing; when Nano is missing or
                // fails, the router falls back to cloud Gemini (if the home allows cloud
                // frames). Cloud notes are rate-limited to save cost.
                generateAiNote: async ({ posture, zone, focus, localEvidence, reason }) => {
                  if (privacyCtrlRef.current.active()) return null;
                  const frame = await readFrame({ focus });
                  if (!frame || signal.aborted) return null;
                  const room = zone ?? camera?.name;
                  const sinceCloud = Date.now() - lastCloudNoteAt;
                  const result = await router.writeNote({
                    frame: frame.base64,
                    poseContext: `posture: ${posture}${posture === 'unclear' ? ' (only the upper body is in view)' : ''}${room ? `, zone: ${room}` : ''}${localEvidence ? `, on-device detectors: ${localEvidence}` : ''}${frame.focus ? `. ${FOCUS_PROMPT_NOTE}` : ''}`,
                    zone: room,
                    allowCloud: sinceCloud >= (reason === 'change' ? CLOUD_NOTE_CHANGE_GAP_MS : CLOUD_NOTE_PERIODIC_MS),
                    policy: {
                      privacy: privacyCtrlRef.current.active(), strictLocal: strictLocalRef.current,
                      cloudFramesAllowed: homeDocRef.current.settings.cloudFramesAllowed && !strictLocalRef.current,
                      cloudCapReached: false, frameCapReached: false,
                    },
                  });
                  if (result.route === 'in_cloud') lastCloudNoteAt = Date.now();
                  return result.value
                    ? { note: result.value, route: result.route, latencyMs: result.latencyMs }
                    : null;
                },
              });
              pipeline = createPipeline({
                source: stream.iterable,
                router,
                alerts,
                noteWriter,
                repos,
                config,
                homeId,
                hubId: myHubId,
                reportVisibilityHeartbeat: false,
                manageHomeAbsence: isPrimary,
                hasPresenceOnOtherCameras: () => monitoringCameras.some((other) =>
                  id !== other.id && (
                    cameraStates.get(other.id) !== 'online' ||
                    Boolean(cameraSnapshotsRef.current.get(other.id)?.tracks.some((track) => track.lostForMs === 0))
                  ),
                ),
                getZones: () => zonesForCamera(zonesRef.current, camera?.id, primaryZoneCameraId),
                getRules: () => rulesRef.current,
                getTimezone: () => homeDocRef.current.timezone || 'UTC',
                getAiAvailability: () => aiAvailRef.current,
                privacy: privacyCtrlRef.current,
                getPolicy: (): Policy => ({
                  cloudFramesAllowed: homeDocRef.current.settings.cloudFramesAllowed && !strictLocalRef.current,
                  strictLocal: strictLocalRef.current,
                  privacy: privacyCtrlRef.current.active(),
                  cloudCapReached: false,
                  frameCapReached: false,
                }),
                grabFrame: readFrame,
                cropFrame: (base64, focus) =>
                  privacyCtrlRef.current.active() ? Promise.resolve(null) : cropEncodedFrame(base64, focus),
                getObjects: () => objects?.latest() ?? null,
                counterStore: localCounterStore(camera ? `${homeId}:${id}` : homeId),
                onSnapshot: (next) => {
                  if (!cancelled && !signal.aborted) {
                    cameraSnapshotsRef.current.set(id, next);
                    if (viewedCameraRef.current === camera?.id) setSnapshot(next);
                  }
                },
              });
              cameraPipelinesRef.current.set(id, pipeline);
              void pipeline.start().catch(disconnected);
              runner = await createPoseRunner(video, {
                numPoses: 4,
                targetFps: 15,
                minConfidence: config.detect.minPoseConfidence,
                useVideoFrameCallback: monitoringCameras.length < 2,
              }, (frame) => {
                if (signal.aborted) return;
                if (camera && !cameraTracksRef.current.has(id)) {
                  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
                  if (track) cameraTracksRef.current.set(id, track);
                }
                frameReceived();
                stream.push(frame);
              });
              signal.throwIfAborted();
              void createObjectRunner(video, { enabled: () => !privacyCtrlRef.current.active() }).then((handle) => {
                if (signal.aborted) handle?.stop();
                else objects = handle;
              });
              return dispose;
            } catch (error) {
              dispose();
              throw error;
            }
          },
        });
        monitors.set(id, monitor);
      };

      if (monitoringCameras.length === 0) {
        if (videoRef.current) startFeed(videoRef.current);
      } else {
        for (const camera of monitoringCameras) {
          const video = cameraVideosRef.current.get(camera.id);
          if (video) startFeed(video, camera);
        }
        if (hubUid && firebaseConfigured) {
          remotePublisherRef.current = startRemoteCameraPublisher({
            homeId,
            hubId: myHubId,
            hubUid,
            getTrack: (cameraId) => cameraTracksRef.current.get(cameraId) ?? null,
            canShare: () => !strictLocalRef.current && !privacyCtrlRef.current.active(),
          });
        }
      }
    };

    void startAll();

    return () => {
      cancelled = true;
      stopRunningEngine();
      if (!pairedHome.demo && firebaseConfigured) {
        for (const id of startedCameraIds) void reposRef.current.cameras.setState(homeId, id, 'offline').catch(() => {});
      }
    };
  }, [
    mode,
    pairedHome,
    paused,
    otherHubStatus,
    leaseTakenOver,
    leadershipAttempt,
    cameraChoice,
    webrtcUrl,
    clipId,
    monitoringCameras,
    primaryCamera,
    primaryZoneCameraId,
    config,
    getOrCreateRouter,
    myHubId,
    stopRunningEngine,
  ]);

  // Setup Checklist Handlers
  const handleTestWebRtc = async () => {
    setWebrtcTesting(true);
    setWebrtcTestResult(null);
    const scratchVideo = document.createElement('video');
    scratchVideo.muted = true;
    scratchVideo.playsInline = true;
    let handle: { stop(): void } | null = null;
    try {
      handle = await openWebRtcSource(scratchVideo, webrtcUrl.trim());
      setWebrtcTestResult({
        ok: true,
        message: 'Connected to go2rtc WebRTC stream successfully.',
      });
    } catch (err) {
      setWebrtcTestResult({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : 'Could not connect to go2rtc WebRTC URL.',
      });
    } finally {
      handle?.stop();
      setWebrtcTesting(false);
    }
  };

  const handleRequestCameraPermission = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraPermStatus('denied');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
      for (const track of stream.getTracks()) track.stop();
      setCameraPermStatus('granted');
    } catch {
      setCameraPermStatus('denied');
    }
  };

  const handleRequestNotifPermission = async () => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      setNotifPermStatus('unsupported');
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      setNotifPermStatus(perm === 'granted' ? 'granted' : 'denied');
    } catch {
      setNotifPermStatus('denied');
    }
  };

  const handlePrepareOnDeviceAi = async () => {
    setPreparingAi(true);
    setAiPrepProgress(0);
    setAiPrepMessage(null);
    try {
      const updated = await prepareOnDeviceModel(ai, (progress) => {
        const pct = progress <= 1 ? Math.round(progress * 100) : Math.round(progress);
        setAiPrepProgress(Math.max(0, Math.min(100, pct)));
      });
      setAiAvailability(updated);
      if (updated.text !== 'ready') {
        setAiPrepMessage(
          'On-device Gemini Nano could not be activated in this browser (Chrome requires Gemini Nano flags and ~22 GB free space). Cloud AI will be used automatically.',
        );
      }
    } catch {
      setAiPrepMessage(
        'On-device Gemini Nano could not be prepared right now. Cloud AI will be used automatically.',
      );
    } finally {
      setAiPrepProgress(null);
      setPreparingAi(false);
    }
  };

  const handleEnableWakeLock = async () => {
    if (!wakeLockRef.current) return;
    const ok = await wakeLockRef.current.request();
    if (ok) {
      setWakeLockActive(true);
      setWakeLockUnsupported(false);
    } else {
      setWakeLockActive(false);
      setWakeLockUnsupported(true);
    }
  };

  const handleStartMonitoring = async () => {
    saveSourcePrefs({ choice: cameraChoice, webrtcUrl, clipId, catalogMode });
    setPosePreloading(true);
    try {
      await preloadPoseModel();
    } catch {
      // Allow starting even if preload warns; pose runner reports error honestly
    } finally {
      setPosePreloading(false);
    }
    setPaused(false);
    setMode('running');
  };

  const handleConfirmPause = async () => {
    setPauseDialogOpen(false);
    setPaused(true);
    setCameraStatus('paused');
    stopRunningEngine();
    if (pairedHome) {
      const nowMs = Date.now();
      try {
        await reposRef.current.hubStatus.beat(pairedHome.homeId, {
          hubId: myHubId,
          state: 'limited',
          camera: 'paused',
          ai: aiAvailability,
          fps: 0,
          version: '0.1.0',
        });
        await reposRef.current.notes.create(pairedHome.homeId, {
          detectedAt: nowMs,
          untilAt: nowMs,
          activity: 'Monitoring paused',
          posture: 'unclear',
          concern: 'low',
          summary: `Monitoring paused manually on the Home Hub at ${formatHomeTime(nowMs, homeDoc.timezone || 'UTC')}.`,
          source: 'pose_only',
          simulated: pairedHome.demo,
        });
      } catch {
        // Ignore offline write errors
      }
    }
    setToast({
      variant: 'warning',
      message: 'Monitoring paused. Safety detection is stopped until you resume.',
    });
  };

  const handleResumeMonitoring = () => {
    setPaused(false);
    setCameraStatus('ok');
  };

  const handleToggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await stageRootRef.current?.requestFullscreen();
      }
    } catch {
      // ignore unsupported fullscreen
    }
  };

  const handleOpenZones = async () => {
    const video = viewedCamera ? cameraVideosRef.current.get(viewedCamera.id) : videoRef.current;
    let snapshotUrl: string | undefined;
    if (video?.videoWidth && !privacyCtrlRef.current.active()) {
      try {
        const grabbed = await grabFrame(video, {
          longSide: 768,
          quality: 0.75,
        });
        snapshotUrl = `data:image/jpeg;base64,${grabbed.base64}`;
        if (!viewedCamera && pairedHome) sessionStorage.setItem(`${HUB_SNAPSHOT_SESSION_KEY}_${pairedHome.homeId}`, snapshotUrl);
      } catch {
        // ignore snapshot failure
      }
    }
    if (viewedCamera && !snapshotUrl) {
      setToast({ message: 'Show this camera while monitoring to capture a room snapshot.', variant: 'warning' });
      return;
    }
    // Single local source while monitoring: edit areas in place without stopping.
    if (!viewedCamera && mode === 'running' && pairedHome) {
      setHubZoneSnapshot(snapshotUrl ?? null);
      setZonesModalOpen(true);
      return;
    }
    navigate('/hub/zones', {
      state: {
        homeId: pairedHome?.homeId,
        zones: zonesForCamera(zones, viewedCamera?.id, primaryZoneCameraId),
        allZones: zones,
        snapshotUrl,
        camera: viewedCamera && { id: viewedCamera.id, name: viewedCamera.name, primaryCameraId: primaryZoneCameraId! },
      },
    });
  };

  const handleSaveHubZonesInPlace = async (nextZones: Zone[]) => {
    setZones(nextZones);
    if (pairedHome && firebaseConfigured && pairedHome.homeId !== 'demo-local-home') {
      try {
        await reposRef.current.homes.updateZones(pairedHome.homeId, nextZones);
      } catch {
        // Local copy already persisted by ZoneEditor; keep active in memory
      }
    }
    setZonesModalOpen(false);
    setToast({
      variant: 'success',
      message: `Saved ${nextZones.length} room zone${nextZones.length === 1 ? '' : 's'}. Monitoring continues live.`,
    });
  };

  const handleToggleStrictLocal = async (next: boolean) => {
    setStrictLocal(next);
    if (pairedHome) {
      try {
        await reposRef.current.homes.updateSettings(pairedHome.homeId, {
          strictLocal: next,
        });
      } catch {
        // Hub role may not have settings write access; keep local toggle active
      }
    }
  };

  const handleAckSave = async (payload: AckSheetSavePayload) => {
    if (!ackAlert || !pairedHome) return;
    setAckSaving(true);
    try {
      await reposRef.current.alerts.acknowledge(
        pairedHome.homeId,
        ackAlert.id,
        uidRef.current,
        'Home Hub',
        payload.outcome,
        payload.note || undefined,
      );
      setAckAlert(null);
    } finally {
      setAckSaving(false);
    }
  };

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
          label: [snapshot.identitiesByTrack?.[tr.id]?.name, trackLabel(feat?.stance ?? feat?.posture, snapshot.activitiesByTrack?.[tr.id])]
            .filter(Boolean).join(' · ') || undefined,
        };
      });
  }, [snapshot]);

  const homeTz = homeDoc.timezone || 'UTC';
  const privacyActive = Boolean(privacyUntilMs && privacyUntilMs > Date.now());
  const privacyUntilLabel = privacyUntilMs
    ? formatHomeTime(privacyUntilMs, homeTz)
    : undefined;
  const effectiveViewMode: 'camera' | 'stick' = privacyActive ? 'stick' : viewMode;
  const effectiveHubState: HubState = paused
    ? 'limited'
    : privacyActive
      ? 'privacy'
      : cameraStatus === 'offline'
        ? 'limited'
        : snapshot?.coverage.state ?? 'monitoring';

  // MODE 1: PAIR
  if (mode === 'pair' || !pairedHome) {
    return (
      <div className="min-h-screen bg-[#F8F7F4]">
        <header className="border-b border-[#E5E1D8] bg-white">
          <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3 sm:px-6">
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center gap-2 font-bold tracking-tight text-[#171C26]"
            >
              <LookoutMark tiled />
              <span>Lookout Home Hub</span>
            </Link>
            <Link
              to="/hub/pair"
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-[#0F766E] hover:underline"
            >
              Standalone pairing page
            </Link>
          </div>
        </header>
        <PairPage
          embedded
          onPaired={(paired) => {
            setPairedHome(paired);
            setMode('setup');
          }}
        />
      </div>
    );
  }

  // MODE 2: SETUP CHECKLIST
  if (mode === 'setup') {
    const cameraSourceReady =
      cameraChoice === 'clip' ||
      (cameraChoice === 'webcam' && cameraPermStatus !== 'denied') ||
      (cameraChoice === 'webrtc' && (monitoringCameras.length > 0 || webrtcUrl.trim().length > 0));

    return (
      <div className="min-h-dvh bg-[#F8F7F4] text-[#171C26]">
        <header className="border-b border-[#E5E1D8] bg-white">
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center gap-2 font-bold tracking-tight text-[#171C26]"
            >
              <LookoutMark tiled />
              <span>Lookout Home Hub</span>
            </Link>

            <div className="flex items-center gap-2">
              <span className="rounded-full bg-[#E6F4F1] px-3 py-1 text-xs font-semibold text-[#0D5F59]">
                {pairedHome.homeName}
              </span>
              <button
                type="button"
                onClick={() => {
                  clearActiveHubHome();
                  setPairedHome(null);
                  setMode('pair');
                }}
                className="inline-flex min-h-[40px] items-center rounded-full border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#525D70] hover:bg-[#F8F7F4] hover:text-[#171C26]"
              >
                Switch home
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-4xl space-y-7 px-4 py-7 sm:px-6 sm:py-10">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="page-title text-[#171C26]">
                Set up Home Hub
              </h1>
              <p className="page-intro text-[#525D70]">
                Pick a camera source, check optional features, then start monitoring.
              </p>
            </div>

            <button
              type="button"
              disabled={!cameraSourceReady || posePreloading}
              onClick={() => void handleStartMonitoring()}
              className="btn-primary min-h-[48px] shrink-0 px-6 text-sm disabled:opacity-50"
            >
              {posePreloading ? (
                <>
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                  <span>Loading vision model…</span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                  <span>Start monitoring</span>
                </>
              )}
            </button>
          </div>

          <div className="surface-card divide-y divide-[#E5E1D8]">
            {/* 1. Camera source */}
            <div className="space-y-4 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Camera className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <h2 className="section-title text-[#171C26]">1. Camera source</h2>
                </div>
                <span className="text-xs font-semibold text-[#0D5F59]">
                  Required
                </span>
              </div>

              <div className="inline-grid w-full grid-cols-3 gap-1.5 rounded-2xl border border-[#E5E1D8] bg-[#F1EFE9] p-1">
                {(
                  [
                    { id: 'webrtc', label: 'Tapo / CCTV' },
                    { id: 'webcam', label: 'Webcam' },
                    { id: 'clip', label: 'Demo clip' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setCameraChoice(opt.id)}
                    className={`min-h-[42px] rounded-xl px-3 text-sm font-semibold transition-colors ${
                      cameraChoice === opt.id
                        ? 'bg-white text-[#0D5F59] shadow-xs'
                        : 'text-[#525D70] hover:text-[#171C26]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {cameraChoice === 'webrtc' && (
                <>
                  <CameraCatalogSetup
                    key={pairedHome.homeId}
                    homeId={pairedHome.homeId}
                    repository={!pairedHome.demo && firebaseConfigured ? firestoreRepos.cameras : undefined}
                    monitoringUrl={webrtcUrl}
                    onCatalogChange={setCameraCatalog}
                    onMonitor={(camera) => {
                      setWebrtcUrl(hubCameraWebRtcUrl(camera));
                      setCatalogMode(true);
                      setViewCameraId(camera.id);
                      setWebrtcTestResult(null);
                    }}
                  />
                  <details className="rounded-xl border border-[#E5E1D8] p-3">
                    <summary className="cursor-pointer text-sm font-semibold">Advanced camera URL</summary>
                    <div className="space-y-2.5 rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] p-4">
                      <label
                        htmlFor="hub-go2rtc-url"
                        className="block text-xs font-semibold text-[#171C26]"
                      >
                        go2rtc WebRTC stream URL
                      </label>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <input
                          id="hub-go2rtc-url"
                          type="url"
                          value={webrtcUrl}
                          onChange={(e) => {
                            setWebrtcUrl(e.target.value);
                            setCatalogMode(false);
                          }}
                          placeholder={DEFAULT_GO2RTC_URL}
                          className="min-h-[44px] flex-1 rounded-xl border border-[#E5E1D8] bg-white px-3.5 font-mono text-xs text-[#171C26]"
                        />
                        <button
                          type="button"
                          disabled={webrtcTesting || !webrtcUrl.trim()}
                          onClick={() => void handleTestWebRtc()}
                          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-full bg-[#0F766E] px-4 text-sm font-semibold text-white hover:bg-[#0D5F59] disabled:opacity-50"
                        >
                          {webrtcTesting ? (
                            <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                          ) : (
                            <Play className="h-4 w-4" aria-hidden="true" />
                          )}
                          <span>Test</span>
                        </button>
                      </div>
                      <p className="text-xs text-[#525D70]">
                        Configure your camera RTSP feed in{' '}
                        <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#171C26]">
                          docs/go2rtc.yaml
                        </code>{' '}
                        and run go2rtc locally so video stays strictly on your LAN.
                      </p>
                      {webrtcTestResult && (
                        <p
                          role="status"
                          className={`rounded-xl border px-3 py-2 text-xs font-medium ${
                            webrtcTestResult.ok
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                              : 'border-rose-200 bg-rose-50 text-rose-900'
                          }`}
                        >
                          {webrtcTestResult.message}
                        </p>
                      )}
                    </div>
                  {cameraCatalog.length > 0 && cameraChoice === 'webrtc' && (
                    <button
                      type="button"
                      className="inline-flex min-h-[44px] items-center rounded-xl border border-[#E5E1D8] bg-white px-3 text-xs font-semibold text-[#0F766E]"
                      aria-pressed={catalogMode}
                      onClick={() => setCatalogMode((current) => !current)}
                    >
                      {catalogMode ? 'Use custom WebRTC URL' : 'Monitor saved cameras'}
                    </button>
                  )}
                  </details>
                </>
              )}

              {cameraChoice === 'clip' && (
                <div className="rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] p-4">
                  <label
                    htmlFor="hub-demo-clip-select"
                    className="block text-xs font-semibold text-[#171C26]"
                  >
                    Select bundled demo clip
                  </label>
                  <select
                    id="hub-demo-clip-select"
                    value={clipId}
                    onChange={(e) => setClipId(e.target.value)}
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-sm text-[#171C26]"
                  >
                    {DEMO_CLIPS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label} — {c.description}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* 2. Camera permission */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-5 sm:p-6">
              <div>
                <h2 className="text-sm font-semibold text-[#171C26]">2. Camera permission</h2>
                <p className="mt-0.5 text-xs text-[#525D70]">
                  {cameraChoice === 'webcam'
                    ? cameraPermStatus === 'granted'
                      ? 'Browser webcam permission granted.'
                      : cameraPermStatus === 'denied'
                        ? 'Camera permission blocked in browser settings.'
                        : 'Allow browser access to your webcam.'
                    : 'Not required for Demo clip or go2rtc WebRTC streams.'}
                </p>
              </div>
              {cameraChoice === 'webcam' ? (
                <button
                  type="button"
                  onClick={() => void handleRequestCameraPermission()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] hover:bg-[#F8F7F4]"
                >
                  {cameraPermStatus === 'granted' ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                      <span>Allowed</span>
                    </>
                  ) : (
                    <span>Allow</span>
                  )}
                </button>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>Ready</span>
                </span>
              )}
            </div>

            {/* 3. Notifications */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-5 sm:p-6">
              <div>
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#171C26]">
                  <Bell className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>3. Browser notifications</span>
                </h2>
                <p className="mt-0.5 text-xs text-[#525D70]">
                  {notifPermStatus === 'granted'
                    ? 'Desktop notifications enabled on this Hub computer.'
                    : notifPermStatus === 'denied'
                      ? 'Notifications blocked; alerts still sync to caregivers.'
                      : 'Optional local alerts on this computer.'}
                </p>
              </div>
              <button
                type="button"
                disabled={notifPermStatus === 'granted' || notifPermStatus === 'unsupported'}
                onClick={() => void handleRequestNotifPermission()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] hover:bg-[#F8F7F4] disabled:opacity-60"
              >
                {notifPermStatus === 'granted' ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                    <span>Allowed</span>
                  </>
                ) : (
                  <span>Allow</span>
                )}
              </button>
            </div>

            {/* 4. On-device AI */}
            <div className="space-y-3 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#171C26]">
                    <Cpu className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                    <span>4. On-device AI (Gemini Nano)</span>
                  </h2>
                  <p className="mt-0.5 text-xs text-[#525D70]">
                    {aiAvailability.text === 'ready'
                      ? `On-device model ready (text: ${aiAvailability.text}, image: ${aiAvailability.image}).`
                      : aiAvailability.text === 'downloading'
                        ? 'Model is ready to download in Chrome via Firebase AI Logic.'
                        : 'Not available: cloud will be used'}
                  </p>
                </div>

                {aiAvailability.text === 'ready' ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-900">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Ready</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={preparingAi}
                    onClick={() => void handlePrepareOnDeviceAi()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#0F766E] bg-[#E6F4F1] px-4 text-sm font-semibold text-[#0D5F59] hover:bg-[#0F766E] hover:text-white disabled:opacity-60"
                  >
                    {preparingAi && (
                      <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                    )}
                    <span>{preparingAi ? 'Preparing…' : 'Prepare on-device AI'}</span>
                  </button>
                )}
              </div>

              {preparingAi && aiPrepProgress !== null && (
                <div>
                  <div className="mb-1 flex justify-between text-xs text-[#525D70]">
                    <span>Downloading on-device model…</span>
                    <span className="font-mono font-semibold">{aiPrepProgress}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#F1EFE9]">
                    <div
                      className="h-full rounded-full bg-[#0F766E] transition-all"
                      style={{ width: `${aiPrepProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {!preparingAi && aiPrepMessage && aiAvailability.text !== 'ready' && (
                <p className="rounded-lg bg-[#F7F6F2] px-3 py-2 text-xs text-[#525D70]">
                  {aiPrepMessage}
                </p>
              )}
            </div>

            {/* 5. Keep awake (Wake Lock) */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-5 sm:p-6">
              <div>
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#171C26]">
                  <Sun className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>5. Keep screen awake</span>
                </h2>
                <p className="mt-0.5 text-xs text-[#525D70]">
                  {wakeLockActive
                    ? 'Screen Wake Lock active so Chrome keeps tracking uninterrupted.'
                    : wakeLockUnsupported
                      ? 'Wake Lock not supported here — disable computer sleep in OS power settings.'
                      : 'Prevents the display from sleeping while monitoring.'}
                </p>
              </div>
              <button
                type="button"
                disabled={wakeLockActive}
                onClick={() => void handleEnableWakeLock()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] hover:bg-[#F8F7F4] disabled:opacity-60"
              >
                {wakeLockActive ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                    <span>Enabled</span>
                  </>
                ) : (
                  <span>Enable</span>
                )}
              </button>
            </div>

            {/* 6. Zones */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-5 sm:p-6">
              <div>
                <h2 className="flex items-center gap-1.5 text-sm font-semibold text-[#171C26]">
                  <MapPin className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>6. Room zones ({zones.length})</span>
                </h2>
                <p className="mt-0.5 text-xs text-[#525D70]">
                  {viewedCamera
                    ? 'Open a camera while monitoring to draw its zones on a live snapshot.'
                    : 'Mark beds, sofas, TV ignore areas, and exit doorways for fewer false alarms.'}
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(viewedCamera)}
                onClick={() => void handleOpenZones()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] hover:bg-[#F8F7F4]"
              >
                <MapPin className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <span>Draw zones</span>
              </button>
            </div>
          </div>

          {/* Start Monitoring CTA */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <Link
              to={`/home/${pairedHome.homeId}`}
              className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-[#0F766E] hover:underline underline-offset-4"
            >
              <span>Open Caregiver Portal</span>
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </Link>

            <button
              type="button"
              disabled={!cameraSourceReady || posePreloading}
              onClick={() => void handleStartMonitoring()}
              className="btn-primary min-h-[50px] px-7 text-sm sm:text-base disabled:opacity-50"
            >
              {posePreloading ? (
                <>
                  <Loader2 className="h-5 w-5 motion-safe:animate-spin" aria-hidden="true" />
                  <span>Loading vision model…</span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                  <span>Start monitoring</span>
                </>
              )}
            </button>
          </div>

          <Disclaimer compact />
        </main>
      </div>
    );
  }

  // MODE 3: RUNNING VIEW
  const openAlertsCount = alerts.filter((a) => a.status === 'open').length;

  return (
    <div
      ref={stageRootRef}
      className="flex min-h-dvh flex-col bg-[#0B111B] text-slate-100 lg:h-dvh lg:overflow-hidden"
    >
      {/* Running View Top Toolbar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 bg-[#121A28] px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-2 font-bold tracking-tight text-white">
            <LookoutMark tiled size={26} className="rounded-md ring-1 ring-white/15" />
            <span className="truncate text-sm sm:text-base">{pairedHome.homeName}</span>
          </span>

          <span className="hidden h-4 w-px bg-slate-700/80 sm:block" aria-hidden="true" />

          <StatusPill
            state={effectiveHubState}
            privacyUntilLabel={privacyUntilLabel}
            fps={snapshot?.fps ?? 0}
            dark
            size="sm"
            className="px-0"
          />

          <span className="hidden font-mono text-xs tabular-nums text-slate-400 md:inline">
            {formatHomeTime(Date.now(), homeTz)} home time
          </span>
        </div>

        {/* Action controls: quiet view tools | primary state toggle | utility */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={privacyActive}
            onClick={() =>
              setViewMode((m) => (m === 'camera' ? 'stick' : 'camera'))
            }
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
              effectiveViewMode === 'stick'
                ? 'bg-teal-500/15 text-teal-200 ring-1 ring-teal-500/35'
                : 'text-slate-300 hover:bg-slate-800 hover:text-white'
            }`}
          >
            {effectiveViewMode === 'stick' ? (
              <>
                <Camera className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
                <span>Camera</span>
              </>
            ) : (
              <>
                <EyeOff className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
                <span>Stick figure</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleOpenZones()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white"
          >
            <MapPin className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
            <span>Zones</span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white"
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Exit</span>
              </>
            ) : (
              <>
                <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Full screen</span>
              </>
            )}
          </button>

          <span className="mx-1 hidden h-4 w-px bg-slate-700/80 sm:block" aria-hidden="true" />

          {paused ? (
            <button
              type="button"
              onClick={handleResumeMonitoring}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#0F766E] px-4 text-xs font-semibold text-white shadow-xs hover:bg-[#0D5F59]"
            >
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Resume monitoring</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setPauseDialogOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-950/50 px-3.5 text-xs font-semibold text-amber-200 hover:bg-amber-900/60"
            >
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Pause</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              stopRunningEngine();
              setMode('setup');
            }}
            aria-label="Hub settings"
            title="Hub settings"
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-3 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white"
          >
            <Settings className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden md:inline">Settings</span>
          </button>

          <button
            type="button"
            aria-label={drawerOpen ? 'Hide side drawer' : 'Show side drawer'}
            title={drawerOpen ? 'Hide side panel' : 'Show side panel'}
            onClick={() => setDrawerOpen((v) => !v)}
            className={`relative inline-flex h-[38px] w-[38px] items-center justify-center rounded-full transition-colors ${
              drawerOpen
                ? 'bg-slate-800 text-white'
                : 'text-slate-300 hover:bg-slate-800 hover:text-white'
            }`}
          >
            {drawerOpen ? (
              <PanelRightClose className="h-4 w-4" aria-hidden="true" />
            ) : (
              <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
            )}
            {!drawerOpen && openAlertsCount > 0 && (
              <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500" />
            )}
          </button>
        </div>
      </header>

      {/* Banners: Privacy Mode / Clock Skew / Toast */}
      {Object.keys(alertSync).length > 0 && (
        <div role="alert" className="shrink-0 bg-amber-950 px-4 py-2.5 text-xs font-medium text-amber-100">
          {Object.values(alertSync).includes('failed')
            ? 'An alert could not sync. Local monitoring continues; check your connection and sign-in.'
            : 'Alerts are waiting to sync. Local monitoring continues; remote delivery is not confirmed.'}
        </div>
      )}
      {privacyActive && privacyUntilLabel && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-700 bg-slate-800/95 px-4 py-2 text-xs font-medium text-slate-100"
        >
          <span className="inline-flex items-center gap-2">
            <EyeOff className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
            <span>{COPY.privacyOn(privacyUntilLabel)}</span>
          </span>
        </div>
      )}

      {clockSkewWarn && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b border-amber-500/40 bg-amber-950/80 px-4 py-2 text-xs text-amber-100"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
          <span>
            This computer&apos;s clock appears off by more than 2 minutes. Sync your system
            clock for accurate home schedules.
          </span>
        </div>
      )}

      {incidentNotice && <IncidentNotice key={incidentNotice.id} title={incidentNotice.title} detail={incidentNotice.detail} onDismiss={()=>setIncidentNotice(null)} onOpen={()=>{window.open('/home/'+encodeURIComponent(pairedHome!.homeId)+'/alerts/'+encodeURIComponent(incidentNotice.id),'_blank','noopener');setIncidentNotice(null);}}/>}
      {toast && !incidentNotice && (
        <div className="shrink-0 px-4 pt-2.5">
          <Toast
            open
            variant={toast.variant}
            message={toast.message}
            onDismiss={() => setToast(null)}
            durationMs={6000}
          />
        </div>
      )}

      {/* Single-Tab Web Lock Blocker OR Other-Hub Lease Warning */}
      {leaderBlocked ? (
        <main className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-2xl border border-amber-500/35 bg-[#121A28] p-6 text-center">
            <AlertCircle className="mx-auto h-9 w-9 text-amber-400" aria-hidden="true" />
            <h1 className="mt-4 text-xl font-bold text-white">
              This Hub is already running in another tab
            </h1>
            <p className="mt-2 text-sm text-slate-300">
              Only one browser tab runs camera tracking at a time to prevent duplicate alerts.
            </p>
            <button
              type="button"
              onClick={() => setLeadershipAttempt((attempt) => attempt + 1)}
              className="btn-primary mt-5 px-5 text-sm"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Check again</span>
            </button>
          </div>
        </main>
      ) : otherHubStatus && !leaseTakenOver ? (
        <main className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-2xl border border-amber-500/35 bg-[#121A28] p-6 text-center">
            <Monitor className="mx-auto h-9 w-9 text-amber-400" aria-hidden="true" />
            <h1 className="mt-4 text-xl font-bold text-white">
              Another Home Hub is active
            </h1>
            <p className="mt-2 text-sm text-slate-300">
              Hub <code className="font-mono text-amber-200">{otherHubStatus.hubId}</code>{' '}
              checked in recently ({Math.round(otherHubStatus.fps)} fps). Take over only if
              this computer should replace it.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setMode('setup')}
                className="inline-flex min-h-[44px] items-center rounded-full border border-slate-700 bg-[#0B111B] px-4 text-sm font-semibold text-slate-200 hover:bg-slate-800"
              >
                Back to setup
              </button>
              <button
                type="button"
                onClick={() => setLeaseTakenOver(true)}
                className="inline-flex min-h-[44px] items-center rounded-full bg-amber-600 px-5 text-sm font-semibold text-white hover:bg-amber-500"
              >
                Take over
              </button>
            </div>
          </div>
        </main>
      ) : (
        /* Main Stage + Independently Scrollable Dark Side Drawer */
        <div className="flex flex-1 min-h-0 flex-col lg:flex-row lg:overflow-hidden">
          {/* Primary Viewport-Locked Camera Stage */}
          <main className="flex flex-1 min-h-0 min-w-0 flex-col gap-2.5 p-3 sm:p-4">
            {/* Multi-camera pill switcher */}
            {monitoringCameras.length > 0 && (
              <div
                className="flex shrink-0 flex-wrap items-center gap-1.5"
                role="group"
                aria-label="Monitored cameras"
              >
                {monitoringCameras.map((camera) => {
                  const isSelected = viewedCamera?.id === camera.id;
                  const state = paused ? 'paused' : cameraStates[camera.id] ?? 'connecting';
                  const dotColor =
                    state === 'online'
                      ? 'bg-emerald-400'
                      : state === 'paused' || state === 'connecting'
                        ? 'bg-amber-400'
                        : 'bg-rose-400';
                  return (
                    <button
                      key={camera.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setViewCameraId(camera.id)}
                      className={`inline-flex min-h-[36px] items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition-colors ${
                        isSelected
                          ? 'border-teal-400/70 bg-teal-500/15 text-white'
                          : 'border-slate-800 bg-[#121A28] text-slate-300 hover:border-slate-700 hover:text-white'
                      }`}
                    >
                      <span className={`h-2 w-2 shrink-0 rounded-full ${dotColor}`} aria-hidden="true" />
                      <span>{camera.name}</span>
                      <span className="font-normal text-slate-400">{state}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Maximized Video Stage (Container-Query Exact Aspect Fit: zero void, zero clipping) */}
            <div
              className="relative flex flex-1 min-h-[280px] items-center justify-center overflow-hidden rounded-2xl border border-slate-800/90 bg-[#070B12]"
              style={{ containerType: 'size' }}
            >
              <div
                className="relative overflow-hidden rounded-lg"
                style={{
                  aspectRatio: String(videoAspect),
                  width: `min(100cqw, calc(100cqh * ${videoAspect}))`,
                  height: `min(100cqh, calc(100cqw / ${videoAspect}))`,
                }}
              >
                {monitoringCameras.length === 0 && <video
                  ref={videoRef}
                  muted
                  playsInline
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    if (v.videoWidth > 0 && v.videoHeight > 0) {
                      setVideoAspect(v.videoWidth / v.videoHeight);
                    }
                  }}
                  onResize={(e) => {
                    const v = e.currentTarget;
                    if (v.videoWidth > 0 && v.videoHeight > 0) {
                      setVideoAspect(v.videoWidth / v.videoHeight);
                    }
                  }}
                  className={`block h-full w-full object-fill transition-opacity ${
                    effectiveViewMode === 'stick' || paused ? 'opacity-0' : 'opacity-100'
                  }`}
                />}
                {monitoringCameras.map((camera) => (
                  <video
                    key={camera.id}
                    ref={(element) => {
                      if (element) cameraVideosRef.current.set(camera.id, element);
                      else cameraVideosRef.current.delete(camera.id);
                    }}
                    autoPlay
                    muted
                    playsInline
                    aria-hidden={viewedCamera?.id !== camera.id}
                    onResize={({ currentTarget: video }) => {
                      if (viewedCameraRef.current === camera.id && video.videoWidth && video.videoHeight) {
                        setVideoAspect(video.videoWidth / video.videoHeight);
                      }
                    }}
                    className={`absolute inset-0 h-full w-full object-fill transition-opacity ${
                      viewedCamera?.id === camera.id && effectiveViewMode === 'camera' && !paused
                        ? 'opacity-100'
                        : 'pointer-events-none opacity-0'
                    }`}
                  />
                ))}

                <div className="pointer-events-none absolute inset-0">
                  <StickFigureCanvas
                    tracks={stickTracks}
                    privacyOnly={effectiveViewMode === 'stick'}
                    showTrackIds
                  />
                </div>

                <ZoneOverlay zones={zonesForCamera(zones, viewedCamera?.id, primaryZoneCameraId)} showLabels />
                <FaceOverlay faces={people.faces} />
              </div>

              {paused && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B111B]/85 p-6 text-center backdrop-blur-xs">
                  <Pause className="h-9 w-9 text-amber-400" aria-hidden="true" />
                  <p className="mt-3 text-lg font-bold text-white">Monitoring paused</p>
                  <p className="mt-1 text-sm text-slate-300">
                    Local pose tracking and alerts are on hold.
                  </p>
                  <button
                    type="button"
                    onClick={handleResumeMonitoring}
                    className="btn-primary mt-5 px-6 text-sm"
                  >
                    <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                    <span>Resume monitoring</span>
                  </button>
                </div>
              )}
            </div>

            {/* Bottom Telemetry Bar */}
            <TelemetryBar
              dark
              className="shrink-0"
              counters={counters}
              entries={traceEntries}
              strictLocal={strictLocal}
              onToggleStrictLocal={(next) => void handleToggleStrictLocal(next)}
              aiAvailability={aiAvailability}
            />
          </main>

          {/* Collapsible Dark Side Drawer (scrolls independently) */}
          {drawerOpen && (
            <aside
              aria-label="Home Hub activity drawer"
              className="flex w-full shrink-0 flex-col border-t border-slate-800/90 bg-[#121A28] lg:h-full lg:min-h-0 lg:w-[370px] lg:border-t-0 lg:border-l"
            >
              <div
                role="tablist"
                aria-label="Hub drawer tabs"
                className="grid shrink-0 grid-cols-4 gap-1 border-b border-slate-800/90 p-2"
              >
                {(
                  [
                    { id: 'alerts', label: 'Alerts', count: openAlertsCount, urgent: openAlertsCount > 0 },
                    { id: 'notes', label: 'Notes', count: notes.length, urgent: false },
                    { id: 'people', label: 'People', count: people.state.pending.length, urgent: people.state.pending.length > 0 },
                    { id: 'trace', label: 'Trace', count: null, urgent: false },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={drawerTab === t.id}
                    onClick={() => setDrawerTab(t.id)}
                    className={`inline-flex min-h-[38px] items-center justify-center gap-1 rounded-full px-2 text-xs font-semibold transition-colors ${
                      drawerTab === t.id
                        ? 'bg-[#0F766E] text-white'
                        : 'text-slate-400 hover:bg-slate-800/80 hover:text-white'
                    }`}
                  >
                    <span>{t.label}</span>
                    {typeof t.count === 'number' && t.count > 0 && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums ${
                          drawerTab === t.id
                            ? 'bg-white/20 text-white'
                            : t.urgent
                              ? 'bg-rose-500/25 text-rose-200'
                              : 'bg-slate-800 text-slate-300'
                        }`}
                      >
                        {t.count > 99 ? '99+' : t.count}
                      </span>
                    )}
                  </button>
                ))}
              </div>

              <div className="dark-scroll flex-1 min-h-0 space-y-2.5 overflow-y-auto p-3">
                {drawerTab === 'alerts' &&
                  (alerts.length === 0 ? (
                    <div className="rounded-2xl border border-slate-800 bg-[#0B111B]/80 p-6 text-center text-xs text-slate-400">
                      No alerts recorded. Safety monitoring is active.
                    </div>
                  ) : (
                    alerts.slice(0, 10).map((alert) => (
                      <AlertCard
                        key={alert.id}
                        alert={alert}
                        tz={homeTz}
                        compact
                        dark
                        onAcknowledge={() => setAckAlert(alert)}
                      />
                    ))
                  ))}

                {drawerTab === 'notes' && (snapshot?.ruleCounters?.length ?? 0) > 0 && (
                  <div className="rounded-2xl border border-slate-800 bg-[#0B111B]/80 p-3 text-xs text-slate-300" data-testid="hub-rule-counters">
                    <p className="mb-1.5 font-semibold text-slate-100">Counting rules</p>
                    <ul className="space-y-1">
                      {snapshot!.ruleCounters.map((c) => (
                        <li key={`${c.ruleId}:${c.clauseIndex}`} className="flex items-center justify-between gap-2">
                          <span className="truncate">{c.label}</span>
                          <span className="shrink-0 font-mono font-semibold text-teal-300">
                            {c.count} since {formatHomeTime(c.windowStart, homeTz)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {drawerTab === 'notes' &&
                  (notes.length === 0 ? (
                    <div className="rounded-2xl border border-slate-800 bg-[#0B111B]/80 p-6 text-center text-xs text-slate-400">
                      Activity notes appear here as movement is observed.
                    </div>
                  ) : (
                    notes.slice(0, 15).map((note) => (
                      <NoteRow key={note.id} note={note} tz={homeTz} dark />
                    ))
                  ))}

                {drawerTab === 'people' && (
                  <PeoplePanel
                    dark
                    state={people.state}
                    store={peopleStore}
                    local={pairedHome?.demo}
                    canManage={pairedHome?.role !== 'hub'}
                    status={people.status}
                    faces={people.faces}
                  />
                )}

                {drawerTab === 'trace' && (
                  <BehindTheScenesTrace
                    dark
                    compact
                    entries={traceEntries}
                    counters={counters}
                    tz={homeTz}
                  />
                )}
              </div>
            </aside>
          )}
        </div>
      )}

      {/* Pause Confirmation Dialog */}
      <ConfirmDialog
        open={pauseDialogOpen}
        title="Pause monitoring?"
        description="Fall detection and timeline notes will pause until you resume. Caregivers will see that monitoring is paused."
        confirmLabel="Pause monitoring"
        cancelLabel="Keep watching"
        onConfirm={handleConfirmPause}
        onCancel={() => setPauseDialogOpen(false)}
      />

      {/* In-place Room Zone Editor Modal (keeps live monitoring running) */}
      {zonesModalOpen && pairedHome && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Room zone editor"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setZonesModalOpen(false);
          }}
          className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/75 p-4 sm:p-6"
        >
          <div className="mx-auto max-w-6xl rounded-3xl border border-[#E5E1D8] bg-[#F8F7F4] p-5 text-[#171C26] shadow-2xl sm:p-6">
            <ZoneEditor
              embedded
              homeId={pairedHome.homeId}
              initialZones={zones}
              snapshotUrl={hubZoneSnapshot}
              telemetry={defaultTelemetry}
              onSave={handleSaveHubZonesInPlace}
              onCancel={() => setZonesModalOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Alert Ack Sheet */}
      {ackAlert && (
        <AckSheet
          open
          alert={ackAlert}
          currentUid={uidRef.current}
          tz={homeTz}
          saving={ackSaving}
          onSave={handleAckSave}
          onClose={() => setAckAlert(null)}
        />
      )}
    </div>
  );
}

export default HubPage;
