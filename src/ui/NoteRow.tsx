import { useId, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FlaskConical,
  Image as ImageIcon,
  MapPin,
} from 'lucide-react';
import type { Concern, NoteDoc } from '@contract/types';
import { formatHomeTime } from '@/timeline/timeParse';
import { RouteBadge } from './RouteBadge';

export interface NoteRowProps {
  note: NoteDoc & { id?: string };
  tz?: string;
  timeLabel?: string;
  highlighted?: boolean;
  defaultExpanded?: boolean;
  thumbnailUrl?: string | null;
  onViewFrame?: () => void;
  className?: string;
}

const CONCERN_CONFIG: Record<
  Concern,
  {
    label: string;
    Icon: typeof CheckCircle2;
    badgeClass: string;
  }
> = {
  none: {
    label: 'Normal',
    Icon: CheckCircle2,
    badgeClass: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  },
  low: {
    label: 'Low concern',
    Icon: AlertCircle,
    badgeClass: 'border-amber-300 bg-amber-50 text-amber-950',
  },
  high: {
    label: 'High concern',
    Icon: AlertTriangle,
    badgeClass: 'border-rose-300 bg-rose-50 text-rose-900',
  },
};

export function NoteRow({
  note,
  tz = 'UTC',
  timeLabel,
  highlighted = false,
  defaultExpanded = false,
  thumbnailUrl,
  onViewFrame,
  className = '',
}: NoteRowProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const detailsId = useId();

  const startStr = formatHomeTime(note.detectedAt, tz);
  const endStr = formatHomeTime(note.untilAt, tz);
  const timeRange = startStr === endStr ? startStr : `${startStr}–${endStr}`;
  const zoneLabel = note.zone ? note.zone.replace(/_/g, ' ') : null;

  const concern = CONCERN_CONFIG[note.concern];
  const ConcernIcon = concern.Icon;

  const showTrack = Boolean(note.trackId && note.trackId.toLowerCase() !== 'home');

  return (
    <div
      data-note-time={startStr}
      className={`rounded-xl border transition-colors ${
        highlighted
          ? 'border-[#0F766E] bg-[#E6F4F1]/45 ring-2 ring-[#0F766E]/25'
          : 'border-[#E5E1D8] bg-white hover:bg-[#F8F7F4]/60'
      } ${className}`}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded((v) => !v)}
        className="flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left"
      >
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {expanded ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#525D70]" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-[#525D70]" aria-hidden="true" />
          )}
          {showTrack && (
            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
              Person {note.trackId!.toUpperCase()}
            </span>
          )}

          <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-[#171C26]">
            <Clock className="h-3.5 w-3.5 shrink-0 text-[#525D70]" aria-hidden="true" />
            <span>{timeLabel ?? timeRange}</span>
          </span>

          {zoneLabel && (
            <>
              <span className="text-[#525D70]" aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 rounded-md bg-[#F1EFE9] px-2 py-0.5 text-xs font-medium capitalize text-[#171C26]">
                <MapPin className="h-3 w-3 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>{zoneLabel}</span>
              </span>
            </>
          )}

          <span className="text-[#525D70]" aria-hidden="true">·</span>
          <span className="font-medium text-[#171C26]">{note.activity}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${concern.badgeClass}`}
          >
            <ConcernIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{concern.label}</span>
          </span>
          <RouteBadge route={note.source} compact />
        </div>
      </button>

      {expanded && (
        <div
          id={detailsId}
          className="border-t border-[#E5E1D8] bg-[#F8F7F4]/70 px-4 py-3 text-sm text-[#171C26] rounded-b-xl"
        >
          <p className="leading-relaxed text-[#171C26]">{note.summary}</p>

          <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs text-[#525D70]">
            <span className="rounded-md border border-[#E5E1D8] bg-white px-2 py-0.5 capitalize">
              Posture: {note.posture}
            </span>
            {typeof note.latencyMs === 'number' && (
              <span className="rounded-md border border-[#E5E1D8] bg-white px-2 py-0.5 font-mono">
                {Math.round(note.latencyMs)} ms
              </span>
            )}
            {note.simulated && (
              <span className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 font-medium text-blue-900">
                <FlaskConical className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Simulated demo note</span>
              </span>
            )}
          </div>

          {thumbnailUrl && (
            <img
              src={thumbnailUrl}
              alt={`Captured frame for ${note.activity} at ${startStr}`}
              className="mt-3 max-h-44 rounded-xl border border-[#E5E1D8] object-cover"
            />
          )}

          {onViewFrame && !thumbnailUrl && (
            <button
              type="button"
              onClick={onViewFrame}
              className="mt-3 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] hover:bg-[#F1EFE9]"
            >
              <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
              <span>View frame</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
