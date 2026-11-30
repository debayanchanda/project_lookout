import { SetupDialog } from '@/ui/SetupDialog';
import { createPeopleStore } from '@/people/store';
import { useFaceRecognition } from '@/people/usePeople';
import { PeoplePanel, FaceOverlay } from '@/people/PeoplePanel';
import { AutoZones } from '@/ui/AutoZones';
import { GuidedTour, type TourAction } from '@/demo/GuidedTour';
import { sessionAnswer } from '@/demo/sessionAnswers';
import { IncidentNotice } from '@/ui/IncidentNotice';
import { IncidentPreview, clipTime, type IncidentMedia } from '@/ui/IncidentPreview';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  Camera,
  CheckCircle2,
  Clock,
  EyeOff,
  Film,
  Loader2,
  MapPin,
  MessageSquare,
  Play,
  RotateCcw,
  Sparkles,
  Terminal,
  Upload,
  Video,
  Wand2,
  X,
} from 'lucide-react';
import type { AlertDoc, AnswerDoc, InferenceRoute, NoteDoc, Zone } from '@contract/types';
import type {
  AiLogEntry,
  AppConfig,
  Availability,
  Clock as AppClock,
  CompiledRule,
  DetectorEvent,
  Policy,
  PoseFrame,
  RuleDoc,
  RuleState,
} from '@/types/app';
import { getAvailability } from '@/ai/availability';
import { createModelPorts } from '@/ai/hybridClient';
import { sharedOnDeviceQueue } from '@/ai/queue';
import { createHybridRouter, type HybridRouter } from '@/ai/router';
import { TelemetryStore } from '@/ai/telemetry';
import { createAlertService } from '@/alerts/alertService';
import { COPY } from '@/alerts/copy';
import { LOCAL_DEMO_UID } from '@/data/auth';
import { CONFIG_DEFAULTS, loadConfig } from '@/data/config';
import { ai } from '@/data/firebase';
import {
  createMemoryRepos,
  sortAlertsOpenFirst,
  type WithId,
} from '@/data/repos';
import { createEmptySessionData } from '@/demo/seed';
import { createPrivacyController } from '@/hub/commandHandler';
import {
  createPipeline,
  type PipelineController,
  type PipelineSnapshot,
} from '@/hub/pipeline';
import { AreaPanel } from '@/ui/AreaPanel';
import { ZoneShapeEditor, validOutline } from '@/ui/ZoneShapeEditor';
import { ActivityFeed } from '@/ui/ActivityFeed';
import { LookoutMark } from '@/ui/LookoutBrand';
import { compileRule } from '@/rules/compile';
import { testRuleAgainstEvents } from '@/rules/engine';
import { askQuestion, summarizeDay } from '@/timeline/ask';
import { NoteWriter } from '@/timeline/notes';
import { FOCUS_PROMPT_NOTE } from '@/vision/crop';
import { formatHomeTime, homeWallClockToEpochMs } from '@/timeline/timeParse';
import { cropEncodedFrame, grabFrame } from '@/vision/frameGrab';
import { trackLabel } from '@/activity/types';
import { EVENT_TYPE_LABELS, clauseQualifiers, exampleRules, insertAreaName } from '@/rules/describe';
import { AreaChips } from '@/ui/AreaChips';
import { createObjectRunner, type ObjectRunnerHandle } from '@/vision/objects';
import {
  createPoseRunner,
  preloadPoseModel,
  type PoseRunnerHandle,
} from '@/vision/pose';
import {
  DEMO_CLIPS,
  DEMO_BED_POINTS,
  demoZonesForClip,
  openSource,
  type VideoSourceHandle,
} from '@/vision/source';
import {
  AckSheet,
  AlertCard,
  AnswerBubble,
  AskBar,
  BehindTheScenesTrace,
  DEFAULT_ASK_CHIPS,
  Disclaimer,
  EmptyState,
  RouteBadge,
  StatusPill,
  StickFigureCanvas,
  TelemetryBar,
  Toast,
  ZoneOverlay,
  type AckSheetSavePayload,
  type StickFigureTrack,
} from '@/ui';

type SourceTab = 'clip' | 'webcam' | 'upload';
type RightTab = 'trace' | 'alerts' | 'ask' | 'rule';

interface AskTurn {
  id: string;
  question: string;
  answer?: Pick<
    AnswerDoc,
    'answer' | 'noteTimes' | 'confidence' | 'source' | 'latencyMs'
  >;
  pending?: boolean;
  error?: string;
}

const RULE_EXAMPLES = [
  'Alert when someone enters the doorway between 22:00 and 06:00',
  'Alert when someone enters the doorway between 23:00 and 05:00',
  'Alert if someone is near the doorway for any reason all day',
];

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

function simClockEpochMs(simulatedDay: string, hhmm: string, tz: string): number {
  const [y, m, d] = simulatedDay.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return homeWallClockToEpochMs(
    y || 2026,
    m || 11,
    d || 29,
    Number.isFinite(hh) ? hh! : 12,
    Number.isFinite(mm) ? mm! : 0,
    0,
    tz,
  );
}

