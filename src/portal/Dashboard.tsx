import { createPeopleStore } from '@/people/store';
import { usePeopleState } from '@/people/usePeople';
import { PeoplePanel } from '@/people/PeoplePanel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Bell,
  Camera,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cpu,
  EyeOff,
  FileText,
  Loader2,
  MapPin,
  MessageCircleQuestion,
  ShieldCheck,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';
import type { AiReadiness, AlertDoc, InferenceRoute } from '@contract/types';
import type { SummaryOutput } from '@/types/app';
import { COPY } from '@/alerts/copy';
import { timestampToMs, type WithId } from '@/data/repos';
import { summarizeDay } from '@/timeline/ask';
import {
  formatHomeTime,
  getHomeDateParts,
  homeWallClockToEpochMs,
} from '@/timeline/timeParse';
import {
  AckSheet,
  AlertCard,
  RouteBadge,
  StatusPill,
  Toast,
  type AckSheetSavePayload,
  type ToastVariant,
} from '@/ui';
import { formatRelativeAge, usePortalSession } from './usePortalSession';

const AI_READINESS_LABEL: Record<AiReadiness, string> = {
  ready: 'Ready',
  downloading: 'Downloading',
  unavailable: 'Unavailable',
};

const CAMERA_LABEL: Record<'ok' | 'offline' | 'paused', string> = {
  ok: 'Connected',
  offline: 'Offline',
  paused: 'Paused',
};

interface SummarySheetState {
  open: boolean;
  loading: boolean;
  data: SummaryOutput | null;
  route: InferenceRoute | null;
  latencyMs: number;
  error: string | null;
}

