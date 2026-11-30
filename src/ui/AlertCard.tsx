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
  dark?: boolean;
  className?: string;
}

const SEVERITY_CONFIG: Record<
  Severity,
  {
    label: string;
    Icon: typeof AlertOctagon;
    badgeClass: string;
    darkBadgeClass: string;
    dotClass: string;
  }
> = {
  urgent: {
    label: 'Urgent',
    Icon: AlertOctagon,
    badgeClass: 'text-rose-800 bg-rose-50 border-rose-200',
    darkBadgeClass: 'text-rose-200 bg-rose-500/15 border-rose-500/30',
    dotClass: 'bg-rose-500',
  },
  check_in: {
    label: 'Check-in',
    Icon: AlertTriangle,
    badgeClass: 'text-amber-900 bg-amber-50 border-amber-200',
    darkBadgeClass: 'text-amber-200 bg-amber-500/15 border-amber-500/30',
    dotClass: 'bg-amber-500',
  },
  info: {
    label: 'Info',
    Icon: Info,
    badgeClass: 'text-[#0D5F59] bg-[#E6F4F1] border-[#99D5C9]',
    darkBadgeClass: 'text-teal-200 bg-teal-500/15 border-teal-500/30',
    dotClass: 'bg-teal-400',
  },
};

const STATUS_CONFIG: Record<
  AlertStatus,
  {
    label: string;
    Icon: typeof CircleDot;
    textClass: string;
    darkTextClass: string;
  }