export function TryPage({ guided = false }: { guided?: boolean } = {}) {
  const guidedMode = guided;
  const navigate = useNavigate();
  const guidedRef = useRef(guidedMode); guidedRef.current = guidedMode;
  const [tourKey, setTourKey] = useState(0);
  const [tourReady, setTourReady] = useState(false);
  const [tourPlaying, setTourPlaying] = useState(false);
  const [config, setConfig] = useState<AppConfig>(CONFIG_DEFAULTS);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [modelReady, setModelReady] = useState(false);
  const [modelProgress, setModelProgress] = useState(0);
  const [preloadNonce, setPreloadNonce] = useState(0);

  // Sandbox isolated in-memory repo + telemetry store

  const seed = useMemo(
    () => createEmptySessionData({ ownerUid: LOCAL_DEMO_UID, tz: 'Asia/Kolkata' }),
    [],
  );


  // Source & playback state
  const [sourceTab, setSourceTab] = useState<SourceTab>('clip');
  const [selectedClipId, setSelectedClipId] = useState<string>(DEMO_CLIPS[0]!.id);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [clipSeconds, setClipSeconds] = useState(0);
  const [clipDuration, setClipDuration] = useState(0);
  const [incidentNotice, setIncidentNotice] = useState<{id:string;title:string;detail:string}|null>(null);
  const [previewId, setPreviewId] = useState<string|null>(null);
  const [incidentMedia, setIncidentMedia] = useState<Record<string, IncidentMedia>>({});
  const [playbackState, setPlaybackState] = useState<'loading'|'playing'|'paused'|'ended'>('loading');
  const [strictLocal, setStrictLocal] = useState(false);
  // Bundled clips are ready to explore. Consent for personal inputs is separate
  // so the demo's enabled faces never authorize a camera or uploaded video.
  const [personalFaceChoices, setPersonalFaceChoices] = useState<Partial<Record<'webcam' | 'upload', boolean>>>({});
  const faceChoice = sourceTab === 'clip' ? true : personalFaceChoices[sourceTab] ?? null;
  const setFaceChoice = (enabled: boolean) => {
    if (sourceTab !== 'clip') setPersonalFaceChoices(previous => ({ ...previous, [sourceTab]: enabled }));
  };
  const [cameraId, setCameraId] = useState('');
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraError, setCameraError] = useState('');
  const refreshCameras = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) throw new Error('Camera selection is unavailable in this browser.');
      setCameras((await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'));
      setCameraError('');
    } catch (e) { setCameraError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => {
    const devices = navigator.mediaDevices;
    void refreshCameras();
    devices?.addEventListener?.('devicechange', refreshCameras);
    return () => devices?.removeEventListener?.('devicechange', refreshCameras);
  }, [refreshCameras]);
  const [simTimeHHMM, setSimTimeHHMM] = useState<string>('12:00');
  const [runNonce, setRunNonce] = useState(0);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Zones & Rules (live editable!)
  const sceneKey = sourceTab === 'clip' ? 'clip:' + selectedClipId : sourceTab === 'webcam' ? 'webcam:' + cameraId : 'upload:' + (uploadedFile ? [uploadedFile.name, uploadedFile.size, uploadedFile.lastModified].join(':') : 'none');
  // Each source/replay starts a clean sandbox history; sample notes never describe an upload.
  const telemetryStore = useMemo(() => new TelemetryStore(), [sceneKey, runNonce]);
  const repos = useMemo(() => {
    const mem = createMemoryRepos();
    mem.seedRaw({ homes: { 'sandbox-home': seed.home } });
    return mem;
  }, [seed, sceneKey, runNonce]);
  const sceneStartedAtRef = useRef(Date.now());

  const [sceneZones, setSceneZones] = useState<Record<string, Zone[]>>({});
  const zones = sceneZones[sceneKey] ?? [];
  const setZones = (next: Zone[]) => setSceneZones(prev => ({ ...prev, [sceneKey]: next }));
  const [drawingArea, setDrawingArea] = useState(false);
  const [outlineEdit, setOutlineEdit] = useState<{zone: Zone; image: string} | null>(null);
  const editOutline = async (zone: Zone) => {
    const video = videoRef.current;
    if (!video?.videoWidth) { setToastMsg('Load a camera or clip before adjusting an area.'); return; }
    video.pause();
    setDrawingArea(false);
    try {
      const frame = await grabFrame(video, {longSide: 1280, quality: .9});
      setOutlineEdit({zone, image: 'data:image/jpeg;base64,' + frame.base64});
    } catch { setToastMsg('Could not capture the frame. Try again when the video is ready.'); }
  };
  const [areaPoints, setAreaPoints] = useState<[number, number][]>([]);
  const [areaName, setAreaName] = useState('');
  const [areaType, setAreaType] = useState<Zone['type']>('normal');
  const [videoAspect, setVideoAspect] = useState(16 / 9);
  const clipOriginEpochMsRef = useRef(simClockEpochMs(seed.simulatedDay, '12:00', seed.tz));
  useEffect(() => {
    setOutlineEdit(null); setDrawingArea(false); setAreaPoints([]); setPreviewId(null);
    setIncidentNotice(null); setIncidentMedia({}); setClipSeconds(0); setClipDuration(0);
    setSnapshot(null); setRecentEvents([]); setRules([]); setAskTurns([]); setTraceEntries([]);
    sceneStartedAtRef.current = Date.now();
    clipOriginEpochMsRef.current = simClockEpochMs(seed.simulatedDay, simTimeRef.current, seed.tz);
    // Your own webcam or upload starts in Strict local: no frames (incl. AI notes) leave this
    // device unless you switch to Hybrid AI. Provided demo clips may use the cloud.
    if (sourceTab !== 'clip') setStrictLocal(true);
  }, [sceneKey, runNonce, seed.simulatedDay, seed.tz]);
  const saveArea = () => {
    if (areaPoints.length < 3 || !areaName.trim()) return;
    if (!validOutline(areaPoints)) {
      setToastMsg('Area corners must form a non-crossing shape. Undo a point or start again.');
      return;
    }
    setZones([...zones, { id: crypto.randomUUID(), name: areaName.trim(), type: areaType, points: areaPoints }]);
    setDrawingArea(false); setAreaPoints([]); setAreaName(''); setToastMsg('Area saved for this scene.');
  };
  const [rules, setRules] = useState<RuleDoc[]>([]);

  // Live pipeline state
  const [snapshot, setSnapshot] = useState<PipelineSnapshot | null>(null);
  const [recentEvents, setRecentEvents] = useState<(DetectorEvent & { clipSecond?: number })[]>([]);
  const [alerts, setAlerts] = useState<WithId<AlertDoc>[]>([]);
  const [notes, setNotes] = useState<NoteDoc[]>([]);
  const [ackAlert, setAckAlert] = useState<WithId<AlertDoc> | null>(null);
  const [ackSaving, setAckSaving] = useState(false);

  // Telemetry state
  const [traceEntries, setTraceEntries] = useState<AiLogEntry[]>([]);
  const [counters, setCounters] = useState(() => telemetryStore.counters());

  // Right column tab
  const [rightTab, setRightTab] = useState<RightTab>('trace');

  // Ask tab state
  const [askTurns, setAskTurns] = useState<AskTurn[]>([]);
  const [askPending, setAskPending] = useState(false);

  // Quick Rule tab state
  const [ruleText, setRuleText] = useState(RULE_EXAMPLES[0]!);
  const [compilingRule, setCompilingRule] = useState(false);
  const [compiledDraft, setCompiledDraft] = useState<{
    compiled: CompiledRule;
    state: RuleState;
    route: InferenceRoute;
  } | null>(null);
  const [clarificationText, setClarificationText] = useState('');
  const [ruleTestResult, setRuleTestResult] = useState<{
    count: number;
    times: string[];
    label: string;
  } | null>(null);

  // Refs
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sourceHandleRef = useRef<VideoSourceHandle | null>(null);
  const poseRunnerRef = useRef<PoseRunnerHandle | null>(null);
  const objectRunnerRef = useRef<ObjectRunnerHandle | null>(null);
  const pipelineRef = useRef<PipelineController | null>(null);
  const frameStreamRef = useRef<ReturnType<typeof createFrameStream> | null>(null);
  const routerRef = useRef<HybridRouter | null>(null);

  const zonesRef = useRef(zones);
  const rulesRef = useRef(rules);
  const strictLocalRef = useRef(strictLocal);
  const simTimeRef = useRef(simTimeHHMM);
  const availabilityRef = useRef(availability);

  zonesRef.current = zones;
  rulesRef.current = rules;
  strictLocalRef.current = strictLocal;
  simTimeRef.current = simTimeHHMM;
  availabilityRef.current = availability;

  const homeTz = seed.tz;

  // Dynamic simulated clock reflecting simTimeHHMM in real time
  const simClock: AppClock = useMemo(
    () => ({
      now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
      epochMs: () => simClockEpochMs(seed.simulatedDay, simTimeRef.current, homeTz) + (videoRef.current?.currentTime ?? 0) * 1000,
    }),
    [seed.simulatedDay, homeTz],
  );

  // Subscribe to telemetry, alerts, and notes
  useEffect(() => {
    setTraceEntries(telemetryStore.getEntries());
    setCounters(telemetryStore.counters());
    return telemetryStore.subscribe(() => {
      setTraceEntries(telemetryStore.getEntries().filter(entry => entry.at >= sceneStartedAtRef.current));
      setCounters(telemetryStore.counters());
    });
  }, [telemetryStore]);

  useEffect(() => {
    const unsubAlerts = repos.alerts.watch('sandbox-home', (list) => {
      setAlerts(sortAlertsOpenFirst(list));
    });
    const startOfDay = homeWallClockToEpochMs(2020, 1, 1, 0, 0, 0, homeTz);
    const endOfDay = homeWallClockToEpochMs(2035, 1, 1, 0, 0, 0, homeTz);
    const unsubNotes = repos.notes.watchRange('sandbox-home', startOfDay, endOfDay, (list) => {
      setNotes(list);
    });
    return () => {
      unsubAlerts();
      unsubNotes();
    };
  }, [repos, homeTz]);

  // Load config, availability, and preload pose model
  useEffect(() => {
    let active = true;
    void loadConfig().then((cfg) => {
      if (active) setConfig(cfg);
    });
    void getAvailability().then((avail) => {
      if (active) setAvailability(avail);
    });
    void preloadPoseModel((pct) => {
      if (active) setModelProgress(pct);
    })
      .then(() => {
        if (active) {
          setModelProgress(100);
          setModelReady(true);
        }
      })
      .catch(() => {
        if (active) setSourceError('The pose model could not load. Check your connection and retry.');
      });
    return () => {
      active = false;
    };
  }, [preloadNonce]);

  const getOrCreateRouter = useCallback((): HybridRouter => {
    if (routerRef.current) return routerRef.current;
    const ports = createModelPorts(ai, config);
    const created = createHybridRouter({
      ports,
      queue: sharedOnDeviceQueue,
      getAvailability,
      config,
      telemetry: telemetryStore,
      getPolicy:()=>({strictLocal:strictLocalRef.current}),
    });
    routerRef.current = created;
    return created;
  }, [config, telemetryStore]);

  // Development only: `await lookoutEval.rules()` in the console scores the live rule
  // compiler (Nano, or cloud when Strict local is off) against the eval corpus.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { lookoutEval?: { rules: () => Promise<unknown> } };
    w.lookoutEval = {
      rules: async () => {
        const { runRuleCompileEval } = await import('@/eval/ruleEval');
        const router = getOrCreateRouter();
        const report = await runRuleCompileEval((task, input) => router.askText(task, {
          ...input,
          policy: {
            cloudFramesAllowed: false, strictLocal: strictLocalRef.current, privacy: false,
            cloudCapReached: false, frameCapReached: false,
          },
        }));
        console.info(report.markdown);
        return report;
      },
    };
    return () => { delete w.lookoutEval; };
  }, [getOrCreateRouter]);

  useEffect(() => {
    routerRef.current = null;
  }, [config, telemetryStore]);

  const stopResources = useCallback(() => {
    try {
      poseRunnerRef.current?.stop();
    } catch {
      // ignore
    }
    poseRunnerRef.current = null;
    objectRunnerRef.current?.stop();
    objectRunnerRef.current = null;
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

  useEffect(() => {
    return () => stopResources();
  }, [stopResources]);

  // Start selected video source + MediaPipe + Pipeline
  useEffect(() => {
    stopResources();
    setTourReady(false);
    if (!modelReady || faceChoice === null) return;
    if (sourceTab === 'upload' && !uploadedFile) return;

    let cancelled = false;
    setSourceError(null);
    setPlaybackState('loading');

    const start = async () => {
      const videoEl = videoRef.current;
      if (!videoEl) return;

      stopResources();

      try {
        let handle: VideoSourceHandle;
        if (sourceTab === 'clip') {
          handle = await openSource(videoEl, 'clip', selectedClipId);
          videoEl.loop = false;
        } else if (sourceTab === 'webcam') {
          handle = await openSource(videoEl, 'webcam', cameraId || undefined);
          void refreshCameras();
        } else {
          handle = await openSource(videoEl, 'file', uploadedFile!);
          videoEl.loop = false;
        }

        if (cancelled) {
          handle.stop();
          return;
        }
        sourceHandleRef.current = handle;
        clipOriginEpochMsRef.current = simClockEpochMs(seed.simulatedDay, simTimeRef.current, homeTz);
        if (sourceTab !== 'webcam') { videoEl.pause(); videoEl.currentTime = 0; }
        if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
          setClipDuration(videoEl.duration);
        }

        const stream = createFrameStream();
        frameStreamRef.current = stream;

        const privacy = createPrivacyController(null);
        const router = getOrCreateRouter();

        const alertService = createAlertService({
          repos,
          homeId: 'sandbox-home',
          getSettings: () => ({
            cloudFramesAllowed: !strictLocalRef.current,
            alertImagesEnabled: false,
            strictLocal: strictLocalRef.current,
          }),
          privacy,
          clock: simClock,
          notifyBrowser: false,
          onAlertCreated: (created) => {
            if (!cancelled) {
              setIncidentNotice({id:created.id,title:created.title,detail:created.contextLine});
              const v=videoRef.current;
              if(v?.src && sourceTab !== 'webcam') setIncidentMedia(prev=>({...prev,[created.id]:{src:v.src,at:Math.max(0,(created.detectedAt-clipOriginEpochMsRef.current)/1000)}}));
            }
          },
        });

        // AI notes: Gemini Nano first, cloud Gemini when Nano is missing (unless strict local).
        let lastCloudNoteAt = -Infinity;
        const noteWriter = new NoteWriter({
          repos,
          homeId: 'sandbox-home',
          clock: simClock,
          heartbeatMs: config.notes.heartbeatMin * 60_000,
          firstAiNoteDelayMs: 5_000,
          simulated: sourceTab === 'clip',
          generateAiNote: async ({ posture, zone, focus, localEvidence, reason }) => {
            const video = videoRef.current;
            if (!video || video.videoWidth === 0 || cancelled) return null;
            let frame;
            try { frame = await grabFrame(video, { longSide: 512, quality: 0.7, focus }); } catch { return null; }
            if (!frame || cancelled) return null;
            const sinceCloud = Date.now() - lastCloudNoteAt;
            const result = await router.writeNote({
              frame: frame.base64,
              poseContext: `posture: ${posture}${posture === 'unclear' ? ' (only the upper body is in view)' : ''}${zone ? `, zone: ${zone}` : ''}${localEvidence ? `, on-device detectors: ${localEvidence}` : ''}${frame.focus ? `. ${FOCUS_PROMPT_NOTE}` : ''}`,
              zone,
              allowCloud: sinceCloud >= (reason === 'change' ? 30_000 : 5 * 60_000),
              policy: {
                cloudFramesAllowed: !strictLocalRef.current,
                strictLocal: strictLocalRef.current,
                privacy: false,
                cloudCapReached: telemetryStore.counters().cloud >= config.caps.demoCloudCallsPerSession,
                frameCapReached: false,
              },
            });
            if (result.route === 'in_cloud') lastCloudNoteAt = Date.now();
            return result.value ? { note: result.value, route: result.route, latencyMs: result.latencyMs } : null;
          },
        });

        const pipeline = createPipeline({
          clock: simClock,
          source: stream.iterable,
          router,
          alerts: alertService,
          noteWriter,
          repos,
          config,
          homeId: 'sandbox-home',
          getZones: () => zonesRef.current,
          getRules: () => rulesRef.current,
          getTimezone: () => homeTz,
          privacy,
          getPolicy: (): Policy => ({
            cloudFramesAllowed: !strictLocalRef.current,
            strictLocal: strictLocalRef.current,
            privacy: false,
            cloudCapReached:
              telemetryStore.counters().cloud >= config.caps.demoCloudCallsPerSession,
            frameCapReached: false,
          }),
          grabFrame: async (request) => {
            if (!videoRef.current || videoRef.current.videoWidth === 0) return null;
            try {
              return await grabFrame(videoRef.current, { longSide: 512, quality: 0.7, focus: request?.focus });
            } catch {
              return null;
            }
          },
          cropFrame: cropEncodedFrame,
          getObjects: () => objectRunnerRef.current?.latest() ?? null,
          onSnapshot: (snap) => {
            if (!cancelled) setSnapshot(snap);
          },
          onEpisodeReviewed: (ep, verdict) => { if (!cancelled && ep.reason === 'tracking_lost' && verdict.action === 'watch') setToastMsg(verdict.reasonText || 'Review could not confirm a fall. Check the scene and activity list.'); },
          onEvent: (ev) => {
            if (!cancelled) {
              setRecentEvents((prev) => [...prev.slice(-49), { ...ev, detectedAt: Date.now(), clipSecond: sourceTab === 'webcam' ? undefined : videoRef.current?.currentTime ?? 0 }]);
              if (ev.type === 'tracking_lost') setToastMsg('Tracking lost inside the scene. Checking recent images; a fall is not confirmed.');
              if (ev.type === 'tracking_restored') setToastMsg('Person tracking recovered.');
            }
          },
        });

        pipelineRef.current = pipeline;
        void pipeline.start();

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
        // Optional: on-device object detection for activities (skipped if the model is absent).
        void createObjectRunner(videoEl).then((objects) => {
          if (cancelled) objects?.stop();
          else objectRunnerRef.current = objects;
        });
        setTourReady(true);
        if (!guidedRef.current) await videoEl.play();
      } catch (err) {
        if (!cancelled) {
          setSourceError(
            err instanceof Error ? err.message : 'Could not open the selected video source.',
          );
        }
      }
    };

    void start();

    return () => {
      cancelled = true;
      stopResources();
    };
  }, [
    modelReady,
    faceChoice,
    cameraId,
    refreshCameras,
    sourceTab,
    selectedClipId,
    uploadedFile,
    runNonce,
    config,
    getOrCreateRouter,
    homeTz,
    repos,
    simClock,
    stopResources,
    telemetryStore,
  ]);

  const handleOpenZoneEditor = async () => { videoRef.current?.pause(); setDrawingArea(true); setAreaPoints([]); };

  const handleAckSave = async (payload: AckSheetSavePayload) => {
    if (!ackAlert) return;
    setAckSaving(true);
    try {
      await repos.alerts.acknowledge(
        'sandbox-home',
        ackAlert.id,
        LOCAL_DEMO_UID,
        'You (Sandbox)',
        payload.outcome,
        payload.note || undefined,
      );
      setAckAlert(null);
      setPreviewId(ackAlert.id);
    } finally {
      setAckSaving(false);
    }
  };

  const handleAskSubmit = async (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || askPending) return;

    const localAnswer = sessionAnswer(trimmed, recentEvents);
    if (localAnswer) {
      setAskTurns(prev=>[...prev,{id:'local-'+Date.now(),question:trimmed,answer:{answer:localAnswer,noteTimes:[],confidence:'found',source:'pose_only',latencyMs:0}}]);
      return;
    }
    const turnId = `try_ask_${Date.now()}`;
    setAskTurns((prev) => [...prev, { id: turnId, question: trimmed, pending: true }]);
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

    const askNowMs = simClock.epochMs();

    try {
      if (/^summaris[ez]\s+her\s+day$/i.test(trimmed)) {
        const res = await summarizeDay({
          notes,
          rollups: [],
          alerts,
          tz: homeTz,
          askText: askTextAdapter,
          origin: 'hub',
          nowEpochMs: askNowMs,
        });
        const text = [
          res.value.headline,
          ...res.value.bullets.map((b) => `• ${b}`),
        ].join('\n');
        setAskTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  pending: false,
                  answer: {
                    answer: text,
                    noteTimes: [],
                    confidence: res.route === 'blocked' ? 'not_found' : 'found',
                    source: res.route,
                    latencyMs: res.latencyMs,
                  },
                }
              : t,
          ),
        );
      } else {
        const res = await askQuestion({
          question: trimmed,
          origin: 'hub',
          homeId: 'sandbox-home',
          uid: LOCAL_DEMO_UID,
          tz: homeTz,
          notes,
          rollups: [],
          repos,
          askText: askTextAdapter,
          nowEpochMs: askNowMs,
        });
        setAskTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? {
                  ...t,
                  pending: false,
                  answer: {
                    answer:
                      res.source === 'blocked' && cloudCapReached
                        ? COPY.cloudCap
                        : res.answer,
                    noteTimes: res.noteTimes,
                    confidence: res.confidence,
                    source: res.source,
                    latencyMs: res.latencyMs,
                  },
                }
              : t,
          ),
        );
      }
    } catch (err) {
      setAskTurns((prev) =>
        prev.map((t) =>
          t.id === turnId
            ? {
                ...t,
                pending: false,
                error: err instanceof Error ? err.message : 'AI query failed.',
              }
            : t,
        ),
      );
    } finally {
      setAskPending(false);
    }
  };

  const handleCompileRule = async (withClarification = false) => {
    if (!ruleText.trim() || compilingRule) return;
    setCompilingRule(true);
    setRuleTestResult(null);

    const cloudCapReached =
      telemetryStore.counters().cloud >= config.caps.demoCloudCallsPerSession;
    const router = getOrCreateRouter();

    try {
      const res = await compileRule({
        text: ruleText.trim(),
        zones,
        people: people.state.people.map((p) => p.name),
        previousDraft: withClarification ? compiledDraft?.compiled : undefined,
        clarification: withClarification ? clarificationText.trim() : undefined,
        origin: 'hub',
        askText: (task, input) =>
          router.askText(task, {
            ...input,
            policy: {
              cloudFramesAllowed: !strictLocal,
              strictLocal,
              privacy: false,
              cloudCapReached,
              frameCapReached: false,
            },
          }),
      });
      setCompiledDraft({
        compiled: res.compiled,
        state: res.state,
        route: res.route,
      });
      if (withClarification) {
        setClarificationText('');
      }
    } catch (err) {
      setToastMsg(err instanceof Error ? err.message : 'Rule compilation failed.');
    } finally {
      setCompilingRule(false);
    }
  };

  const handleActivateDraftRule = () => {
    if (!compiledDraft || compiledDraft.compiled.clauses.length === 0) return;
    const newRule: RuleDoc = {
      id: `sandbox-rule-${Date.now()}`,
      text: ruleText.trim(),
      compiled: compiledDraft.compiled,
      state: 'active',
      cooldownMin: 1,
      urgent: false,
      builtIn: false,
      locked: false,
      createdBy: LOCAL_DEMO_UID,
      updatedAt: simClock.epochMs(),
      version: 1,
    };
    setRules((prev) => [...prev, newRule]);
    setToastMsg(`Rule activated in sandbox: "${compiledDraft.compiled.human_summary || ruleText.trim()}"`);
  };

  const handleTestRule = (simulateDoorwayNow: boolean) => {
    const targetRule: RuleDoc =
      compiledDraft && compiledDraft.compiled.clauses.length > 0
        ? {
            id: 'test-draft-rule',
            text: ruleText.trim(),
            compiled: compiledDraft.compiled,
            state: 'active',
            cooldownMin: 1,
            urgent: false,
            createdBy: LOCAL_DEMO_UID,
            updatedAt: simClock.epochMs(),
            version: 1,
          }
        : rules.find((r) => !r.builtIn) ?? rules[0]!;

    const testEvents: DetectorEvent[] = simulateDoorwayNow
      ? [
          {
            type: 'zone_entry',
            trackId: 'P1',
            zone: 'doorway',
            t: performance.now(),
            detectedAt: simClock.epochMs(),
          },
        ]
      : recentEvents;

    const res = testRuleAgainstEvents(targetRule, testEvents, homeTz);
    setRuleTestResult({
      ...res,
      label: simulateDoorwayNow
        ? `Simulated doorway entry at ${simTimeHHMM} (${targetRule.compiled.human_summary || targetRule.text})`
        : `Against ${recentEvents.length} recent live event(s)`,
    });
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

  const activeClip = DEMO_CLIPS.find((c) => c.id === selectedClipId) ?? DEMO_CLIPS[0]!;
  const peopleStore=useMemo(()=>createPeopleStore('sandbox',true),[sceneKey,runNonce]);
  // The walkthrough runs recognition on the provided clip without a consent step.
  // Personal inputs still depend on the separate source-specific choice above.
  useEffect(() => { void peopleStore.configure(faceChoice === true); }, [peopleStore, faceChoice]);
  const people=useFaceRecognition(peopleStore,()=>videoRef.current,()=>snapshot?.tracks??[],faceChoice === true && playbackState==='playing',
    (m)=>pipelineRef.current?.observeIdentity?.(m),()=>zonesRef.current);

  const formatClipTimeLabel = useCallback((at: number): string => {
    const diffSec = (at - clipOriginEpochMsRef.current) / 1000;
    const maxSec = Math.max(clipDuration + 60, 3600);
    if (diffSec < -1 || diffSec > maxSec) {
      return formatHomeTime(at, homeTz);
    }
    return clipTime(Math.max(0, diffSec));
  }, [clipDuration, homeTz]);

  const runTourAction = async (action: TourAction) => {
    const corners = DEMO_BED_POINTS;
    switch (action) {
      case 'draw': await handleOpenZoneEditor(); break;
      case 'name': setAreaName('Bed'); break;
      case 'purpose': setAreaType('bed'); break;
      case 'corner1': case 'corner2': case 'corner3': case 'corner4': setAreaPoints(corners.slice(0, Number(action.slice(-1)))); break;
      case 'save': saveArea(); break;
      case 'notification': setRightTab('alerts'); break;
      case 'review': if (!alerts[0]) throw new Error('No detected incident is available.'); setPreviewId(alerts[0].id); setIncidentNotice(null); break;
      case 'acknowledge': setAckAlert(alerts[0]); setPreviewId(null); break;
      case 'save-ack': await handleAckSave({outcome:'real',note:''}); break;
      case 'ask': setPreviewId(null); setRightTab('ask'); break;
      case 'question1': await handleAskSubmit('What happened before the alert?'); break;
      case 'question2': await handleAskSubmit('Has the person got back up?'); break;
    }
  };
  const restartTour = () => {
    videoRef.current?.pause();
    setTourReady(false); setTourPlaying(false); setSourceError(null);
    setSourceTab("clip"); setSelectedClipId(DEMO_CLIPS[0]!.id); setUploadedFile(null);
    setStrictLocal(false); setAckAlert(null); setRightTab("trace"); setSceneZones({});
    setRunNonce(n=>n+1); setTourKey(n=>n+1);
  };
  const blockGuidedInput = (event: React.SyntheticEvent) => {
    if (guidedMode && !(event.target as HTMLElement).closest('[data-guide-control]')) {event.preventDefault();event.stopPropagation();}
  };
  const openAlertsCount = alerts.filter((a) => a.status === 'open').length;

  return (
    <div className="min-h-screen bg-[#f5f1eb] text-[#171C26]" onClickCapture={blockGuidedInput} onKeyDownCapture={blockGuidedInput}>
      {faceChoice === null && <SetupDialog title="Before we start" onCancel={() => setFaceChoice(false)}>
        <p className="text-sm leading-6">Would you like to enable face recognition? It collects face samples so you can review them and assign names. In this sandbox, samples stay in this tab and disappear when you leave or change the input.</p>
        <p className="mt-3 text-sm text-slate-600">This is optional. Body tracking and alerts work without it. Only enable it for people who have agreed.</p>
        <p className="mt-3 text-sm text-slate-600">Hybrid AI is the default: local AI checks first, then cloud may review uncertain events using sampled images. You can switch to Strict local AI below.</p>
        <div className="mt-6 flex flex-wrap gap-3"><button autoFocus onClick={() => setFaceChoice(false)} className="rounded-lg border border-slate-300 px-4 py-3 font-semibold">Continue without faces</button><button onClick={() => setFaceChoice(true)} className="rounded-lg bg-teal-800 px-4 py-3 font-semibold text-white">Enable faces and continue</button></div>
      </SetupDialog>}
      <GuidedTour key={tourKey} active={guidedMode} autoStart={tourKey > 0} strictLocal={strictLocal} ready={tourReady} error={sourceError} hasAlert={alerts.length>0} clipEnded={playbackState==="ended"}
        run={runTourAction} onRestart={restartTour}
        onStartGesture={() => {
          const v = videoRef.current;
          if (!v || sourceTab === 'webcam' || !v.paused || v.currentTime > 0) return;
          v.muted = true;
          void v.play().then(() => {
            v.pause();
            v.currentTime = 0;
          }).catch(() => {});
        }}
        onTakeControl={() => navigate('/try')}
        onPlayback={(playing,action)=>{setTourPlaying(playing);if(playing && action==="watch") void videoRef.current?.play().catch(e=>setSourceError(String(e)));else videoRef.current?.pause();}}>
      <header className="sticky top-0 z-30 border-b border-[#E5E1D8] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center gap-2 font-bold tracking-tight text-[#171C26]"
            >
              <LookoutMark tiled />
              <h1 className="section-title">Lookout Sandbox</h1>
            </Link>

          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/demo"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[#E5E1D8] bg-[#F5F7F9] px-3.5 text-xs font-semibold text-[#171C26] hover:bg-[#F1EFE9] sm:text-sm"
            >
              Demo
            </Link>
            <Link
              to="/hub"
              className="inline-flex min-h-[44px] items-center rounded-full border border-[#E5E1D8] px-4 text-xs font-semibold text-[#171C26] hover:bg-[#F1EFE9] sm:text-sm"
            >
              Open Hub
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] space-y-5 px-4 py-5 sm:px-6 lg:px-8">
        <section aria-label="AI setup" className="rounded-2xl border border-[#E5E1D8] bg-white p-4">
          <h2 className="mb-3 text-base font-semibold">1. Choose your AI mode</h2>
          <TelemetryBar modeOnly counters={counters} strictLocal={strictLocal} onToggleStrictLocal={setStrictLocal}/>
          <p className="mt-3 text-sm text-slate-600">{strictLocal ? 'Vision and AI review stay on this device. Cloud AI is off.' : 'Vision detects movement, on-device AI reviews it first, and cloud helps when that review is uncertain or disagrees. Cloud review can use sampled images from the recent two minutes.'}</p>
        </section>
        {/* Input source */}
        <section
          aria-label="Sandbox source and simulated clock controls"
          className="rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs"
        >
          <h2 className="mb-3 text-base font-semibold">2. Choose an input source</h2>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            {/* Source Picker */}
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="tablist"
                aria-label="Video source"
                className="inline-flex max-w-full flex-wrap rounded-3xl border border-[#E5E1D8] bg-[#F1EFE9] p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === 'clip'}
                  onClick={() => setSourceTab('clip')}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 text-xs font-semibold sm:text-sm ${
                    sourceTab === 'clip'
                      ? 'bg-[#0F766E] text-white'
                      : 'text-[#525D70] hover:text-[#171C26]'
                  }`}
                >
                  <Film className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Demo clips</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === 'webcam'}
                  onClick={() => setSourceTab('webcam')}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 text-xs font-semibold sm:text-sm ${
                    sourceTab === 'webcam'
                      ? 'bg-[#0F766E] text-white'
                      : 'text-[#525D70] hover:text-[#171C26]'
                  }`}
                >
                  <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Webcam</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === 'upload'}
                  onClick={() => {
                    setSourceTab('upload');
                    fileInputRef.current?.click();
                  }}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 text-xs font-semibold sm:text-sm ${
                    sourceTab === 'upload'
                      ? 'bg-[#0F766E] text-white'
                      : 'text-[#525D70] hover:text-[#171C26]'
                  }`}
                >
                  <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Upload clip</span>
                </button>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="video/*"
                className="sr-only"
                aria-label="Upload local video clip"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.currentTarget.value = '';
                  if (f) {
                    setUploadedFile(f);
                    setSourceTab('upload');
                    setRunNonce((n) => n + 1);
                  }
                }}
              />

              {sourceTab === 'clip' && (
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="sandbox-clip-select" className="sr-only">
                    Choose demo clip
                  </label>
                  <select
                    id="sandbox-clip-select"
                    value={selectedClipId}
                    onChange={(e) => {
                      setSelectedClipId(e.target.value);
                      setRunNonce((n) => n + 1);
                    }}
                    className="min-h-[44px] rounded-xl border border-[#E5E1D8] bg-[#F5F7F9] px-3.5 text-sm font-medium text-[#171C26]"
                  >
                    {DEMO_CLIPS.map((clip) => (
                      <option key={clip.id} value={clip.id}>
                        {clip.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => { setSnapshot(null); setRecentEvents([]); setTraceEntries([]); sceneStartedAtRef.current = Date.now(); setRunNonce(n => n + 1); }}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3 text-xs font-semibold text-[#171C26] hover:bg-[#F5F7F9]"
                  >
                    <RotateCcw className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                    <span>Replay</span>
                  </button>
                </div>
              )}

              {sourceTab === 'webcam' && <div className="flex flex-wrap items-center gap-2">
                <label className="text-sm">Connected camera <select aria-label="Connected camera" value={cameraId} onChange={e => setCameraId(e.target.value)} className="ml-2 rounded-lg border p-3"><option value="">Default camera</option>{cameras.filter(c => c.deviceId).map((c,i) => <option key={c.deviceId} value={c.deviceId}>{c.label || `Camera ${i+1}`}</option>)}</select></label>
                <button onClick={() => void refreshCameras()} className="rounded-lg border px-3 py-3 text-sm">Refresh cameras</button>
                <p className="w-full text-xs text-slate-500">Connect a USB webcam, allow camera access, then select it here.</p>{cameraError && <p role="status">{cameraError}</p>}
              </div>}
              {sourceTab === 'upload' && (
                <div className="flex min-w-0 flex-wrap items-center gap-2"><button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-[#F5F7F9] px-3.5 text-xs font-semibold text-[#171C26]"
                >
                  <Video className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span className="max-w-[220px] truncate">{uploadedFile ? uploadedFile.name : 'Choose MP4 / WebM file'}</span>
                </button>
                {uploadedFile && <button type="button" onClick={() => {setRecentEvents([]);setSnapshot(null);setRunNonce(n=>n+1);}} className="rounded-lg border border-slate-300 px-3 py-3 text-xs font-semibold">Replay upload</button>}</div>
              )}
            </div>

            <div className="flex items-center gap-4"><div><p className="text-xs text-slate-500">{sourceTab === "webcam" ? "Camera elapsed" : "Clip position"}</p><p className="font-mono text-xl font-semibold text-teal-900">{clipTime(clipSeconds)}{sourceTab !== "webcam" && <span className="text-sm text-slate-400"> / {clipTime(clipDuration)}</span>}</p></div><details className="text-xs text-slate-500"><summary className="cursor-pointer">Test time-based rules</summary><label>Clip starts at <input aria-label="Custom simulated time" type="time" value={simTimeHHMM} onChange={e=>setSimTimeHHMM(e.target.value || "12:00")} className="mt-2 rounded border p-2"/></label><p className="mt-2 max-w-48">Only for scheduled-rule testing. Playback and incident replay use clip time.</p></details></div>
          </div>

          {sourceTab === 'clip' && (
            <p className="mt-2.5 text-xs text-[#525D70]">
              <strong className="font-semibold text-[#171C26]">{activeClip.label}:</strong>{' '}
              {activeClip.description}
            </p>
          )}
        </section>

        {incidentNotice && <IncidentNotice key={incidentNotice.id} title={incidentNotice.title} detail={incidentNotice.detail} preview persistent={guidedMode} onDismiss={()=>setIncidentNotice(null)} onOpen={()=>{setPreviewId(incidentNotice.id);setIncidentNotice(null);}}/>}
        {previewId && alerts.find(a=>a.id===previewId) && <IncidentPreview guided={guidedMode} guidedPlaying={tourPlaying} alert={alerts.find(a=>a.id===previewId)!} media={incidentMedia[previewId]} sourceVideo={videoRef.current} currentState={snapshot?.tracks.some(t=>t.lostForMs===0) ? (playbackState === "playing" ? "Person currently tracked. Review the latest frame for their posture." : "A person was tracked in the last analysed frame. This is not a live observation.") : "No person currently tracked. Recovery is unconfirmed."} onClose={()=>setPreviewId(null)} onAcknowledge={()=>{setAckAlert(alerts.find(a=>a.id===previewId)!);setPreviewId(null);}} onAsk={()=>{setPreviewId(null);setRightTab("ask");}}/>}
        {toastMsg && !incidentNotice && (
          <Toast
            open
            variant="info"
            message={toastMsg}
            onDismiss={() => setToastMsg(null)}
            durationMs={5000}
            className="fixed bottom-5 right-5 z-50 w-[min(420px,calc(100vw-40px))]"
          />
        )}

        {outlineEdit && (
          <ZoneShapeEditor
            key={outlineEdit.zone.id}
            zone={outlineEdit.zone}
            otherZones={zones.filter((z) => z.id !== outlineEdit.zone.id)}
            image={outlineEdit.image}
            onCancel={() => setOutlineEdit(null)}
            onSave={(updated) => {
              setZones(zones.map((z) => (z.id === updated.id ? updated : z)));
              setOutlineEdit(null);
            }}
          />
        )}
        {/* Main 3-column workspace */}
        <div className="grid items-start gap-6 lg:grid-cols-[260px_minmax(0,1fr)_320px] 2xl:grid-cols-[280px_minmax(0,1fr)_360px]">
          <div className="order-2 space-y-4 lg:order-1">
            <AreaPanel
              zones={zones}
              onChange={setZones}
              onEdit={zone => void editOutline(zone)}
              drawing={drawingArea}
              onDrawingChange={v => {if (v) videoRef.current?.pause(); setDrawingArea(v); setAreaPoints([]);}}
              points={areaPoints.length}
              invalidOutline={areaPoints.length >= 3 && !validOutline(areaPoints)}
              onUndo={() => setAreaPoints(p => p.slice(0, -1))}
              onSave={saveArea}
              name={areaName}
              onName={setAreaName}
              type={areaType}
              onType={setAreaType}
              suggestions={
                <AutoZones
                  key={sceneKey + runNonce}
                  compact
                  existingCount={zones.length}
                  queue={sharedOnDeviceQueue}
                  getFrame={async () => videoRef.current?.videoWidth ? (await grabFrame(videoRef.current, { longSide: 768, quality: 0.8 })).base64 : null}
                  onApply={items => setZones([...zones, ...items].slice(0, 16))}
                  strictLocal={strictLocal}
                  cloudAllowed={!strictLocal}
                  config={config}
                  telemetry={telemetryStore}
                />
              }
            />
          </div>
          {/* Camera workspace */}
          <div className="order-1 min-w-0 space-y-4 lg:order-2">
            <section
              aria-label="Sandbox vision stage"
              className="overflow-hidden rounded-2xl border border-slate-800 bg-[#0B111B] text-slate-100"
            >
              {/* Stage Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#121A28] px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  {playbackState === 'playing' ? <StatusPill
                    state={snapshot?.coverage.state ?? 'monitoring'}
                    fps={snapshot?.fps ?? 0}
                    dark
                    size="sm"
                  /> : <span className="text-sm text-slate-300">{playbackState === 'ended' ? 'Clip finished' : playbackState === 'paused' ? 'Playback paused' : 'Preparing video…'}</span>}
                  <span className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-teal-200">
                    {strictLocal ? 'Images stay local' : 'Cloud image review enabled'}
                  </span>
                </div>
                {guidedMode ? (
                  <span className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-300">
                    Guided demo controls playback
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      const v = videoRef.current;
                      if (!v) return;
                      if (v.paused || v.ended) {
                        if (v.ended) v.currentTime = 0;
                        v.muted = true;
                        void v.play().catch(() => setSourceError('Playback could not start.'));
                      } else {
                        v.pause();
                      }
                    }}
                    className="rounded-lg bg-white/15 px-3 py-2 text-xs font-semibold"
                  >
                    {playbackState === 'playing' ? 'Pause playback' : 'Resume playback'}
                  </button>
                )}
              </div>

              {/* Video + Canvas + Zones */}
              <div className="relative w-full bg-[#0B111B]" style={{ aspectRatio: videoAspect }}>
                <video
                  ref={videoRef}
                  controls={sourceTab !== 'webcam' && !drawingArea && !guidedMode}
                  onTimeUpdate={e => {setClipSeconds(e.currentTarget.currentTime); if(Number.isFinite(e.currentTarget.duration)) setClipDuration(e.currentTarget.duration);}}
                  onPlay={() => setPlaybackState('playing')}
                  onPause={() => setPlaybackState('paused')}
                  onEnded={() => setPlaybackState('ended')}
                  onSeeking={() => { pipelineRef.current?.resetTracking?.(); setSnapshot(null); }}
                  onLoadedMetadata={e => {
                    const v = e.currentTarget;
                    if (v.videoWidth && v.videoHeight) setVideoAspect(v.videoWidth / v.videoHeight);
                    if (Number.isFinite(v.duration) && v.duration > 0) setClipDuration(v.duration);
                  }}
                  muted
                  playsInline
                  className="h-full w-full object-contain"
                />

                <div className="pointer-events-none absolute inset-0">
                  <StickFigureCanvas
                    tracks={stickTracks}
                    privacyOnly={false}
                    showTrackIds
                  />
                </div>

                <ZoneOverlay zones={zones} showLabels />
                <FaceOverlay faces={people.faces}/>
                {drawingArea && <svg aria-label="Draw area on video" role="img" viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full cursor-crosshair" onClick={e => {
                  const r = e.currentTarget.getBoundingClientRect();
                  if (!r.width || !r.height) return;
                  const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
                  const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
                  setAreaPoints(p => {
                    const last = p[p.length - 1];
                    if (last && Math.hypot(last[0] - nx, last[1] - ny) < 0.01) return p;
                    return [...p, [nx, ny]];
                  });
                }}>
                  <polygon points={areaPoints.map(p => p.map(v => v*100).join(',')).join(' ')} fill="rgba(45,212,191,.2)" stroke={areaPoints.length >= 3 && !validOutline(areaPoints) ? '#fb7185' : '#2dd4bf'} strokeWidth=".3"/>
                  {areaPoints.map((p,i)=><circle key={i} cx={p[0]*100} cy={p[1]*100} r=".7" fill="white"/>)}
                </svg>}

                {!modelReady && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B111B]/85 p-6 text-center">
                    <Loader2
                      className="h-7 w-7 text-teal-300 motion-safe:animate-spin"
                      aria-hidden="true"
                    />
                    <p className="mt-3 text-sm font-semibold text-white">
                      Loading local pose model… {Math.round(modelProgress)}%
                    </p>
                  </div>
                )}

                {sourceError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B111B]/90 p-6 text-center">
                    <AlertTriangle className="h-7 w-7 text-amber-400" aria-hidden="true" />
                    <p className="mt-2 max-w-md text-sm text-amber-100">{sourceError}</p>
                    <button
                      type="button"
                      onClick={() => { setSourceError(null); if (modelReady) setRunNonce(n => n + 1); else setPreloadNonce(n => n + 1); }}
                      className="mt-4 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-xs font-semibold text-white"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retry</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Stage Footer */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 px-4 py-2.5 text-xs text-slate-300">
                <p className="w-full text-sm text-slate-200">{stickTracks.length ? `${playbackState === 'ended' || playbackState === 'paused' ? 'Last analysed frame:' : 'Following'} ${stickTracks.length} ${stickTracks.length === 1 ? 'person' : 'people'}` : 'No person currently tracked — this does not confirm the room is empty.'}</p>
                <span>
                  Tracks: <strong className="font-mono text-white">{stickTracks.length}</strong> ·
                  Recent events:{' '}
                  <strong className="font-mono text-white">{recentEvents.length}</strong>
                </span>
              </div>
            </section>

            <p className="text-sm leading-6 text-slate-600">Strict local keeps images on this device. Cloud review can use up to six images from the last two minutes. Continuous video stays local.</p>
            {/* TelemetryBar */}
            <TelemetryBar showMode={false}
              counters={counters}
              entries={traceEntries}
              strictLocal={strictLocal}
              onToggleStrictLocal={setStrictLocal}
              aiAvailability={availability ?? undefined}
            />
          </div>

          {/* RIGHT 40%: Tabbed Inspector */}
          <aside className="order-3 min-w-0 space-y-4">
            <div
              role="tablist"
              aria-label="Sandbox tools"
              className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[#E5E1D8] bg-[#F1EFE9] p-1 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4"
            >
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'trace'}
                onClick={() => setRightTab('trace')}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold ${
                  rightTab === 'trace'
                    ? 'bg-[#0F766E] text-white shadow-xs'
                    : 'text-[#525D70] hover:text-[#171C26]'
                }`}
              >
                <Terminal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Activity</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'alerts'}
                onClick={() => setRightTab('alerts')}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold ${
                  rightTab === 'alerts'
                    ? 'bg-[#0F766E] text-white shadow-xs'
                    : 'text-[#525D70] hover:text-[#171C26]'
                }`}
              >
                <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Alerts ({openAlertsCount})</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'ask'}
                onClick={() => setRightTab('ask')}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold ${
                  rightTab === 'ask'
                    ? 'bg-[#0F766E] text-white shadow-xs'
                    : 'text-[#525D70] hover:text-[#171C26]'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Ask</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'rule'}
                onClick={() => setRightTab('rule')}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold ${
                  rightTab === 'rule'
                    ? 'bg-[#0F766E] text-white shadow-xs'
                    : 'text-[#525D70] hover:text-[#171C26]'
                }`}
              >
                <Wand2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Quick Rule</span>
              </button>
            </div>

            {/* Tab 1: Behind the scenes */}
            {rightTab === 'trace' && (
<ActivityFeed events={recentEvents} entries={traceEntries} notes={notes} alerts={alerts} tz={homeTz}
                  clipTimeline={sourceTab !== "webcam"}
                  timeLabel={sourceTab !== "webcam" ? formatClipTimeLabel : undefined}
                  onOpenAlert={alert => setPreviewId(alert.id)} onAcknowledge={alert => setAckAlert(alert)}
                  technicalDetails={<details className="mt-3 rounded-xl border border-slate-200 p-3"><summary className="cursor-pointer text-sm text-slate-500">Technical details</summary><BehindTheScenesTrace entries={traceEntries} counters={counters} tz={homeTz}/></details>}/>

            )}

            {/* Tab 2: Live Alerts */}
            {rightTab === 'alerts' && (
              <section aria-label="Sandbox live alerts" className="space-y-3">
                {alerts.length === 0 ? (
                  <EmptyState
                    title="No live alerts yet"
                    description="Play a clip or use your camera. Incidents detected during this session appear here."
                  />
                ) : (
                  alerts.map((alert) => (
                    <AlertCard
                      key={alert.id}
                      alert={alert}
                      tz={homeTz}
                      compact
                      onAcknowledge={() => setAckAlert(alert)}
                      onDetails={() => setPreviewId(alert.id)}
                      timeLabel={sourceTab !== "webcam" ? clipTime(incidentMedia[alert.id]?.at ?? 0) : undefined}
                    />
                  ))
                )}
              </section>
            )}

            {/* Tab 3: Ask */}
            {rightTab === 'ask' && (
              <section
                aria-label="Ask the sandbox timeline"
                className="space-y-3 rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs"
              >
                <p className="text-xs text-[#525D70]">
                  Ask about {notes.length} observations from this run. A short clip only supports questions about what it actually shows. The suggested questions read local observations directly; other questions use AI when available.
                </p>

                <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
                  {askTurns.map((turn) => (
                    <div key={turn.id} className="space-y-1.5">
                      {turn.pending ? (
                        <div className="inline-flex items-center gap-2 rounded-xl border border-[#E5E1D8] bg-[#F5F7F9] px-3 py-2 text-xs text-[#525D70]">
                          <Loader2 className="h-3.5 w-3.5 text-[#0F766E] motion-safe:animate-spin" />
                          <span>Answering &ldquo;{turn.question}&rdquo;…</span>
                        </div>
                      ) : turn.error ? (
                        <p className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-900">
                          {turn.error}
                        </p>
                      ) : turn.answer ? (
                        <AnswerBubble question={turn.question} answer={turn.answer} />
                      ) : null}
                    </div>
                  ))}
                </div>

                <AskBar
                  chips={['What happened in the last minute?', 'Has the person got back up?', 'What happened before the alert?']}
                  showChips
                  pending={askPending}
                  pendingCaption="Running hybrid AI…"
                  onSubmit={(q) => void handleAskSubmit(q)}
                />
              </section>
            )}

            {/* Tab 4: Quick Rule Compiler & Tester */}
            {rightTab === 'rule' && (
              <section
                aria-label="Quick plain-English rule compiler"
                className="space-y-4 rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs"
              >
                <div>
                  <h2 className="text-sm font-semibold text-[#171C26]">
                    Plain-English Rule Compiler
                  </h2>
                  <p className="mt-0.5 text-xs text-[#525D70]">
                    Describe a rule, compile it via hybrid AI, and test it at{' '}
                    <strong className="font-mono text-[#171C26]">12:00 Noon</strong> vs{' '}
                    <strong className="font-mono text-[#171C26]">00:00 Midnight</strong>.
                  </p>
                </div>

                {/* Preset chips */}
                <div className="flex flex-wrap gap-1.5">
                  {[...exampleRules(zones, people.state.people.map((p) => p.name)), ...RULE_EXAMPLES].slice(0, 5).map((ex) => (
                    <button
                      key={ex}
                      type="button"
                      onClick={() => setRuleText(ex)}
                      className="rounded-lg border border-[#E5E1D8] bg-[#F5F7F9] px-2.5 py-1 text-left text-[11px] font-medium text-[#525D70] hover:border-[#0F766E] hover:text-[#171C26]"
                    >
                      {ex}
                    </button>
                  ))}
                </div>

                <div>
                  <label htmlFor="sandbox-rule-input" className="sr-only">
                    Rule description
                  </label>
                  <textarea
                    id="sandbox-rule-input"
                    rows={3}
                    value={ruleText}
                    onChange={(e) => setRuleText(e.target.value)}
                    placeholder="Describe when to alert you, or what to count…"
                    className="w-full rounded-xl border border-[#E5E1D8] bg-[#F5F7F9]/60 p-3 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                  />
                  <AreaChips className="mt-2" zones={zones} onPick={(name) => setRuleText((t) => insertAreaName(t, name))} />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={compilingRule || !ruleText.trim()}
                    onClick={() => void handleCompileRule(false)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-xs font-semibold text-white hover:bg-[#0D5F59] disabled:opacity-50"
                  >
                    {compilingRule ? (
                      <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    <span>Compile rule</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleTestRule(true)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] hover:bg-[#F5F7F9]"
                  >
                    <Play className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                    <span>Test doorway at {simTimeHHMM}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleTestRule(false)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#525D70] hover:bg-[#F5F7F9]"
                  >
                    <span>Test recent ({recentEvents.length})</span>
                  </button>
                </div>

                {/* Compiled preview */}
                {compiledDraft && (
                  <div className="space-y-3 rounded-xl border border-[#E5E1D8] bg-[#F5F7F9] p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[#171C26]">
                        State: <span className="capitalize">{compiledDraft.state.replace(/_/g, ' ')}</span>
                      </span>
                      <RouteBadge route={compiledDraft.route} compact />
                    </div>

                    {compiledDraft.compiled.human_summary && (
                      <p className="text-sm font-medium text-[#171C26]">
                        {compiledDraft.compiled.human_summary}
                      </p>
                    )}

                    {compiledDraft.compiled.clauses.length > 0 && (
                      <ul className="space-y-1 text-[11px] text-[#525D70]">
                        {compiledDraft.compiled.clauses.map((c, idx) => (
                          <li key={idx}>
                            <strong className="text-[#171C26]">{EVENT_TYPE_LABELS[c.event_type] ?? c.event_type}</strong>
                            {' · '}{c.zone_name ? `area: ${c.zone_name}` : 'any area'}
                            {clauseQualifiers(c).map((q) => ` · ${q}`).join('')}
                            {' · '}
                            {c.schedule.all_day
                              ? 'all day'
                              : `${c.schedule.start_hhmm}–${c.schedule.end_hhmm}`}
                          </li>
                        ))}
                      </ul>
                    )}

                    {compiledDraft.compiled.ambiguities.length > 0 && (
                      <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950">
                        <p className="font-semibold">Needs clarification:</p>
                        <ul className="list-disc pl-4 space-y-0.5">
                          {compiledDraft.compiled.ambiguities.map((a, i) => (
                            <li key={i}>{a}</li>
                          ))}
                        </ul>
                        <div className="flex gap-2 pt-1">
                          <input
                            type="text"
                            value={clarificationText}
                            onChange={(e) => setClarificationText(e.target.value)}
                            placeholder="Answer clarification…"
                            className="min-h-[44px] flex-1 rounded-xl border border-amber-300 bg-white px-3 text-xs text-[#171C26]"
                          />
                          <button
                            type="button"
                            disabled={compilingRule || !clarificationText.trim()}
                            onClick={() => void handleCompileRule(true)}
                            className="inline-flex min-h-[44px] items-center rounded-xl bg-amber-800 px-3.5 text-xs font-semibold text-white disabled:opacity-50"
                          >
                            Update
                          </button>
                        </div>
                      </div>
                    )}

                    {compiledDraft.compiled.unsupported.length > 0 && (
                      <div className="rounded-xl border border-slate-300 bg-slate-100 p-3 text-slate-800">
                        <p className="font-semibold">Unsupported on camera:</p>
                        <ul className="mt-1 list-disc pl-4 space-y-0.5">
                          {compiledDraft.compiled.unsupported.map((u, i) => (
                            <li key={i}>{u}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {compiledDraft.state === 'draft' && (
                      <button
                        type="button"
                        onClick={handleActivateDraftRule}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-emerald-700 px-4 text-xs font-semibold text-white hover:bg-emerald-800"
                      >
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        <span>Activate in sandbox</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Rule Test Result */}
                {ruleTestResult && (
                  <div
                    role="status"
                    className={`rounded-xl border p-3 text-xs ${
                      ruleTestResult.count > 0
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                        : 'border-[#E5E1D8] bg-[#F5F7F9] text-[#525D70]'
                    }`}
                  >
                    <p className="font-semibold">
                      Would have fired {ruleTestResult.count}×
                      {ruleTestResult.times.length > 0
                        ? ` (${ruleTestResult.times.join(', ')})`
                        : ''}
                    </p>
                    <p className="mt-0.5">{ruleTestResult.label}</p>
                  </div>
                )}

                {/* Active custom rules list */}
                <div className="border-t border-[#E5E1D8] pt-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-[#525D70]">
                    Active custom rules ({rules.filter((r) => !r.builtIn).length})
                  </p>
                  <ul className="mt-1.5 space-y-1 text-xs text-[#171C26]">
                    {rules
                      .filter((r) => !r.builtIn)
                      .map((r) => (
                        <li
                          key={r.id}
                          className="rounded-lg border border-[#E5E1D8] bg-[#F5F7F9] px-2.5 py-1.5"
                        >
                          {r.compiled.human_summary || r.text}
                          {(snapshot?.ruleCounters ?? []).filter((c) => c.ruleId === r.id).map((c) => (
                            <span key={c.clauseIndex} data-testid="rule-counter" className="ml-2 inline-flex items-center rounded-md bg-[#E6F4F1] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#0D5F59]">
                              {c.count} since {formatHomeTime(c.windowStart, homeTz)}
                            </span>
                          ))}
                        </li>
                      ))}
                  </ul>
                </div>
              </section>
            )}

            <Disclaimer compact />
          </aside>
        </div>
        <PeoplePanel state={people.state} store={peopleStore} local status={people.status} faces={people.faces}/>
      </main>

      {/* AckSheet for sandbox alerts */}
      {ackAlert && (
        <AckSheet
          open
          alert={ackAlert}
          currentUid={LOCAL_DEMO_UID}
          tz={homeTz}
          saving={ackSaving}
          onSave={handleAckSave}
          onClose={() => { if (!guidedMode) setAckAlert(null); }}
        />
      )}
      </GuidedTour>
    </div>
  );
}

export default TryPage;
