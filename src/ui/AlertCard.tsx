import {
  AlertCircle,
  AlertOctagon,
  AlertTriangle,
  CheckCheck,
  CheckCircle2,
  CircleDot,
  Clock,
  Info,
  ShieldCheck,
} from 'lucide-react';
import type { AlertDoc, AlertStatus, Severity } from '@contract/types';
import { DECISION_LABELS } from '@/alerts/copy';
import { formatHomeTime } from '@/timeline/timeParse';

export interface AlertCardProps {
  alert: AlertDoc & { id?: string };
  tz?: string;
  timeLabel?: string;
  onAcknowledge?: () => void;
  onDetails?: () => void;
  compact?: boolean;
  className?: string;
}

const SEVERITY_CONFIG: Record<
  Severity,
  {
    label: string;
    Icon: typeof AlertOctagon;
    badgeClass: string;
    accentClass: string;
  }
> = {
  urgent: {
    label: 'Urgent',
    Icon: AlertOctagon,
    badgeClass: 'border-rose-300 bg-rose-50 text-rose-900',
    accentClass: 'border-l-rose-600',
  },
  check_in: {
    label: 'Check-in',
    Icon: AlertTriangle,
    badgeClass: 'border-amber-300 bg-amber-50 text-amber-950',
    accentClass: 'border-l-amber-500',
  },
  info: {
    label: 'Info',
    Icon: Info,
    badgeClass: 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]',
    accentClass: 'border-l-[#0F766E]',
  },
};

const STATUS_CONFIG: Record<
  AlertStatus,
  {
    label: string;
    Icon: typeof CircleDot;
    pillClass: string;
  }
> = {
  open: {
    label: 'Open',
    Icon: CircleDot,
    pillClass: 'border-rose-200 bg-rose-50 text-rose-900',
  },
  acknowledged: {
    label: 'Acknowledged',
    Icon: CheckCircle2,
    pillClass: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  },
  resolved: {
    label: 'Resolved',
    Icon: CheckCheck,
    pillClass: 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]',
  },
  auto_resolved: {
    label: 'Auto-resolved',
    Icon: ShieldCheck,
    pillClass: 'border-slate-300 bg-slate-100 text-slate-800',
  },
  unanswered: {
    label: 'Unanswered',
    Icon: AlertCircle,
    pillClass: 'border-amber-300 bg-amber-50 text-amber-950',
  },
};

function formatLocalTimeTooltip(epochMs: number): string {
  try {
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const localTime = formatHomeTime(epochMs, localTz || 'UTC');
    return `Your local time: ${localTime}${localTz ? ` (${localTz})` : ''}`;
  } catch {
    return '';
  }
}

export function AlertCard({
  alert,
  tz = 'UTC',
  onAcknowledge,
  onDetails,
  timeLabel,
  compact = false,
  className = '',
}: AlertCardProps) {
  const sev = SEVERITY_CONFIG[alert.severity];
  const SevIcon = sev.Icon;
  const st = STATUS_CONFIG[alert.status];
  const StatusIcon = st.Icon;

  const homeTime = formatHomeTime(alert.detectedAt, tz);
  const localTooltip = formatLocalTimeTooltip(alert.detectedAt);
  const decisionLabel = alert.decision ? DECISION_LABELS[alert.decision] : null;
  const displayContextLine =
    decisionLabel && alert.contextLine.trim() === decisionLabel
      ? ''
      : decisionLabel && alert.contextLine.endsWith(` · ${decisionLabel}`)
        ? alert.contextLine.slice(0, -(decisionLabel.length + 3))
        : alert.contextLine;
  const isUrgentLive = alert.severity === 'urgent' && alert.status === 'open';

  return (
    <article
      aria-live={isUrgentLive ? 'assertive' : undefined}
      aria-atomic={isUrgentLive ? 'true' : undefined}
      className={`rounded-2xl border border-[#E5E1D8] border-l-4 ${sev.accentClass} bg-white text-[#171C26] shadow-xs transition-shadow hover:shadow-sm ${
        compact ? 'p-3.5' : 'p-4 sm:p-5'
      } ${className}`}
    >
      {/* Top badges row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${sev.badgeClass}`}
          >
            <SevIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{sev.label}</span>
          </span>

          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${st.pillClass}`}
          >
            <StatusIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{st.label}</span>
          </span>

          {alert.sentLate === true && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-950"
              title="Detected while the home computer was offline and synced later."
            >
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Sent late</span>
            </span>
          )}
        </div>

        <time
          dateTime={new Date(alert.detectedAt).toISOString()}
          title={timeLabel ? undefined : localTooltip}
          className="inline-flex items-center gap-1 font-mono text-xs font-medium text-[#525D70]"
        >
          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{timeLabel ?? homeTime}</span>
          {!timeLabel && <span className="font-sans text-[11px] opacity-80">home time</span>}
        </time>
      </div>

      {/* Main title + context */}
      <h3 className={`mt-2.5 font-semibold tracking-tight text-[#171C26] ${compact ? 'text-base' : 'text-lg'}`}>
        {alert.title}
      </h3>
      {displayContextLine && (
        <p className="mt-1 text-sm leading-relaxed text-[#525D70]">{displayContextLine}</p>
      )}

      {/* Decision explanation + ack/resolution metadata */}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        {decisionLabel && (
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E1D8] bg-[#F8F7F4] px-2.5 py-1 font-medium text-[#171C26]">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <span>{decisionLabel}</span>
          </span>
        )}

        {alert.ackByName && (
          <span className="inline-flex items-center gap-1 text-[#525D70]">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
            <span>Acknowledged by {alert.ackByName}</span>
          </span>
        )}

        {alert.resolvedReason && (
          <span className="inline-flex items-center gap-1 text-[#525D70]">
            <CheckCheck className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <span>{alert.resolvedReason}</span>
          </span>
        )}
      </div>

      {/* Actions */}
      {(onAcknowledge || onDetails) && (
        <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-[#E5E1D8]/80 pt-3.5">
          {onAcknowledge && (
            <button
              type="button"
              onClick={onAcknowledge}
              className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-semibold transition-colors ${
                alert.status === 'open'
                  ? 'bg-[#0F766E] text-white hover:bg-[#0D5F59]'
                  : 'border border-[#E5E1D8] bg-[#F8F7F4] text-[#171C26] hover:bg-[#F1EFE9]'
              }`}
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{alert.status === 'open' ? 'Acknowledge' : 'Update ack'}</span>
            </button>
          )}
          {onDetails && (
            <button
              type="button"
              onClick={onDetails}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
            >
              Details
            </button>
          )}
        </div>
      )}
    </article>
  );
}
