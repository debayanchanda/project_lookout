import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCheck,
  CheckCircle2,
  CircleDot,
  Clock,
  ImageOff,
  Info,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import type { AckOutcome, AlertDoc, AlertStatus, Severity } from '@contract/types';
import type { AiLogEntry } from '@/types/app';
import { COPY, DECISION_LABELS } from '@/alerts/copy';
import { timestampToMs, type WithId } from '@/data/repos';
import { formatHomeTime } from '@/timeline/timeParse';
import {
  AckSheet,
  BehindTheScenesTrace,
  EscalationTimeline,
  Toast,
  type AckSheetSavePayload,
  type ToastVariant,
} from '@/ui';
import { usePortalSession } from './usePortalSession';

const SEVERITY_STYLE: Record<
  Severity,
  { label: string; Icon: typeof AlertOctagon; cls: string }
> = {
  urgent: {
    label: 'Urgent',
    Icon: AlertOctagon,
    cls: 'border-rose-300 bg-rose-50 text-rose-900',
  },
  check_in: {
    label: 'Check-in',
    Icon: AlertTriangle,
    cls: 'border-amber-300 bg-amber-50 text-amber-950',
  },
  info: {
    label: 'Info',
    Icon: Info,
    cls: 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]',
  },
};

const STATUS_STYLE: Record<
  AlertStatus,
  { label: string; Icon: typeof CircleDot; cls: string }
> = {
  open: {
    label: 'Open',
    Icon: CircleDot,
    cls: 'border-rose-200 bg-rose-50 text-rose-900',
  },
  acknowledged: {
    label: 'Acknowledged',
    Icon: CheckCircle2,
    cls: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  },
  resolved: {
    label: 'Resolved',
    Icon: CheckCheck,
    cls: 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]',
  },
  auto_resolved: {
    label: 'Auto-resolved',
    Icon: ShieldCheck,
    cls: 'border-slate-300 bg-slate-100 text-slate-800',
  },
  unanswered: {
    label: 'Unanswered',
    Icon: AlertCircle,
    cls: 'border-amber-300 bg-amber-50 text-amber-950',
  },
};

const OUTCOME_LABEL: Record<AckOutcome, string> = {
  real: 'Real',
  false_alarm: 'False alarm',
  other: 'Other',
};

function formatCaregiverLocalTime(epochMs: number): string {
  try {
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    return `${formatHomeTime(epochMs, localTz)} (${localTz})`;
  } catch {
    return '';
  }
}