> = {
  open: {
    label: 'Open',
    Icon: CircleDot,
    textClass: 'text-rose-700',
    darkTextClass: 'text-rose-300',
  },
  acknowledged: {
    label: 'Acknowledged',
    Icon: CheckCircle2,
    textClass: 'text-emerald-800',
    darkTextClass: 'text-emerald-300',
  },
  resolved: {
    label: 'Resolved',
    Icon: CheckCheck,
    textClass: 'text-[#0D5F59]',
    darkTextClass: 'text-teal-300',
  },
  auto_resolved: {
    label: 'Auto-resolved',
    Icon: ShieldCheck,
    textClass: 'text-[#525D70]',
    darkTextClass: 'text-slate-400',
  },
  unanswered: {
    label: 'Unanswered',
    Icon: AlertCircle,
    textClass: 'text-amber-800',
    darkTextClass: 'text-amber-300',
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
  dark = false,
  className = '',
}: AlertCardProps) {
  const sev = SEVERITY_CONFIG[alert.severity];
  const SevIcon = sev.Icon;
  const st = STATUS_CONFIG[alert.status];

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

  const cardSurface = dark
    ? isUrgentLive
      ? 'border-rose-500/40 bg-rose-950/20 text-slate-100'
      : 'border-slate-800 bg-[#0B111B]/80 text-slate-100'
    : isUrgentLive
      ? 'border-rose-300 bg-white text-[#171C26] shadow-[0_6px_18px_-6px_rgba(185,28,28,0.12)]'
      : 'border-[#E5E1D8] bg-white text-[#171C26] shadow-[0_4px_14px_-6px_rgba(23,28,38,0.05)]';

  return (
    <article
      aria-live={isUrgentLive ? 'assertive' : undefined}
      aria-atomic={isUrgentLive ? 'true' : undefined}
      className={`rounded-2xl border ${cardSurface} ${
        compact ? 'p-3.5' : 'p-4 sm:p-5'
      } ${className}`}
    >
      {/* Top metadata row: unified severity + status + right-aligned tabular time */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
              dark ? sev.darkBadgeClass : sev.badgeClass
            }`}
          >
            <SevIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{sev.label}</span>
          </span>

          <span
            className={`text-xs font-medium ${dark ? st.darkTextClass : st.textClass}`}
          >
            {st.label}
          </span>

          {alert.sentLate === true && (
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                dark
                  ? 'border-rose-500/35 bg-rose-950/60 text-rose-200'
                  : 'border-rose-200 bg-rose-50 text-rose-900'
              }`}
              title="Detected while the home computer was offline and synced later."
            >
              <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>Sent late</span>
            </span>
          )}
        </div>

        <time
          dateTime={new Date(alert.detectedAt).toISOString()}
          title={timeLabel ? undefined : localTooltip}
          className={`inline-flex items-center gap-1 font-mono text-xs font-medium tabular-nums ${
            dark ? 'text-slate-400' : 'text-[#525D70]'
          }`}
        >
          <span>{timeLabel ?? homeTime}</span>
          {!timeLabel && !compact && (
            <span className="font-sans text-[11px] opacity-75">home</span>
          )}
        </time>
      </div>

      {/* Main title + concise context */}
      <h3
        className={`mt-2 font-semibold tracking-tight ${
          dark ? 'text-white' : 'text-[#171C26]'
        } ${compact ? 'text-[15px] leading-snug' : 'text-lg leading-snug'}`}
      >
        {alert.title}
      </h3>
      {displayContextLine && (
        <p
          className={`mt-1 text-[13px] leading-relaxed ${
            dark ? 'text-slate-300' : 'text-[#525D70]'
          }`}
        >
          {displayContextLine}
        </p>
      )}

      {/* Clean inline decision / ack metadata (no nested box-inside-box) */}
      {(decisionLabel || alert.ackByName || alert.resolvedReason) && (
        <div
          className={`mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs ${
            dark ? 'text-slate-400' : 'text-[#525D70]'
          }`}
        >
          {decisionLabel && (
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck
                className={`h-3.5 w-3.5 shrink-0 ${dark ? 'text-teal-400' : 'text-[#0F766E]'}`}
                aria-hidden="true"
              />
              <span>{decisionLabel}</span>
            </span>
          )}

          {alert.ackByName && (
            <span className="inline-flex items-center gap-1">
              <CheckCircle2
                className={`h-3.5 w-3.5 shrink-0 ${dark ? 'text-emerald-400' : 'text-emerald-700'}`}
                aria-hidden="true"
              />
              <span>Acknowledged by {alert.ackByName}</span>
            </span>
          )}

          {alert.resolvedReason && (
            <span className="inline-flex items-center gap-1">
              <CheckCheck
                className={`h-3.5 w-3.5 shrink-0 ${dark ? 'text-teal-400' : 'text-[#0F766E]'}`}
                aria-hidden="true"
              />
              <span>{alert.resolvedReason}</span>
            </span>
          )}
        </div>
      )}

      {/* Actions */}
      {(onAcknowledge || onDetails) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {onAcknowledge && (
            <button
              type="button"
              onClick={onAcknowledge}
              className={`inline-flex items-center justify-center gap-1.5 rounded-full font-semibold transition-colors ${
                compact ? 'min-h-[38px] px-3.5 text-xs' : 'min-h-[44px] px-4 text-sm'
              } ${
                alert.status === 'open'
                  ? 'bg-[#0F766E] text-white shadow-xs hover:bg-[#0D5F59]'
                  : dark
                    ? 'border border-slate-700 bg-slate-900/70 text-slate-200 hover:bg-slate-800 hover:text-white'
                    : 'border border-[#E5E1D8] bg-[#F8F7F4] text-[#171C26] hover:bg-[#F1EFE9]'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{alert.status === 'open' ? 'Acknowledge' : 'Update ack'}</span>
            </button>
          )}
          {onDetails && (
            <button
              type="button"
              onClick={onDetails}
              className={`inline-flex items-center justify-center rounded-full font-semibold transition-colors ${
                compact ? 'min-h-[38px] px-3.5 text-xs' : 'min-h-[44px] px-4 text-sm'
              } ${
                dark
                  ? 'border border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white'
                  : 'border border-[#E5E1D8] bg-white text-[#171C26] hover:bg-[#F8F7F4]'
              }`}
            >
              Details
            </button>
          )}
        </div>
      )}
    </article>
  );
}
