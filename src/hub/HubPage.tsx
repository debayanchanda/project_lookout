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
import { TelemetryStore } from '@/ai/telemetry';
import { createAlertService } from '@/alerts/alertService';
import { COPY } from '@/alerts/copy';
import { LOCAL_DEMO_UID } from '@/data/auth';
import { CONFIG_DEFAULTS, loadConfig } from '@/data/config';
import { reserveCloudUsage } from '@/data/aiBudget';
import { ai, firebaseConfigured } from '@/data/firebase';
import {
  firestoreRepos,
  sortAlertsOpenFirst,
  timestampToMs,
  type LookoutRepos,
  type WithId,
} from '@/data/repos';
import { createEmptySessionData, ensureDemoHome } from '@/demo/seed';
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
import { grabFrame } from '@/vision/frameGrab';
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
type DrawerTab = 'alerts' | 'notes' | 'trace';

const DEFAULT_GO2RTC_URL = 'http://localhost:1984/api/webrtc?src=living_room';
const HUB_SOURCE_PREFS_KEY = 'lookout_hub_source_prefs';
const BACKOFF_STEPS_SEC = [2, 4, 8, 16, 32, 60];

interface HubSourcePrefs {
  choice: CameraSourceChoice;
  webrtcUrl: string;
  clipId: string;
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

export function HubPage() {
  const defaultTelemetry = useMemo(()=>new TelemetryStore(),[]);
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
    () => createEmptySessionData({ ownerUid: LOCAL_DEMO_UID, tz: 'Asia/Kolkata' }),
    [],
  );
  const [homeDoc, setHomeDoc] = useState<HomeDoc>(defaultSeed.home);
  const [zones, setZones] = useState<Zone[]>(defaultSeed.zones);
  const [rules, setRules] = useState<RuleDoc[]>(defaultSeed.rules);
  const [alerts, setAlerts] = useState<WithId<AlertDoc>[]>([]);
  const [notes, setNotes] = useState<WithId<NoteDoc>[]>([]);
  const [strictLocal, setStrictLocal] = useState(true);

  // Setup checklist state
  const initialPrefs = useMemo(() => loadSourcePrefs(), []);
  const [cameraChoice, setCameraChoice] = useState<CameraSourceChoice>(
    initialPrefs.choice,
  );
  const [webrtcUrl, setWebrtcUrl] = useState<string>(initialPrefs.webrtcUrl);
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
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [wakeLockUnsupported, setWakeLockUnsupported] = useState(false);
  const [posePreloading, setPosePreloading] = useState(false);

  // Running mode state
  const [leaderBlocked, setLeaderBlocked] = useState(false);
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
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [leaderRetry, setLeaderRetry] = useState(0);
  const [sessionReady, setSessionReady] = useState(0);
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
  const sourceHandleRef = useRef<VideoSourceHandle | null>(null);
  const poseRunnerRef = useRef<PoseRunnerHandle | null>(null);
  const pipelineRef = useRef<PipelineController | null>(null);
  const frameStreamRef = useRef<ReturnType<typeof createFrameStream> | null>(
    null,
  );
  const routerRef = useRef<HybridRouter | null>(null);
  const privacyCtrlRef = useRef(createPrivacyController(null));
  const reconnectTimerRef = useRef<number | null>(null);
  const offlineSinceRef = useRef<number | null>(null);

  const zonesRef = useRef(zones);
  const rulesRef = useRef(rules);
  const homeDocRef = useRef(homeDoc);
  const strictLocalRef = useRef(strictLocal);
  const aiAvailRef = useRef(aiAvailability);
  const cameraStatusRef = useRef(cameraStatus);
  const pausedRef = useRef(paused);
  const snapshotRef = useRef(snapshot);
  const notesRef = useRef(notes);

  const peopleStore=useMemo(()=>createPeopleStore(pairedHome?.homeId??'unpaired',!!pairedHome?.demo),[pairedHome?.homeId,pairedHome?.demo]);
  const people=useFaceRecognition(peopleStore,()=>videoRef.current,()=>snapshotRef.current?.tracks??[],mode==='running'&&!paused&&!privacyCtrlRef.current.active(),()=>zonesRef.current);