export function AlertDetail() {
  const { alertId } = useParams<{ alertId: string }>();
  const {
    homeId,
    routeHomeId,
    alerts,
    currentUid,
    displayName,
    hubStatus,
    hubOffline,
    repos,
    tz,
    loading: sessionLoading,
  } = usePortalSession();

  const liveAlert = useMemo(
    () => alerts.find((a) => a.id === alertId) ?? null,
    [alerts, alertId],
  );
  const [fetchedAlert, setFetchedAlert] = useState<WithId<AlertDoc> | null>(null);
  const [fetchingAlert, setFetchingAlert] = useState(false);

  const alert = liveAlert ?? fetchedAlert;

  // Fallback direct fetch if alert is older than the 50-item live listener window
  useEffect(() => {
    if (liveAlert || !alertId || sessionLoading) return;
    let active = true;
    setFetchingAlert(true);
    void repos.alerts
      .get(homeId, alertId)
      .then((doc) => {
        if (active) setFetchedAlert(doc);
      })
      .finally(() => {
        if (active) setFetchingAlert(false);
      });
    return () => {
      active = false;
    };
  }, [liveAlert, alertId, homeId, repos, sessionLoading]);

  // Alert image loading (24h Storage retention; 404 is normal per CONTRACT §8)
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageUnavailable, setImageUnavailable] = useState(false);

  useEffect(() => {
    if (!alert || !alert.hasImage) {
      setImageUrl(null);
      setImageLoading(false);
      setImageUnavailable(false);
      return;
    }

    let active = true;
    let createdBlobUrl: string | null = null;
    setImageLoading(true);
    setImageUnavailable(false);

    void repos.storage
      .getAlertImageUrl(homeId, alert.id)
      .then((url) => {
        if (!active) {
          if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
          return;
        }
        if (url) {
          if (url.startsWith('blob:')) createdBlobUrl = url;
          setImageUrl(url);
        } else {
          setImageUrl(null);
          setImageUnavailable(true);
        }
      })
      .catch(() => {
        if (active) {
          setImageUrl(null);
          setImageUnavailable(true);
        }
      })
      .finally(() => {
        if (active) setImageLoading(false);
      });

    return () => {
      active = false;
      if (createdBlobUrl) URL.revokeObjectURL(createdBlobUrl);
    };
  }, [alert?.id, alert?.hasImage, homeId, repos]);

  const [ackOpen, setAckOpen] = useState(false);
  const [ackSaving, setAckSaving] = useState(false);
  const [toast, setToast] = useState<{
    open: boolean;
    message: string;
    variant: ToastVariant;
  }>({ open: false, message: '', variant: 'info' });

  const traceEntries: AiLogEntry[] = useMemo(() => {
    const steps = alert?.route?.steps ?? [];
    return steps.map((step, index) => ({
      ...step,
      id: `${alert?.id ?? 'alert'}-step-${index}`,
      ok: step.route !== 'blocked',
    }));
  }, [alert]);

  const handleAckSave = async (payload: AckSheetSavePayload) => {
    if (!alert) return;
    setAckSaving(true);
    try {
      const res = await repos.alerts.acknowledge(
        homeId,
        alert.id,
        currentUid,
        displayName,
        payload.outcome,
        payload.note || undefined,
      );
      setAckOpen(false);
      if (res.alreadyAcked) {
        const ackStr = res.ackAtMs ? formatHomeTime(res.ackAtMs, tz) : 'earlier';
        setToast({
          open: true,
          variant: 'info',
          message: COPY.alreadyHandled(res.ackByName || 'another caregiver', ackStr),
        });
      } else {
        setToast({
          open: true,
          variant: 'success',
          message: 'Acknowledgement saved.',
        });
      }
      if (!liveAlert) {
        const refreshed = await repos.alerts.get(homeId, alert.id);
        if (refreshed) setFetchedAlert(refreshed);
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
    if (!alert) return;
    setAckSaving(true);
    try {
      await repos.alerts.acknowledge(homeId, alert.id, currentUid, displayName);
      setAckOpen(false);
      setToast({ open: true, variant: 'info', message: 'Marked as also seen.' });
    } catch {
      setToast({ open: true, variant: 'error', message: 'Could not update seen status.' });
    } finally {
      setAckSaving(false);
    }
  };

  if (sessionLoading || fetchingAlert) {
    return (
      <div className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-sm text-[#525D70]">
        <Loader2 className="h-6 w-6 text-[#0F766E] motion-safe:animate-spin" aria-hidden="true" />
        <span>Loading alert details…</span>
      </div>
    );
  }

  if (!alert) {
    return (
      <div className="space-y-4">
        <Link
          to={`/home/${routeHomeId}`}
          className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-medium text-[#525D70] hover:text-[#171C26]"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Back to dashboard</span>
        </Link>
        <div className="rounded-2xl border border-[#E5E1D8] bg-white p-6 text-center">
          <p className="text-base font-semibold text-[#171C26]">Alert not found</p>
          <p className="mt-1 text-sm text-[#525D70]">
            This alert may have been removed or belongs to a different home.
          </p>
        </div>
      </div>
    );
  }

  const sev = SEVERITY_STYLE[alert.severity];
  const SevIcon = sev.Icon;
  const st = STATUS_STYLE[alert.status];
  const StatusIcon = st.Icon;

  const detectedHomeTime = formatHomeTime(alert.detectedAt, tz);
  const localHoverTime = formatCaregiverLocalTime(alert.detectedAt);
  const decisionLabel = alert.decision ? DECISION_LABELS[alert.decision] : null;
  const ackTimeMs = timestampToMs(alert.ackAt);
  const ackTimeLabel = ackTimeMs ? formatHomeTime(ackTimeMs, tz) : detectedHomeTime;

  return (
    <div className="space-y-6">
      <div>
        <Link
          to={`/home/${routeHomeId}`}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-1 text-sm font-medium text-[#525D70] transition-colors hover:text-[#171C26]"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Back to dashboard</span>
        </Link>
      </div>

      <Toast
        open={toast.open}
        message={toast.message}
        variant={toast.variant}
        durationMs={5000}
        onDismiss={() => setToast((t) => ({ ...t, open: false }))}
      />

      {/* Alert Header Card */}
      <section className="rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${sev.cls}`}
            >
              <SevIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{sev.label}</span>
            </span>

            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${st.cls}`}
            >
              <StatusIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{st.label}</span>
            </span>
          </div>

          <time
            dateTime={new Date(alert.detectedAt).toISOString()}
            title={localHoverTime ? `Your local time: ${localHoverTime}` : undefined}
            className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[#525D70]"
          >
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{detectedHomeTime} home time</span>
          </time>
        </div>

        <h1 className="mt-3 text-xl font-bold tracking-tight text-[#171C26] sm:text-2xl">
          {alert.title}
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-[#525D70]">
          {alert.contextLine}
        </p>

        {decisionLabel && (
          <div className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-3 py-1.5 text-xs font-medium text-[#171C26]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <span>{decisionLabel}</span>
          </div>
        )}

        {/* Sent late warning */}
        {alert.sentLate && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-sm font-medium text-amber-950"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
            <span>
              Sent late (Hub was offline). Detected at {detectedHomeTime} home time and synced
              when the home computer reconnected.
            </span>
          </div>
        )}

        {/* Resolved reason */}
        {alert.resolvedReason && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-[#99D5C9] bg-[#E6F4F1]/60 px-3.5 py-2.5 text-sm font-medium text-[#0D5F59]">
            <CheckCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{alert.resolvedReason}</span>
          </div>
        )}

        {/* Ack state + primary action button */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#E5E1D8] pt-4">
          {alert.ackByName ? (
            <div className="space-y-1 text-sm">
              <p className="flex items-center gap-1.5 font-semibold text-emerald-900">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                <span>
                  Acknowledged by {alert.ackByName} at {ackTimeLabel}
                </span>
              </p>
              {(alert.ackOutcome || alert.ackNote) && (
                <p className="text-xs text-[#525D70]">
                  {alert.ackOutcome && (
                    <span className="mr-2 inline-block rounded-md border border-[#E5E1D8] bg-[#F8F7F4] px-2 py-0.5 font-semibold text-[#171C26]">
                      {OUTCOME_LABEL[alert.ackOutcome]}
                    </span>
                  )}
                  {alert.ackNote && <span>{alert.ackNote}</span>}
                </p>
              )}
              {alert.alsoSeenBy && alert.alsoSeenBy.length > 0 && (
                <p className="text-xs text-[#525D70]">
                  Also seen by:{' '}
                  {alert.alsoSeenBy
                    .map((entry) => `${entry.name} (${formatHomeTime(entry.at, tz)})`)
                    .join(', ')}
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-[#525D70]">
              Not yet acknowledged. Acknowledging stops repeat alerts to other contacts.
            </p>
          )}

          <button
            type="button"
            onClick={() => setAckOpen(true)}
            className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-5 text-sm font-semibold transition-colors ${
              alert.status === 'open'
                ? 'bg-[#0F766E] text-white hover:bg-[#0D5F59]'
                : 'border border-[#E5E1D8] bg-[#F8F7F4] text-[#171C26] hover:bg-[#F1EFE9]'
            }`}
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {alert.status === 'open'
                ? 'Acknowledge'
                : alert.ackBy === currentUid
                  ? 'Update acknowledgement'
                  : 'View / Also seen'}
            </span>
          </button>
        </div>
      </section>

      <section className="rounded-2xl bg-[#e5eee7] p-5"><h2 className="text-lg font-semibold">What happens next?</h2><p className="mt-2 text-sm text-slate-600">Check on the person directly, acknowledge who is responding, then record the outcome. Acknowledgement stops repeat escalation; it does not confirm recovery.</p><Link to={"/home/"+routeHomeId+"/timeline?focusAsk=1"} className="mt-4 inline-flex rounded-lg bg-[#302544] px-4 py-3 text-sm font-semibold text-white">Continue to timeline &amp; Ask →</Link><p className="mt-4 text-sm">Latest hub status: {hubOffline ? "Offline — current condition unknown" : hubStatus?.state ?? "Not available"}</p><p className="mt-2 text-xs text-slate-500">The snapshot below is from the incident. Remote video replay and live camera viewing are not available in this portal.</p></section>
      {/* Alert Snapshot Image Section */}
      <section
        aria-label="Alert photo"
        className="rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs"
      >
        <h2 className="text-base font-semibold tracking-tight text-[#171C26]">
          Alert snapshot
        </h2>
        <div className="mt-3">
          {!alert.hasImage ? (
            <div className="flex items-center gap-3 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-4 py-5 text-sm text-[#525D70]">
              <ImageOff className="h-5 w-5 shrink-0 text-[#525D70]" aria-hidden="true" />
              <span>No image (photos to phones are off)</span>
            </div>
          ) : imageLoading ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] py-10 text-sm text-[#525D70]">
              <Loader2 className="h-4 w-4 text-[#0F766E] motion-safe:animate-spin" aria-hidden="true" />
              <span>Loading encrypted snapshot…</span>
            </div>
          ) : imageUrl ? (
            <div className="space-y-2">
              <img
                src={imageUrl}
                alt={`Alert snapshot for ${alert.title} at ${detectedHomeTime}`}
                className="max-h-80 w-full rounded-xl border border-[#E5E1D8] object-contain bg-[#0B111B]"
              />
              <p className="text-xs text-[#525D70]">
                Private to home members · automatically deleted after 24 hours.
              </p>
            </div>
          ) : (
            <div className="flex items-center gap-3 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-4 py-5 text-sm text-[#525D70]">
              <ImageOff className="h-5 w-5 shrink-0 text-[#525D70]" aria-hidden="true" />
              <span>
                {imageUnavailable
                  ? 'Image expired (24 h retention) or unavailable'
                  : 'Image expired (24 h retention) or unavailable'}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* How it was decided */}
      <section aria-label="How it was decided" className="space-y-2.5">
        <h2 className="text-base font-semibold tracking-tight text-[#171C26]">
          How it was decided
        </h2>
        <BehindTheScenesTrace
          entries={traceEntries}
          tz={tz}
          emptyMessage="Detected directly by local movement tracking on the home computer (pose only)."
        />
      </section>

      {/* Escalation history */}
      <section aria-label="Escalation history" className="space-y-3">
        <h2 className="text-base font-semibold tracking-tight text-[#171C26]">
          Escalation history
        </h2>

        <EscalationTimeline
          level={alert.escalationLevel}
          acknowledged={alert.status !== 'open'}
          acknowledgedBy={alert.ackByName}
        />

        {(alert.notifiedAt && alert.notifiedAt.length > 0) ||
        (alert.notifyErrors && alert.notifyErrors.length > 0) ? (
          <div className="rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs space-y-3">
            {alert.notifiedAt && alert.notifiedAt.length > 0 && (
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[#525D70]">
                  Notifications sent
                </p>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {alert.notifiedAt.map((ts, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 rounded-full border border-[#E5E1D8] bg-[#F8F7F4] px-2.5 py-0.5 font-mono text-xs text-[#171C26]"
                    >
                      <Clock className="h-3 w-3 shrink-0 text-[#0F766E]" aria-hidden="true" />
                      <span>{formatHomeTime(ts, tz)}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {alert.notifyErrors && alert.notifyErrors.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3">
                <p className="text-xs font-semibold text-amber-950">Delivery issues</p>
                <ul className="mt-1.5 space-y-1 text-xs text-amber-950">
                  {alert.notifyErrors.map((err, idx) => (
                    <li key={idx}>
                      <strong className="capitalize">{err.channel}</strong> ({formatHomeTime(err.at, tz)}):{' '}
                      {err.error}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}
      </section>

      {/* Local SD card review hint */}
      <div className="flex items-start gap-2.5 rounded-2xl border border-[#E5E1D8] bg-white p-4 text-sm text-[#525D70] shadow-xs">
        <Camera className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
        <p>
          Open your camera&apos;s app at{' '}
          <strong className="font-mono text-[#171C26]">{detectedHomeTime}</strong> to review
          local SD recording.
        </p>
      </div>

      {/* Acknowledge Sheet */}
      <AckSheet
        open={ackOpen}
        alert={alert}
        currentUid={currentUid}
        tz={tz}
        saving={ackSaving}
        onSave={handleAckSave}
        onAlsoSeen={handleAlsoSeen}
        onClose={() => {
          if (!ackSaving) setAckOpen(false);
        }}
      />
    </div>
  );
}

export default AlertDetail;
