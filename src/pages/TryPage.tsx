import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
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
  ShieldCheck,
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
import { createDemoSeedData } from '@/demo/seed';
import { createPrivacyController } from '@/hub/commandHandler';
import {
  createPipeline,
  type PipelineController,
  type PipelineSnapshot,
} from '@/hub/pipeline';
import { ZoneEditor } from '@/hub/ZoneEditor';
import { compileRule } from '@/rules/compile';
import { testRuleAgainstEvents } from '@/rules/engine';
import { askQuestion, summarizeDay } from '@/timeline/ask';
import { NoteWriter } from '@/timeline/notes';
import { formatHomeTime, homeWallClockToEpochMs } from '@/timeline/timeParse';
import { grabFrame } from '@/vision/frameGrab';
import {
  createPoseRunner,
  preloadPoseModel,
  type PoseRunnerHandle,
} from '@/vision/pose';
import {
  DEMO_CLIPS,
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
  'Alert when someone enters the kitchen between 23:00 and 05:00',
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

export function TryPage() {
  const [config, setConfig] = useState<AppConfig>(CONFIG_DEFAULTS);
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [modelReady, setModelReady] = useState(false);
  const [modelProgress, setModelProgress] = useState(0);

  // Sandbox isolated in-memory repo + telemetry store
  const telemetryStore = useMemo(() => new TelemetryStore(), []);
  const seed = useMemo(
    () => createDemoSeedData({ ownerUid: LOCAL_DEMO_UID, tz: 'Asia/Kolkata' }),
    [],
  );
  const repos = useMemo(() => {
    const mem = createMemoryRepos();
    mem.seedRaw({
      homes: { 'sandbox-home': seed.home },
      rules: {
        'sandbox-home': Object.fromEntries(seed.rules.map((r) => [r.id, r])),
      },
      notes: {
        'sandbox-home': Object.fromEntries(
          seed.notes.map((n, idx) => [`seed-note-${idx + 1}`, n]),
        ),
      },
      rollups: {
        'sandbox-home': Object.fromEntries(seed.rollups.map((r) => [r.key, r.doc])),
      },
    });
    return mem;
  }, [seed]);

  // Source & playback state
  const [sourceTab, setSourceTab] = useState<SourceTab>('clip');
  const [selectedClipId, setSelectedClipId] = useState<string>(DEMO_CLIPS[0]!.id);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [viewMode, setViewMode] = useState<'camera' | 'stick'>('camera');
  const [strictLocal, setStrictLocal] = useState(false);
  const [simTimeHHMM, setSimTimeHHMM] = useState<string>('12:00');
  const [runNonce, setRunNonce] = useState(0);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Zones & Rules (live editable!)
  const [zones, setZones] = useState<Zone[]>(() => seed.zones);
  const [rules, setRules] = useState<RuleDoc[]>(() => seed.rules);
  const [zoneModalOpen, setZoneModalOpen] = useState(false);
  const [zoneSnapshotUrl, setZoneSnapshotUrl] = useState<string | null>(null);

  // Live pipeline state
  const [snapshot, setSnapshot] = useState<PipelineSnapshot | null>(null);
  const [recentEvents, setRecentEvents] = useState<DetectorEvent[]>([]);
  const [alerts, setAlerts] = useState<WithId<AlertDoc>[]>([]);
  const [notes, setNotes] = useState<NoteDoc[]>(seed.notes);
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
  const pipelineRef = useRef<PipelineController | null>(null);
  const frameStreamRef = useRef<ReturnType<typeof createFrameStream> | null>(null);
  const routerRef = useRef<HybridRouter | null>(null);

  const zonesRef = useRef(zones);
  const rulesRef = useRef(rules);
  const strictLocalRef = useRef(strictLocal);
  const simTimeRef = useRef(simTimeHHMM);

  zonesRef.current = zones;
  rulesRef.current = rules;
  strictLocalRef.current = strictLocal;
  simTimeRef.current = simTimeHHMM;

  const homeTz = seed.tz;

  // Dynamic simulated clock reflecting simTimeHHMM in real time
  const simClock: AppClock = useMemo(
    () => ({
      now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
      epochMs: () => simClockEpochMs(seed.simulatedDay, simTimeRef.current, homeTz),
    }),
    [seed.simulatedDay, homeTz],
  );

  // Subscribe to telemetry, alerts, and notes
  useEffect(() => {
    return telemetryStore.subscribe(() => {
      setTraceEntries(telemetryStore.getEntries());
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
        if (active) setModelReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const getOrCreateRouter = useCallback((): HybridRouter => {
    if (routerRef.current) return routerRef.current;
    const ports = createModelPorts(ai, config);
    const created = createHybridRouter({
      ports,
      getAvailability,
      config,
      telemetry: telemetryStore,
    });
    routerRef.current = created;
    return created;
  }, [config, telemetryStore]);

  useEffect(() => {
    routerRef.current = null;
  }, [config]);

  const stopResources = useCallback(() => {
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

  useEffect(() => {
    return () => stopResources();
  }, [stopResources]);

  // Start selected video source + MediaPipe + Pipeline
  useEffect(() => {
    if (!modelReady) return;
    if (sourceTab === 'upload' && !uploadedFile) return;

    let cancelled = false;
    setSourceError(null);

    const start = async () => {
      const videoEl = videoRef.current;
      if (!videoEl) return;

      stopResources();

      try {
        let handle: VideoSourceHandle;
        if (sourceTab === 'clip') {
          handle = await openSource(videoEl, 'clip', selectedClipId);
          videoEl.loop = true;
        } else if (sourceTab === 'webcam') {
          handle = await openSource(videoEl, 'webcam');
        } else {
          handle = await openSource(videoEl, 'file', uploadedFile!);
          videoEl.loop = true;
        }

        if (cancelled) {
          handle.stop();
          return;
        }
        sourceHandleRef.current = handle;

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
              setToastMsg(`Alert triggered: ${created.title}`);
            }
          },
        });

        const noteWriter = new NoteWriter({
          repos,
          homeId: 'sandbox-home',
          clock: simClock,
          simulated: true,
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
          grabFrame: async () => {
            if (!videoRef.current || videoRef.current.videoWidth === 0) return null;
            try {
              return await grabFrame(videoRef.current, { longSide: 512, quality: 0.7 });
            } catch {
              return null;
            }
          },
          onSnapshot: (snap) => {
            if (!cancelled) setSnapshot(snap);
          },
          onEvent: (ev) => {
            if (!cancelled) {
              setRecentEvents((prev) => [...prev.slice(-49), ev]);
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
    };
  }, [
    modelReady,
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

  const handleOpenZoneEditor = async () => {
    if (videoRef.current && videoRef.current.videoWidth > 0) {
      try {
        const g = await grabFrame(videoRef.current, { longSide: 768, quality: 0.75 });
        setZoneSnapshotUrl(`data:image/jpeg;base64,${g.base64}`);
      } catch {
        setZoneSnapshotUrl('/demos/sample.jpg');
      }
    } else {
      setZoneSnapshotUrl('/demos/sample.jpg');
    }
    setZoneModalOpen(true);
  };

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
    } finally {
      setAckSaving(false);
    }
  };

  const handleAskSubmit = async (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || askPending) return;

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

    const askNowMs = simClockEpochMs(seed.simulatedDay, '19:30', homeTz);

    try {
      if (/^summaris[ez]\s+her\s+day$/i.test(trimmed)) {
        const res = await summarizeDay({
          notes,
          rollups: seed.rollups.map((r) => r.doc),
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
          rollups: seed.rollups.map((r) => r.doc),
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
          label: feat?.posture,
        };
      });
  }, [snapshot]);

  const activeClip = DEMO_CLIPS.find((c) => c.id === selectedClipId) ?? DEMO_CLIPS[0]!;
  const openAlertsCount = alerts.filter((a) => a.status === 'open').length;

  return (
    <div className="min-h-screen bg-[#F8F7F4] text-[#171C26]">
      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-[#E5E1D8] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center gap-2 font-bold tracking-tight text-[#171C26]"
            >
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F766E] text-white">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <span>Lookout Sandbox</span>
            </Link>
            <span className="hidden rounded-full border border-[#99D5C9] bg-[#E6F4F1] px-2.5 py-0.5 text-xs font-semibold text-[#0D5F59] sm:inline-flex">
              Try it yourself
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleOpenZoneEditor()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] hover:bg-[#F8F7F4] sm:text-sm"
            >
              <MapPin className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
              <span>Draw zones ({zones.length})</span>
            </button>
            <Link
              to="/demo"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-3.5 text-xs font-semibold text-[#171C26] hover:bg-[#F1EFE9] sm:text-sm"
            >
              Guided demo
            </Link>
            <Link
              to="/hub"
              className="inline-flex min-h-[44px] items-center rounded-xl bg-[#0F766E] px-4 text-xs font-semibold text-white hover:bg-[#0D5F59] sm:text-sm"
            >
              Open Hub
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-5 sm:px-6 lg:px-8">
        {/* Top Controls Card: Video Source + Simulated Clock */}
        <section
          aria-label="Sandbox source and simulated clock controls"
          className="rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs"
        >
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            {/* Source Picker */}
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="tablist"
                aria-label="Video source"
                className="inline-flex rounded-xl border border-[#E5E1D8] bg-[#F1EFE9] p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={sourceTab === 'clip'}
                  onClick={() => setSourceTab('clip')}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold sm:text-sm ${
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
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold sm:text-sm ${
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
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold sm:text-sm ${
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
                    className="min-h-[44px] rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-3.5 text-sm font-medium text-[#171C26]"
                  >
                    {DEMO_CLIPS.map((clip) => (
                      <option key={clip.id} value={clip.id}>
                        {clip.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setRunNonce((n) => n + 1)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3 text-xs font-semibold text-[#171C26] hover:bg-[#F8F7F4]"
                  >
                    <RotateCcw className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                    <span>Replay</span>
                  </button>
                </div>
              )}

              {sourceTab === 'upload' && (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-3.5 text-xs font-semibold text-[#171C26]"
                >
                  <Video className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>{uploadedFile ? uploadedFile.name : 'Choose MP4 / WebM file'}</span>
                </button>
              )}
            </div>

            {/* Simulated Clock Picker (Noon vs Midnight 2-click test!) */}
            <div className="flex flex-wrap items-center gap-2 border-t border-[#E5E1D8] pt-3 lg:border-t-0 lg:pt-0">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#525D70]">
                <Clock className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <span>Simulated clock:</span>
              </span>

              <button
                type="button"
                onClick={() => setSimTimeHHMM('12:00')}
                className={`min-h-[44px] rounded-xl border px-3 font-mono text-xs font-semibold transition-colors ${
                  simTimeHHMM === '12:00'
                    ? 'border-[#0F766E] bg-[#E6F4F1] text-[#0D5F59]'
                    : 'border-[#E5E1D8] bg-white text-[#525D70] hover:bg-[#F8F7F4]'
                }`}
              >
                12:00 Noon
              </button>

              <button
                type="button"
                onClick={() => setSimTimeHHMM('00:00')}
                className={`min-h-[44px] rounded-xl border px-3 font-mono text-xs font-semibold transition-colors ${
                  simTimeHHMM === '00:00'
                    ? 'border-[#0F766E] bg-[#171C26] text-white'
                    : 'border-[#E5E1D8] bg-white text-[#525D70] hover:bg-[#F8F7F4]'
                }`}
              >
                00:00 Midnight
              </button>

              <label htmlFor="sandbox-sim-time" className="sr-only">
                Custom simulated time
              </label>
              <input
                id="sandbox-sim-time"
                type="time"
                value={simTimeHHMM}
                onChange={(e) => setSimTimeHHMM(e.target.value || '12:00')}
                className="min-h-[44px] rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-2.5 font-mono text-xs font-semibold text-[#171C26]"
              />
            </div>
          </div>

          {sourceTab === 'clip' && (
            <p className="mt-2.5 text-xs text-[#525D70]">
              <strong className="font-semibold text-[#171C26]">{activeClip.label}:</strong>{' '}
              {activeClip.description}
            </p>
          )}
        </section>

        {toastMsg && (
          <Toast
            open
            variant="info"
            message={toastMsg}
            onDismiss={() => setToastMsg(null)}
            durationMs={5000}
          />
        )}

        {/* Main 60/40 Layout */}
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          {/* LEFT 60%: Stage + TelemetryBar */}
          <div className="space-y-4">
            <section
              aria-label="Sandbox vision stage"
              className="overflow-hidden rounded-3xl border border-slate-800 bg-[#0B111B] text-slate-100 shadow-lg"
            >
              {/* Stage Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#121A28] px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill
                    state={snapshot?.coverage.state ?? 'monitoring'}
                    fps={snapshot?.fps ?? 0}
                    dark
                    size="sm"
                  />
                  <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-teal-200">
                    Sim {simTimeHHMM}
                  </span>
                </div>

                <div
                  role="radiogroup"
                  aria-label="Camera or stick figure view"
                  className="inline-flex rounded-xl border border-slate-700 bg-[#0B111B] p-0.5"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={viewMode === 'camera'}
                    onClick={() => setViewMode('camera')}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold ${
                      viewMode === 'camera'
                        ? 'bg-[#0F766E] text-white'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Camera</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={viewMode === 'stick'}
                    onClick={() => setViewMode('stick')}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold ${
                      viewMode === 'stick'
                        ? 'bg-slate-200 text-[#0B111B]'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Stick figure</span>
                  </button>
                </div>
              </div>

              {/* Video + Canvas + Zones */}
              <div className="relative aspect-video w-full bg-[#0B111B]">
                <video
                  ref={videoRef}
                  muted
                  playsInline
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

                <ZoneOverlay zones={zones} showLabels />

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
                      onClick={() => setRunNonce((n) => n + 1)}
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
                <span>
                  Tracks: <strong className="font-mono text-white">{stickTracks.length}</strong> ·
                  Recent events:{' '}
                  <strong className="font-mono text-white">{recentEvents.length}</strong>
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleOpenZoneEditor()}
                    className="font-semibold text-teal-300 hover:underline"
                  >
                    Edit zones inline
                  </button>
                  <Link to="/hub/zones" className="text-slate-400 hover:text-white hover:underline">
                    Full zone editor →
                  </Link>
                </div>
              </div>
            </section>

            {/* TelemetryBar */}
            <TelemetryBar
              counters={counters}
              entries={traceEntries}
              strictLocal={strictLocal}
              onToggleStrictLocal={setStrictLocal}
              aiAvailability={availability ?? undefined}
            />
          </div>

          {/* RIGHT 40%: Tabbed Inspector */}
          <aside className="space-y-4">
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
                <span>Trace</span>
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
              <BehindTheScenesTrace
                entries={traceEntries}
                counters={counters}
                tz={homeTz}
              />
            )}

            {/* Tab 2: Live Alerts */}
            {rightTab === 'alerts' && (
              <section aria-label="Sandbox live alerts" className="space-y-3">
                {alerts.length === 0 ? (
                  <EmptyState
                    title="No live alerts yet"
                    description="Play the Fall or Help gesture clip, or test a doorway rule at 00:00 Midnight to see alerts appear here in real time."
                  />
                ) : (
                  alerts.map((alert) => (
                    <AlertCard
                      key={alert.id}
                      alert={alert}
                      tz={homeTz}
                      compact
                      onAcknowledge={() => setAckAlert(alert)}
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
                  Ask questions over {notes.length} seeded + live timeline notes using Firebase
                  AI Logic.
                </p>

                <div className="max-h-72 space-y-2.5 overflow-y-auto pr-1">
                  {askTurns.map((turn) => (
                    <div key={turn.id} className="space-y-1.5">
                      {turn.pending ? (
                        <div className="inline-flex items-center gap-2 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-3 py-2 text-xs text-[#525D70]">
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
                  chips={DEFAULT_ASK_CHIPS}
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
                  {RULE_EXAMPLES.map((ex) => (
                    <button
                      key={ex}
                      type="button"
                      onClick={() => setRuleText(ex)}
                      className="rounded-lg border border-[#E5E1D8] bg-[#F8F7F4] px-2.5 py-1 text-left text-[11px] font-medium text-[#525D70] hover:border-[#0F766E] hover:text-[#171C26]"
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
                    placeholder="Describe when to alert you…"
                    className="w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 p-3 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                  />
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
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] hover:bg-[#F8F7F4]"
                  >
                    <Play className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                    <span>Test doorway at {simTimeHHMM}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleTestRule(false)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#525D70] hover:bg-[#F8F7F4]"
                  >
                    <span>Test recent ({recentEvents.length})</span>
                  </button>
                </div>

                {/* Compiled preview */}
                {compiledDraft && (
                  <div className="space-y-3 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] p-3.5 text-xs">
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
                      <ul className="space-y-1 font-mono text-[11px] text-[#525D70]">
                        {compiledDraft.compiled.clauses.map((c, idx) => (
                          <li key={idx}>
                            {c.event_type} · zone={c.zone_name ?? 'any'} ·{' '}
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
                        : 'border-[#E5E1D8] bg-[#F8F7F4] text-[#525D70]'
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
                          className="rounded-lg border border-[#E5E1D8] bg-[#F8F7F4] px-2.5 py-1.5"
                        >
                          {r.compiled.human_summary || r.text}
                        </li>
                      ))}
                  </ul>
                </div>
              </section>
            )}

            <Disclaimer compact />
          </aside>
        </div>
      </main>

      {/* Inline Zone Editor Modal */}
      {zoneModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#171C26]/60 p-4 backdrop-blur-xs"
          onClick={() => setZoneModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Edit sandbox zones"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-3xl border border-[#E5E1D8] bg-[#F8F7F4] p-5 shadow-2xl sm:p-6"
          >
            <div className="mb-2 flex justify-end">
              <button
                type="button"
                aria-label="Close zone editor"
                onClick={() => setZoneModalOpen(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#525D70] hover:bg-[#E5E1D8]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <ZoneEditor
              embedded
              homeId="sandbox-home"
              initialZones={zones}
              snapshotUrl={zoneSnapshotUrl}
              onSave={(nextZones) => {
                setZones(nextZones);
                setZoneModalOpen(false);
                setToastMsg(`Saved ${nextZones.length} room zone(s) in sandbox.`);
              }}
              onCancel={() => setZoneModalOpen(false)}
            />
          </div>
        </div>
      )}

      {/* AckSheet for sandbox alerts */}
      {ackAlert && (
        <AckSheet
          open
          alert={ackAlert}
          currentUid={LOCAL_DEMO_UID}
          tz={homeTz}
          saving={ackSaving}
          onSave={handleAckSave}
          onClose={() => setAckAlert(null)}
        />
      )}
    </div>
  );
}

export default TryPage;