  zonesRef.current = zones;
  rulesRef.current = rules;
  homeDocRef.current = homeDoc;
  strictLocalRef.current = strictLocal;
  aiAvailRef.current = aiAvailability;
  cameraStatusRef.current = cameraStatus;
  pausedRef.current = paused;
  snapshotRef.current = snapshot;
  notesRef.current = notes;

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
      if (!pairedHome.demo && !firebaseConfigured) {setToast({message:"Firebase is not configured. Connect this home to load real data.",variant:"error"}); return;}
      if (pairedHome.demo) {
        const res = await ensureDemoHome(firestoreRepos, { tz: 'Asia/Kolkata' });
        if (!active) return;
        reposRef.current = res.repos;
        uidRef.current = res.uid;
        if (res.homeId !== pairedHome.homeId) {
          const updated = {...pairedHome,homeId:res.homeId};
          setPairedHome(updated);saveActiveHubHome(updated);return;
        }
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
        } else {
          setZones(pairedHome.demo ? localZones ?? [] : []);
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
      getPolicy:()=>({strictLocal:strictLocalRef.current,privacy:privacyCtrlRef.current.active(),cloudFramesAllowed:homeDocRef.current.settings.cloudFramesAllowed}),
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

  // Stop only camera & pose runner (preserves pipeline, episodes, notes, absence timers during reconnect)
  const stopCameraOnly = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    try {
      poseRunnerRef.current?.stop();
    } catch {
      // ignore
    }
    poseRunnerRef.current = null;
    try {
      sourceHandleRef.current?.stop();
    } catch {
      // ignore
    }
    sourceHandleRef.current = null;
  }, []);

  // Stop all running monitoring processes
  const stopRunningEngine = useCallback(() => {
    stopCameraOnly();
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
  }, [stopCameraOnly]);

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
    if (mode !== 'running' || !pairedHome) {
      setSessionReady(0);
      return;
    }
    if (paused) {
      setSessionReady(0);
      return;
    }
    if (otherHubStatus && !leaseTakenOver) {
      setSessionReady(0);
      return;
    }

    let cancelled = false;
    const homeId = pairedHome.homeId;

    const startSession = async () => {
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

      // 2. Heartbeat every 30s
      const hb = createHeartbeat({
        homeId,
        hubId: myHubId,
        repos: reposRef.current,
        getSnapshot: () => {
          const isPriv = privacyCtrlRef.current.active();
          const state: HubState = pausedRef.current
            ? 'limited'
            : isPriv
              ? 'privacy'
              : cameraStatusRef.current === 'offline'
                ? 'limited'
                : snapshotRef.current?.coverage.state ?? 'monitoring';
          return {
            state,
            camera: cameraStatusRef.current,
            ai: aiAvailRef.current,
            fps: snapshotRef.current?.fps ?? 0,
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

      // 4. Frame stream + AlertService + NoteWriter + Pipeline
      const stream = createFrameStream();
      frameStreamRef.current = stream;

      const alertService = createAlertService({
        repos: reposRef.current,
        homeId,
        getSettings: () => ({
          cloudFramesAllowed:
            homeDocRef.current.settings.cloudFramesAllowed &&
            !strictLocalRef.current,
          alertImagesEnabled: homeDocRef.current.settings.alertImagesEnabled,
          strictLocal: strictLocalRef.current,
        }),
        privacy: privacyCtrlRef.current,
        notifyBrowser: true,
        onAlertCreated: (alert) => {
          if (cancelled) return;
          setIncidentNotice({id:alert.id,title:alert.title,detail:alert.contextLine});
          setAlerts((current) => sortAlertsOpenFirst([
            { ...alert, serverAt: { seconds: Math.floor(alert.detectedAt / 1000), nanoseconds: 0 } },
            ...current.filter((a) => a.id !== alert.id),
          ]));
        },
        onSyncState: (id, state) => {
          if (cancelled) return;
          setAlertSync((current) => {
            const next = { ...current };
            if (state === 'saved') delete next[id];
            else next[id] = state;
            return next;
          });
        },
      });

      const noteWriter = new NoteWriter({
        repos: reposRef.current,
        homeId,
        heartbeatMs: config.notes.heartbeatMin * 60_000,
        firstAiNoteDelayMs: 15_000,
        simulated: pairedHome.demo,
        generateAiNote: async ({ posture, zone }) => {
          const video = videoRef.current;
          if (!video || !video.videoWidth || privacyCtrlRef.current.active()
              || aiAvailRef.current.image !== 'ready') return null;
          const frame = await grabFrame(video, {
            longSide: 512, quality: 0.7, privacy: privacyCtrlRef.current,
          });
          const result = await router.writeNote({
            frame: frame.base64,
            poseContext: `posture: ${posture}${zone ? `, zone: ${zone}` : ''}`,
            zone,
            policy: {
              privacy: privacyCtrlRef.current.active(), strictLocal: strictLocalRef.current,
              cloudFramesAllowed: false, cloudCapReached: false, frameCapReached: false,
            },
          });
          return result.value
            ? { note: result.value, route: result.route, latencyMs: result.latencyMs }
            : null;
        },
      });

      const pipeline = createPipeline({
        source: stream.iterable,
        router,
        alerts: alertService,
        noteWriter,
        repos: reposRef.current,
        config,
        homeId,
        hubId: myHubId,
        onNoteError: error => setToast({message:"Could not save timeline note: " + (error instanceof Error ? error.message : String(error)),variant:"error"}),
        onVisibilityWarning: (hidden) => {
          if (hidden && !cancelled) {
            setToast({
              variant: 'warning',
              message: 'This tab is hidden: monitoring may slow down',
            });
          }
        },
        getZones: () => zonesRef.current,
        getRules: () => rulesRef.current,
        getTimezone: () => homeDocRef.current.timezone || 'UTC',
        getAiAvailability: () => aiAvailRef.current,
        privacy: privacyCtrlRef.current,
        getPolicy: (): Policy => ({
          cloudFramesAllowed:
            homeDocRef.current.settings.cloudFramesAllowed &&
            !strictLocalRef.current,
          strictLocal: strictLocalRef.current,
          privacy: privacyCtrlRef.current.active(),
          // Atomic per-home/day reservations happen at the cloud call boundary.
          cloudCapReached: false,
          frameCapReached: false,
        }),
        grabFrame: async () => {
          if (
            !videoRef.current ||
            videoRef.current.videoWidth === 0 ||
            privacyCtrlRef.current.active()
          ) {
            return null;
          }
          try {
            return await grabFrame(videoRef.current, {
              longSide: 512,
              quality: 0.7,
              privacy: privacyCtrlRef.current,
            });
          } catch {
            return null;
          }
        },
        onSnapshot: (snap) => {
          if (!cancelled) setSnapshot(snap);
        },
      });

      pipelineRef.current = pipeline;
      void pipeline.start();
      setSessionReady((n) => n + 1);
    };

    void startSession();

    return () => {
      cancelled = true;
      stopRunningEngine();
    };
  }, [
    mode,
    pairedHome,
    paused,
    otherHubStatus,
    leaseTakenOver,
    config,
    getOrCreateRouter,
    myHubId,
    leaderRetry,
    stopRunningEngine,
  ]);

  // Effect 2: Camera source + PoseRunner lifecycle (reconnects independently without resetting pipeline state)
  useEffect(() => {
    if (sessionReady === 0 || mode !== 'running' || !pairedHome) return;
    if (paused) return;
    if (otherHubStatus && !leaseTakenOver) return;

    const stream = frameStreamRef.current;
    const videoEl = videoRef.current;
    if (!stream || !videoEl) return;

    let cancelled = false;
    let reconnectScheduled = false;

    const scheduleReconnect = (attemptIndex: number) => {
      if (cancelled || pausedRef.current || reconnectScheduled) return;
      reconnectScheduled = true;
      const backoffSec =
        BACKOFF_STEPS_SEC[Math.min(attemptIndex, BACKOFF_STEPS_SEC.length - 1)]!;
      if (offlineSinceRef.current === null) {
        offlineSinceRef.current = performance.now();
      }
      const offlineMs = performance.now() - offlineSinceRef.current;
      if (offlineMs >= 60_000) {
        setCameraStatus('offline');
        void heartbeatRef.current?.beatNow('limited');
      }
      setToast({
        variant: 'warning',
        message: `Camera offline, reconnecting (${backoffSec} s)`,
      });
      reconnectTimerRef.current = window.setTimeout(() => {
        if (!cancelled && !pausedRef.current) {
          setReconnectAttempt((n) => n + 1);
        }
      }, backoffSec * 1000);
    };

    const startCamera = async () => {
      stopCameraOnly();

      try {
        let handle: VideoSourceHandle;
        if (cameraChoice === 'webrtc') {
          handle = await openSource(videoEl, 'webrtc', webrtcUrl);
        } else if (cameraChoice === 'webcam') {
          handle = await openSource(videoEl, 'webcam');
        } else {
          handle = await openSource(videoEl, 'clip', clipId);
          videoEl.loop = true;
        }

        if (cancelled) {
          handle.stop();
          return;
        }
        sourceHandleRef.current = handle;
        offlineSinceRef.current = null;
        setCameraStatus('ok');

        // Monitor WebRTC ICE & peer connection state for S6 reconnect backoff
        if (handle.pc) {
          const handlePcState = () => {
            const ice = handle.pc?.iceConnectionState;
            const conn = handle.pc?.connectionState;
            if (
              ice === 'disconnected' ||
              ice === 'failed' ||
              conn === 'disconnected' ||
              conn === 'failed' ||
              conn === 'closed'
            ) {
              scheduleReconnect(reconnectAttempt);
            } else if (
              ice === 'connected' ||
              ice === 'completed' ||
              conn === 'connected'
            ) {
              offlineSinceRef.current = null;
              setCameraStatus('ok');
            }
          };
          handle.pc.oniceconnectionstatechange = handlePcState;
          handle.pc.onconnectionstatechange = handlePcState;
        }

        const runner = await createPoseRunner(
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
          if (cameraChoice === 'webrtc') {
            scheduleReconnect(reconnectAttempt);
          } else {
            setCameraStatus('offline');
            setToast({
              variant: 'error',
              message:
                err instanceof Error
                  ? err.message
                  : 'Camera source could not be started.',
            });
          }
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopCameraOnly();
    };
  }, [
    sessionReady,
    mode,
    pairedHome,
    paused,
    otherHubStatus,
    leaseTakenOver,
    cameraChoice,
    webrtcUrl,
    clipId,
    reconnectAttempt,
    config,
    stopCameraOnly,
  ]);

  // Recover frozen WebRTC streams where ICE stays "connected" but frames stall > 15 s
  const isStalledWebRtc =
    mode === 'running' &&
    !paused &&
    sessionReady > 0 &&
    cameraChoice === 'webrtc' &&
    snapshot?.coverage.state === 'offline';
  useEffect(() => {
    if (!isStalledWebRtc) return;
    const timer = window.setTimeout(() => {
      if (!pausedRef.current && reconnectTimerRef.current === null) {
        setToast({
          variant: 'warning',
          message: 'Camera stream stalled, reconnecting…',
        });
        setReconnectAttempt((n) => n + 1);
      }
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [isStalledWebRtc]);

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
    try {
      const updated = await prepareOnDeviceModel(ai, (progress) => {
        const pct = progress <= 1 ? Math.round(progress * 100) : Math.round(progress);
        setAiPrepProgress(Math.max(0, Math.min(100, pct)));
      });
      setAiAvailability(updated);
      setAiPrepProgress(100);
    } finally {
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
    saveSourcePrefs({ choice: cameraChoice, webrtcUrl, clipId });
    setPosePreloading(true);
    try {
      await preloadPoseModel();
    } catch {
      // Allow starting even if preload warns; pose runner reports error honestly
    } finally {
      setPosePreloading(false);
    }
    setPaused(false);
    setReconnectAttempt(0);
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
    setReconnectAttempt((n) => n + 1);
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
    let capturedUrl: string | null = null;
    if (
      videoRef.current &&
      videoRef.current.videoWidth > 0 &&
      !privacyCtrlRef.current.active()
    ) {
      try {
        const grabbed = await grabFrame(videoRef.current, {
          longSide: 768,
          quality: 0.75,
        });
        capturedUrl = `data:image/jpeg;base64,${grabbed.base64}`;
        sessionStorage.setItem(
          `${HUB_SNAPSHOT_SESSION_KEY}_${pairedHome?.homeId}`,
          capturedUrl,
        );
      } catch {
        // ignore snapshot failure
      }
    }
    if (mode === 'running' && pairedHome) {
      setHubZoneSnapshot(capturedUrl);
      setZonesModalOpen(true);
      return;
    }
    navigate('/hub/zones', {
      state: {
        homeId: pairedHome?.homeId,
        zones,
        snapshotUrl: capturedUrl ?? undefined,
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
          label: feat?.posture,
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
      (cameraChoice === 'webrtc' && webrtcUrl.trim().length > 0);

    return (
      <div className="min-h-screen bg-[#F8F7F4] text-[#171C26]">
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
              <span className="rounded-full border border-[#99D5C9] bg-[#E6F4F1] px-3 py-1 text-xs font-semibold text-[#0D5F59]">
                {pairedHome.homeName}
              </span>
              <button
                type="button"
                onClick={() => {
                  clearActiveHubHome();
                  setPairedHome(null);
                  setMode('pair');
                }}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-[#E5E1D8] bg-white px-3 text-xs font-semibold text-[#525D70] hover:bg-[#F8F7F4]"
              >
                Switch home
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#171C26] sm:text-3xl">
              Home Hub setup checklist
            </h1>
            <p className="mt-1.5 text-sm text-[#525D70]">
              Connect your camera, prepare on-device AI if available, and review room zones
              before starting continuous monitoring.
            </p>
          </div>

          <div className="divide-y divide-[#E5E1D8] rounded-3xl border border-[#E5E1D8] bg-white shadow-xs">
            {/* 1. Camera source */}
            <div className="space-y-3 p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <Camera className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-[#171C26]">1. Camera source</h2>
                </div>
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                  Required
                </span>
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                {(
                  [
                    { id: 'webrtc', label: 'Tapo / CCTV (go2rtc URL)' },
                    { id: 'webcam', label: 'Webcam' },
                    { id: 'clip', label: 'Demo clip' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setCameraChoice(opt.id)}
                    className={`min-h-[44px] rounded-xl border px-3.5 text-sm font-semibold transition-colors ${
                      cameraChoice === opt.id
                        ? 'border-[#0F766E] bg-[#E6F4F1] text-[#0D5F59]'
                        : 'border-[#E5E1D8] bg-[#F8F7F4] text-[#525D70] hover:text-[#171C26]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {cameraChoice === 'webrtc' && (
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
                      onChange={(e) => setWebrtcUrl(e.target.value)}
                      placeholder={DEFAULT_GO2RTC_URL}
                      className="min-h-[44px] flex-1 rounded-xl border border-[#E5E1D8] bg-white px-3.5 font-mono text-xs text-[#171C26]"
                    />
                    <button
                      type="button"
                      disabled={webrtcTesting || !webrtcUrl.trim()}
                      onClick={() => void handleTestWebRtc()}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white hover:bg-[#0D5F59] disabled:opacity-50"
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

              {aiPrepProgress !== null && (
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
                  Mark beds, sofas, TV ignore areas, and exit doorways for fewer false alarms.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleOpenZones()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] hover:bg-[#F8F7F4]"
              >
                <MapPin className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <span>Draw zones</span>
              </button>
            </div>
          </div>

          {/* Start Monitoring CTA */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <Link
              to={`/home/${pairedHome.homeId}`}
              className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-[#0F766E] hover:underline"
            >
              <span>Open Caregiver Portal</span>
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </Link>

            <button
              type="button"
              disabled={!cameraSourceReady || posePreloading}
              onClick={() => void handleStartMonitoring()}
              className="inline-flex min-h-[52px] items-center gap-2 rounded-2xl bg-[#0F766E] px-7 text-base font-semibold text-white shadow-sm transition-colors hover:bg-[#0D5F59] disabled:opacity-50"
            >
              {posePreloading ? (
                <>
                  <Loader2 className="h-5 w-5 motion-safe:animate-spin" aria-hidden="true" />
                  <span>Loading vision model…</span>
                </>
              ) : (
                <>
                  <Play className="h-5 w-5 fill-current" aria-hidden="true" />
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
  return (
    <div
      ref={stageRootRef}
      className="flex min-h-screen flex-col bg-[#0B111B] text-slate-100"
    >
      {/* Running View Top Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#121A28] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-2 font-bold tracking-tight text-white">
            <LookoutMark tiled size={28} className="rounded-md ring-1 ring-white/20" />
            <span>{pairedHome.homeName}</span>
          </span>

          <StatusPill
            state={effectiveHubState}
            privacyUntilLabel={privacyUntilLabel}
            fps={snapshot?.fps ?? 0}
            dark
            size="sm"
          />

          <span className="hidden rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-slate-300 sm:inline-flex">
            {formatHomeTime(Date.now(), homeTz)} home time
          </span>
        </div>

        {/* Action buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={privacyActive}
            onClick={() =>
              setViewMode((m) => (m === 'camera' ? 'stick' : 'camera'))
            }
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0B111B] px-3 text-xs font-semibold text-slate-100 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {effectiveViewMode === 'stick' ? (
              <>
                <Camera className="h-4 w-4 text-teal-300" aria-hidden="true" />
                <span>Camera</span>
              </>
            ) : (
              <>
                <EyeOff className="h-4 w-4 text-teal-300" aria-hidden="true" />
                <span>Stick figure</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0B111B] px-3 text-xs font-semibold text-slate-100 hover:bg-slate-800"
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Exit full screen</span>
              </>
            ) : (
              <>
                <Maximize2 className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">Full screen</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleOpenZones()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0B111B] px-3 text-xs font-semibold text-slate-100 hover:bg-slate-800"
          >
            <MapPin className="h-4 w-4 text-teal-300" aria-hidden="true" />
            <span>Zones</span>
          </button>

          {paused ? (
            <button
              type="button"
              onClick={handleResumeMonitoring}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-teal-600 px-3.5 text-xs font-semibold text-white hover:bg-teal-500"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              <span>Resume monitoring</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setPauseDialogOpen(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-950/60 px-3 text-xs font-semibold text-amber-200 hover:bg-amber-900/70"
            >
              <Pause className="h-4 w-4" aria-hidden="true" />
              <span>Pause monitoring</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              stopRunningEngine();
              setMode('setup');
            }}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0B111B] px-3 text-xs font-semibold text-slate-100 hover:bg-slate-800"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
            <span>Settings</span>
          </button>

          <button
            type="button"
            aria-label={drawerOpen ? 'Hide side drawer' : 'Show side drawer'}
            onClick={() => setDrawerOpen((v) => !v)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-700 bg-[#0B111B] text-slate-200 hover:bg-slate-800"
          >
            {drawerOpen ? (
              <PanelRightClose className="h-4 w-4" aria-hidden="true" />
            ) : (
              <PanelRightOpen className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      {/* Banners: Privacy Mode / Clock Skew / Toast */}
      {Object.keys(alertSync).length > 0 && (
        <div role="alert" className="bg-amber-950 px-4 py-3 text-sm text-amber-100">
          {Object.values(alertSync).includes('failed')
            ? 'An alert could not sync. Local monitoring continues; check your connection and sign-in.'
            : 'Alerts are waiting to sync. Local monitoring continues; remote delivery is not confirmed.'}
        </div>
      )}
      {privacyActive && privacyUntilLabel && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-b border-slate-700 bg-slate-800/95 px-4 py-2.5 text-sm font-medium text-slate-100"
        >
          <span className="inline-flex items-center gap-2">
            <EyeOff className="h-4 w-4 text-teal-300" aria-hidden="true" />
            <span>{COPY.privacyOn(privacyUntilLabel)}</span>
          </span>
        </div>
      )}

      {clockSkewWarn && (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-amber-500/40 bg-amber-950/80 px-4 py-2 text-xs text-amber-100"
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
        <div className="px-4 pt-3">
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
          <div className="max-w-md rounded-3xl border border-amber-500/40 bg-[#121A28] p-6 text-center">
            <AlertCircle className="mx-auto h-10 w-10 text-amber-400" aria-hidden="true" />
            <h1 className="mt-4 text-xl font-bold text-white">
              This Hub is already running in another tab
            </h1>
            <p className="mt-2 text-sm text-slate-300">
              Only one browser tab runs camera tracking at a time to prevent duplicate alerts.
              Switch to the active Hub tab or close it first.
            </p>
            <button
              type="button"
              onClick={() => setLeaderRetry((n) => n + 1)}
              className="mt-5 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-teal-600 px-5 text-sm font-semibold text-white hover:bg-teal-500"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Check again</span>
            </button>
          </div>
        </main>
      ) : otherHubStatus && !leaseTakenOver ? (
        <main className="flex flex-1 items-center justify-center p-6">
          <div className="max-w-md rounded-3xl border border-amber-500/40 bg-[#121A28] p-6 text-center">
            <Monitor className="mx-auto h-10 w-10 text-amber-400" aria-hidden="true" />
            <h1 className="mt-4 text-xl font-bold text-white">
              Another Home Hub is currently active
            </h1>
            <p className="mt-2 text-sm text-slate-300">
              Hub <code className="font-mono text-amber-200">{otherHubStatus.hubId}</code>{' '}
              checked in recently ({Math.round(otherHubStatus.fps)} fps). Take over only if
              you want this computer to replace it.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => setMode('setup')}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-700 bg-[#0B111B] px-4 text-sm font-semibold text-slate-200"
              >
                Back to setup
              </button>
              <button
                type="button"
                onClick={() => setLeaseTakenOver(true)}
                className="inline-flex min-h-[44px] items-center rounded-xl bg-amber-600 px-5 text-sm font-semibold text-white hover:bg-amber-500"
              >
                Take over
              </button>
            </div>
          </div>
        </main>
      ) : (
        /* Main Stage + Collapsible Side Drawer */
        <div className="flex flex-1 flex-col overflow-hidden lg:flex-row">
          {/* Primary Full-Screen Dark Stage */}
          <main className="flex flex-1 flex-col justify-between gap-3 p-3 sm:p-4">
            <div className="relative flex flex-1 min-h-[300px] items-center justify-center overflow-hidden rounded-3xl border border-slate-800 bg-[#0B111B]">
              <div
                className="relative w-full"
                style={{
                  aspectRatio: String(videoAspect),
                  maxHeight: 'min(68vh, 100vh - 180px)',
                  maxWidth: `calc(min(68vh, 100vh - 180px) * ${videoAspect})`,
                }}
              >
                <video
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
                />

                <div className="pointer-events-none absolute inset-0">
                  <StickFigureCanvas
                    tracks={stickTracks}
                    privacyOnly={effectiveViewMode === 'stick'}
                    showTrackIds
                  />
                </div>

                <ZoneOverlay zones={zones} showLabels />
                <FaceOverlay faces={people.faces} />
              </div>

              {paused && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B111B]/85 p-6 text-center">
                  <Pause className="h-10 w-10 text-amber-400" aria-hidden="true" />
                  <p className="mt-3 text-lg font-bold text-white">Monitoring paused</p>
                  <p className="mt-1 text-sm text-slate-300">
                    Press Resume monitoring above to continue local pose tracking.
                  </p>
                </div>
              )}
            </div>

            <PeoplePanel state={people.state} store={peopleStore} local={pairedHome?.demo} canManage={pairedHome?.role!=="hub"} status={people.status} faces={people.faces}/>
            {/* Bottom Telemetry Bar */}
            <TelemetryBar
              dark
              counters={counters}
              entries={traceEntries}
              strictLocal={strictLocal}
              onToggleStrictLocal={(next) => void handleToggleStrictLocal(next)}
              aiAvailability={aiAvailability}
            />
          </main>

          {/* Collapsible Side Drawer */}
          {drawerOpen && (
            <aside
              aria-label="Home Hub activity drawer"
              className="flex w-full flex-col border-t border-slate-800 bg-[#121A28] lg:w-96 lg:border-t-0 lg:border-l"
            >
              <div
                role="tablist"
                aria-label="Hub drawer tabs"
                className="grid grid-cols-3 gap-1 border-b border-slate-800 p-2"
              >
                {(
                  [
                    { id: 'alerts', label: `Alerts (${alerts.filter((a) => a.status === 'open').length})` },
                    { id: 'notes', label: `Notes (${notes.length})` },
                    { id: 'trace', label: 'Trace' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={drawerTab === t.id}
                    onClick={() => setDrawerTab(t.id)}
                    className={`min-h-[44px] rounded-xl text-xs font-semibold transition-colors ${
                      drawerTab === t.id
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                {drawerTab === 'alerts' &&
                  (alerts.length === 0 ? (
                    <div className="rounded-2xl border border-slate-800 bg-[#0B111B] p-5 text-center text-xs text-slate-400">
                      No alerts recorded yet. Safety monitoring is active.
                    </div>
                  ) : (
                    alerts.slice(0, 10).map((alert) => (
                      <AlertCard
                        key={alert.id}
                        alert={alert}
                        tz={homeTz}
                        compact
                        onAcknowledge={() => setAckAlert(alert)}
                      />
                    ))
                  ))}

                {drawerTab === 'notes' &&
                  (notes.length === 0 ? (
                    <div className="rounded-2xl border border-slate-800 bg-[#0B111B] p-5 text-center text-xs text-slate-400">
                      Activity notes will appear here as movement is observed.
                    </div>
                  ) : (
                    notes.slice(0, 15).map((note) => (
                      <NoteRow key={note.id} note={note} tz={homeTz} />
                    ))
                  ))}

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