export function Dashboard() {
  const navigate = useNavigate();
  const {
    homeId,
    routeHomeId,
    isDemo,
    members,
    home,
    alerts,
    openAlerts,
    notes,
    rollups,
    hubStatus,
    hubOffline,
    effectiveHubState,
    privacyUntilMs,
    privacyActive,
    privacyPending,
    currentUid,
    displayName,
    repos,
    router,
    tz,
    loading,
    nowEpochMs,
    triggerPrivacy,
  } = usePortalSession();

  const peopleStore=useMemo(()=>createPeopleStore(homeId,isDemo),[homeId,isDemo]);
  const peopleState=usePeopleState(peopleStore);
  const [privacyMenuOpen, setPrivacyMenuOpen] = useState(false);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const privacyTriggerRef = useRef<HTMLButtonElement>(null);
  const privacyMenuRef = useRef<HTMLDivElement | null>(null);

  const [ackTarget, setAckTarget] = useState<WithId<AlertDoc> | null>(null);
  const [ackSaving, setAckSaving] = useState(false);

  const [toast, setToast] = useState<{
    open: boolean;
    message: string;
    variant: ToastVariant;
  }>({ open: false, message: '', variant: 'info' });

  const [summarySheet, setSummarySheet] = useState<SummarySheetState>({
    open: false,
    loading: false,
    data: null,
    route: null,
    latencyMs: 0,
    error: null,
  });

  // Close privacy menu on outside click or Escape
  useEffect(() => {
    if (!privacyMenuOpen) return;
    privacyMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const onPointer = (e: PointerEvent) => {
      if (privacyMenuRef.current && !privacyMenuRef.current.contains(e.target as Node)) {
        setPrivacyMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPrivacyMenuOpen(false);
        privacyTriggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [privacyMenuOpen]);

  // Close summary modal on Escape
  useEffect(() => {
    if (!summarySheet.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSummarySheet((prev) => ({ ...prev, open: false }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [summarySheet.open]);

  // Today bounds in home timezone
  const { todayNotes, todayAlerts, lastSeenNote, latestNote, handledAlerts } = useMemo(() => {
    const p = getHomeDateParts(nowEpochMs, tz);
    const startOfToday = homeWallClockToEpochMs(p.year, p.month, p.day, 0, 0, 0, tz);
    const endOfToday = homeWallClockToEpochMs(p.year, p.month, p.day, 23, 59, 59, tz, 999);

    const tNotes = notes.filter(
      (n) => n.detectedAt >= startOfToday && n.detectedAt <= endOfToday,
    );
    const tAlerts = alerts.filter(
      (a) => a.detectedAt >= startOfToday && a.detectedAt <= endOfToday,
    );

    const sortedNotes = [...notes].sort((a, b) => b.untilAt - a.untilAt);
    const latest = sortedNotes[0] ?? null;
    const lastSeen =
      sortedNotes.find((n) => n.activity.toLowerCase() !== 'no one in view') ?? latest;

    const handled = alerts.filter((a) => a.status !== 'open');

    return {
      todayNotes: tNotes,
      todayAlerts: tAlerts,
      lastSeenNote: lastSeen,
      latestNote: latest,
      handledAlerts: handled,
    };
  }, [notes, alerts, nowEpochMs, tz]);

  const lastBeatMs = timestampToMs(hubStatus?.lastBeatAt);
  const lastBeatLabel = formatRelativeAge(lastBeatMs, nowEpochMs);
  const offlineSinceTime = lastBeatMs ? formatHomeTime(lastBeatMs, tz) : 'earlier';
  const privacyUntilLabel =
    privacyUntilMs !== null ? formatHomeTime(privacyUntilMs, tz) : undefined;

  const lastSeenTime = lastSeenNote ? formatHomeTime(lastSeenNote.untilAt, tz) : 'earlier';
  const lastSeenZone = lastSeenNote?.zone
    ? lastSeenNote.zone.replace(/_/g, ' ')
    : 'living area';

  const handleSelectPrivacy = async (minutes: 0 | 15 | 30 | 60) => {
    setPrivacyMenuOpen(false);
    setPrivacyBusy(true);
    try {
      const res = await triggerPrivacy(minutes);
      if (res.pending) {
        setToast({
          open: true,
          variant: 'warning',
          message: 'Pending: home computer is offline.',
        });
      } else if (minutes === 0) {
        setToast({
          open: true,
          variant: 'success',
          message: 'Privacy mode ended. Normal monitoring resumed.',
        });
      } else {
        setToast({
          open: true,
          variant: 'info',
          message: `Privacy mode requested for ${minutes} minutes.`,
        });
      }
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not send privacy command. Please try again.',
      });
    } finally {
      setPrivacyBusy(false);
    }
  };

  const handleAckSave = async (payload: AckSheetSavePayload) => {
    if (!ackTarget) return;
    setAckSaving(true);
    try {
      const res = await repos.alerts.acknowledge(
        homeId,
        ackTarget.id,
        currentUid,
        displayName,
        payload.outcome,
        payload.note || undefined,
      );
      setAckTarget(null);
      if (res.alreadyAcked) {
        const timeStr = res.ackAtMs ? formatHomeTime(res.ackAtMs, tz) : 'earlier';
        setToast({
          open: true,
          variant: 'info',
          message: COPY.alreadyHandled(res.ackByName || 'another caregiver', timeStr),
        });
      } else {
        setToast({
          open: true,
          variant: 'success',
          message: 'Alert acknowledged and family notified.',
        });
      }
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not save acknowledgement. Please try again.',
      });
    } finally {
      setAckSaving(false);
    }
  };

  const handleAlsoSeen = async () => {
    if (!ackTarget) return;
    setAckSaving(true);
    try {
      await repos.alerts.acknowledge(homeId, ackTarget.id, currentUid, displayName);
      setAckTarget(null);
      setToast({
        open: true,
        variant: 'info',
        message: 'Marked as seen.',
      });
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not update seen status.',
      });
    } finally {
      setAckSaving(false);
    }
  };

  const handleSummarizeToday = async () => {
    setSummarySheet({
      open: true,
      loading: true,
      data: null,
      route: null,
      latencyMs: 0,
      error: null,
    });

    try {
      const res = await summarizeDay({
        notes,
        rollups,
        alerts: todayAlerts.length > 0 ? todayAlerts : alerts,
        tz,
        origin: 'caregiver_device',
        askText: (task, input) => router.askText(task, input),
      });

      // If fallback summary returned empty bullets while notes exist, enrich kindly from rollups/notes
      const enrichedData: SummaryOutput =
        res.value.bullets.length > 0
          ? res.value
          : {
              ...res.value,
              bullets:
                rollups.length > 0
                  ? rollups.slice(-4).map((r) => `${formatHomeTime(r.hourStart, tz)} — ${r.text}`)
                  : todayNotes
                      .slice(-4)
                      .map((n) => `${formatHomeTime(n.detectedAt, tz)} — ${n.summary}`),
            };

      setSummarySheet({
        open: true,
        loading: false,
        data: enrichedData,
        route: res.route,
        latencyMs: res.latencyMs,
        error: null,
      });
    } catch {
      setSummarySheet({
        open: true,
        loading: false,
        data: null,
        route: null,
        latencyMs: 0,
        error: 'Could not build today’s summary right now. Please try again.',
      });
    }
  };

  if (loading && !home) {
    return (
      <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-sm text-[#525D70]">
        <Loader2 className="h-6 w-6 text-[#0F766E] motion-safe:animate-spin" aria-hidden="true" />
        <span>Loading home dashboard…</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page heading + Quick Actions */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="page-title text-[#171C26]">
            Dashboard
          </h1>
        </div>

        {/* Quick Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Privacy Mode Dropdown */}
          <div className="relative" ref={privacyMenuRef}>
            <button
              type="button"
              disabled={privacyBusy}
              ref={privacyTriggerRef}
              aria-haspopup="menu"
              aria-expanded={privacyMenuOpen}
              onClick={() => setPrivacyMenuOpen((v) => !v)}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 text-sm font-semibold transition-colors ${
                privacyActive
                  ? 'border-slate-400 bg-slate-100 text-slate-900 hover:bg-slate-200'
                  : 'border-[#E5E1D8] bg-white text-[#171C26] hover:bg-[#F1EFE9]'
              }`}
            >
              <EyeOff className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
              <span>Privacy mode</span>
              <ChevronDown className="h-4 w-4 shrink-0 opacity-75" aria-hidden="true" />
            </button>

            {privacyMenuOpen && (
              <div
                role="menu"
                aria-label="Privacy mode duration"
                onKeyDown={(event) => {
                  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
                  const index = items.indexOf(document.activeElement as HTMLButtonElement);
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    const next = event.key === 'ArrowDown' ? index + 1 : (index < 0 ? items.length - 1 : index - 1);
                    items[(next + items.length) % items.length]?.focus();
                  }
                }}
                className="absolute left-0 z-30 mt-2 w-60 max-w-[calc(100vw-2rem)] rounded-2xl border border-[#E5E1D8] bg-white p-1.5 shadow-lg sm:left-auto sm:right-0"
              >
                <p className="px-3 py-1.5 text-[11px] font-medium text-[#525D70]">
                  Hide video. Safety alerts stay on.
                </p>
                {([15, 30, 60] as const).map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    role="menuitem"
                    onClick={() => void handleSelectPrivacy(mins)}
                    className="flex min-h-11 w-full items-center justify-between rounded-xl px-3 text-left text-sm font-medium text-[#171C26] transition-colors hover:bg-[#E6F4F1]/60"
                  >
                    <span>{mins} min</span>
                    <span className="text-xs text-[#525D70]">Pause video</span>
                  </button>
                ))}
                {privacyActive && (
                  <>
                    <div className="my-1 border-t border-[#E5E1D8]" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => void handleSelectPrivacy(0)}
                      className="flex min-h-11 w-full items-center justify-between rounded-xl px-3 text-left text-sm font-semibold text-[#0F766E] transition-colors hover:bg-[#E6F4F1]"
                    >
                      <span>End now</span>
                      <span className="text-xs">Resume video</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Summarise today */}
          <button
            type="button"
            onClick={() => void handleSummarizeToday()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-white px-3.5 text-sm font-semibold text-[#171C26] transition-colors hover:border-[#0F766E]/40 hover:bg-[#E6F4F1]/50"
          >
            <Sparkles className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <span>Summarise today</span>
          </button>

          {/* Ask */}
          <button
            type="button"
            onClick={() => navigate(`/home/${routeHomeId}/timeline?focusAsk=1`)}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-5 text-sm font-semibold transition-colors ${
              openAlerts.length > 0
                ? 'border border-[#E5E1D8] bg-white text-[#0F766E] hover:bg-[#E6F4F1]'
                : 'bg-[#0F766E] text-white hover:bg-[#0D5F59]'
            }`}
          >
            <MessageCircleQuestion className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Ask</span>
          </button>
        </div>
      </div>

      {/* Toast notification */}
      <Toast
        open={toast.open}
        message={toast.message}
        variant={toast.variant}
        durationMs={5000}
        onDismiss={() => setToast((t) => ({ ...t, open: false }))}
      />

      {/* Open Alerts Section */}
      <section aria-label="Open alerts" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="section-title text-[#171C26]">
            Open alerts
          </h2>
          {openAlerts.length > 0 && (
            <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-900">
              {openAlerts.length} open
            </span>
          )}
        </div>

        {openAlerts.length === 0 ? (
          <div className="flex items-start gap-3 rounded-2xl border border-[#E5E1D8] bg-white p-4 sm:p-5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700">
              <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
            </span>
            <div>
              <p className="text-sm font-semibold text-[#171C26]">No open alerts</p>
              <p className="mt-0.5 text-sm text-[#525D70]">
                {lastSeenNote ? `No alerts today. Last seen ${lastSeenTime} in the ${lastSeenZone}.` : 'No recent activity recorded.'}
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {openAlerts.map((alert) => (
              <AlertCard
                key={alert.id}
                alert={alert}
                tz={tz}
                onAcknowledge={() => setAckTarget(alert)}
                onDetails={() => navigate(`/home/${routeHomeId}/alerts/${alert.id}`)}
              />
            ))}
          </div>
        )}
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        {/* Today at a glance */}
        <section aria-label="Today at a glance" className="space-y-3">
          <h2 className="section-title text-[#171C26]">
            Today at a glance
          </h2>

          <div className="grid grid-cols-2 gap-x-5 gap-y-4 rounded-2xl border border-[#E5E1D8] bg-white p-4 sm:p-5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>Last seen</span>
              </div>
              <p className="mt-2 font-mono text-lg font-bold text-[#171C26]">
                {lastSeenNote ? lastSeenTime : '—'}
              </p>
              <p className="mt-0.5 text-xs text-[#525D70]">
                {lastSeenNote ? `In the ${lastSeenZone}` : 'No activity yet today'}
              </p>
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                <Activity className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>Last activity</span>
              </div>
              <p className="mt-2 text-sm font-semibold text-[#171C26]">
                {latestNote ? latestNote.activity : 'Waiting for notes'}
              </p>
              <p className="mt-1 text-xs capitalize text-[#525D70]">
                {latestNote
                  ? `Posture: ${latestNote.posture}`
                  : 'Notes update as activity changes'}
              </p>
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                <FileText className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>Notes today</span>
              </div>
              <p className="mt-2 font-mono text-lg font-bold text-[#171C26]">
                {todayNotes.length}
              </p>
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                <Bell className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>Alerts today</span>
              </div>
              <p className="mt-2 font-mono text-lg font-bold text-[#171C26]">
                {openAlerts.length} open · {handledAlerts.length} handled
              </p>
              <p className="mt-0.5 text-xs text-[#525D70]">
                {todayAlerts.length} logged today
              </p>
            </div>
          </div>
        </section>

        {/* Home Hub Status Card */}
        <section
          aria-label="Home computer status"
          className={`self-start rounded-2xl border bg-white p-4 sm:p-5 ${
            hubOffline ? 'border-rose-300 ring-1 ring-rose-200' : 'border-[#E5E1D8]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="section-title text-[#171C26]">
                Home computer
              </h2>
              <StatusPill
                state={effectiveHubState}
                privacyUntilLabel={privacyUntilLabel}
                fps={hubOffline ? undefined : hubStatus?.fps}
                size="sm"
              />
            </div>

            <span className="inline-flex items-center gap-1.5 text-xs text-[#525D70]">
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Last heartbeat: {lastBeatLabel}</span>
            </span>
          </div>

          {/* Offline warning banner */}
          {hubOffline && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-3 text-sm font-medium text-rose-950"
            >
              <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-rose-700" aria-hidden="true" />
              <span>{COPY.hubOffline(offlineSinceTime)}</span>
            </div>
          )}

          {/* Active privacy banner */}
          {privacyActive && privacyUntilLabel && (
            <div
              role="status"
              className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-300 bg-slate-100 px-3.5 py-2.5 text-sm text-slate-900"
            >
              <span className="flex items-center gap-2 font-medium">
                <EyeOff className="h-4 w-4 shrink-0 text-slate-700" aria-hidden="true" />
                <span>{COPY.privacyOn(privacyUntilLabel)}</span>
              </span>
              <button
                type="button"
                onClick={() => void handleSelectPrivacy(0)}
                className="inline-flex min-h-11 items-center rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-[#171C26] hover:bg-slate-50"
              >
                End now
              </button>
            </div>
          )}

          {/* Pending privacy command when Hub is offline (CONTRACT §9) */}
          {privacyPending && (
            <div
              role="status"
              className="mt-3 flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-950"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <span>Pending: home computer is offline</span>
            </div>
          )}

          {/* Metrics grid */}
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-[#E5E1D8] pt-4">
            <div className="min-w-0">
              <dt className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                <Camera className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>Camera</span>
              </dt>
              <dd className="mt-1 text-sm font-semibold text-[#171C26]">
                {hubOffline
                  ? 'Unavailable'
                  : hubStatus
                    ? CAMERA_LABEL[hubStatus.camera]
                    : 'Not paired'}
              </dd>
            </div>

            <div className="min-w-0">
              <dt className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                <Cpu className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>On-device AI</span>
              </dt>
              <dd className="mt-1 text-xs font-semibold text-[#171C26]">
                {hubStatus ? (
                  <span>
                    Text: {AI_READINESS_LABEL[hubStatus.ai.text]} · Image:{' '}
                    {AI_READINESS_LABEL[hubStatus.ai.image]}
                  </span>
                ) : (
                  'Waiting for Hub'
                )}
              </dd>
            </div>

            <div className="min-w-0">
              <dt className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                <Activity className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>Tracking speed</span>
              </dt>
              <dd className="mt-1 font-mono text-sm font-semibold text-[#171C26]">
                {!hubOffline && hubStatus ? `${Math.round(hubStatus.fps)} fps` : '—'}
              </dd>
            </div>

            <div className="min-w-0">
              <dt className="flex items-center gap-1.5 text-xs font-medium text-[#525D70]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>Video privacy</span>
              </dt>
              <dd className="mt-1 text-sm font-semibold text-[#0D5F59]">Stays local</dd>
            </div>
          </dl>
        </section>

      </div>

      {/* Handled / Recent Alerts */}
      {handledAlerts.length > 0 && (
        <section aria-label="Recent handled alerts" className="space-y-3">
          <h2 className="section-title text-[#171C26]">
            Recent handled alerts
          </h2>
          <div className="space-y-3">
            {handledAlerts.slice(0, 5).map((alert) => (
              <AlertCard
                key={alert.id}
                alert={alert}
                tz={tz}
                compact
                onDetails={() => navigate(`/home/${routeHomeId}/alerts/${alert.id}`)}
              />
            ))}
          </div>
        </section>
      )}

      {/* Acknowledge Sheet */}
      {ackTarget && (
        <AckSheet
          open
          alert={ackTarget}
          currentUid={currentUid}
          tz={tz}
          saving={ackSaving}
          onSave={handleAckSave}
          onAlsoSeen={handleAlsoSeen}
          onClose={() => {
            if (!ackSaving) setAckTarget(null);
          }}
        />
      )}

      {/* Summarise Today Slide-Over / Modal Sheet */}
      {summarySheet.open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#171C26]/50 p-3 backdrop-blur-[2px] sm:items-center sm:p-4"
          onClick={() => setSummarySheet((s) => ({ ...s, open: false }))}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Daily summary"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-[#E5E1D8] bg-white p-5 text-[#171C26] shadow-xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="section-title text-[#171C26]">
                  Today&apos;s summary
                </h2>
                <p className="mt-0.5 text-xs text-[#525D70]">
                  Based only on text activity notes and alerts logged today.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close summary"
                onClick={() => setSummarySheet((s) => ({ ...s, open: false }))}
                className="inline-flex min-h-11 min-w-[44px] items-center justify-center rounded-xl text-[#525D70] hover:bg-[#F1EFE9] hover:text-[#171C26]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4">
              {summarySheet.loading ? (
                <div className="flex flex-col items-center justify-center gap-3 py-10 text-sm text-[#525D70]">
                  <Loader2
                    className="h-6 w-6 text-[#0F766E] motion-safe:animate-spin"
                    aria-hidden="true"
                  />
                  <span>Summarising today&apos;s timeline…</span>
                </div>
              ) : summarySheet.error ? (
                <p className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-900">
                  {summarySheet.error}
                </p>
              ) : summarySheet.data ? (
                <div className="space-y-4">
                  <p className="text-base font-semibold leading-snug text-[#171C26]">
                    {summarySheet.data.headline}
                  </p>

                  {summarySheet.data.bullets.length > 0 && (
                    <ul className="space-y-2 text-sm text-[#171C26]">
                      {summarySheet.data.bullets.map((b, idx) => (
                        <li key={idx} className="flex items-start gap-2">
                          <span
                            className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#0F766E]"
                            aria-hidden="true"
                          />
                          <span className="leading-relaxed">{b}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {summarySheet.data.concerns.length > 0 && (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5">
                      <p className="text-xs font-semibold uppercase tracking-wider text-amber-950">
                        Things to note
                      </p>
                      <ul className="mt-1.5 space-y-1 text-sm text-amber-950">
                        {summarySheet.data.concerns.map((c, idx) => (
                          <li key={idx}>• {c}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {summarySheet.route && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E1D8] pt-3">
                      <RouteBadge route={summarySheet.route} />
                      <span className="font-mono text-xs text-[#525D70]">
                        {(summarySheet.latencyMs / 1000).toFixed(1)} s
                      </span>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
      <PeoplePanel state={peopleState} store={peopleStore} local={isDemo} canManage={members.some(m=>m.id===currentUid&&m.role!=="hub")}/>
    </div>
  );
}

export default Dashboard;
