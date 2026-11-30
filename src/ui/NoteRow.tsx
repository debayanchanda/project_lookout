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
import type { Concern, NoteDetails, NoteDoc } from '@contract/types';
import { formatHomeTime } from '@/timeline/timeParse';
import { RouteBadge } from './RouteBadge';

export interface NoteRowProps {
  note: NoteDoc & { id?: string };
  tz?: string;
  timeLabel?: string;
  highlighted?: boolean;
  defaultExpanded?: boolean;
  dark?: boolean;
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
    darkBadgeClass: string;
  }
> = {
  none: {
    label: 'Normal',
    Icon: CheckCircle2,
    badgeClass: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    darkBadgeClass: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300',
  },
  low: {
    label: 'Low concern',
    Icon: AlertCircle,
    badgeClass: 'border-amber-300 bg-amber-50 text-amber-950',
    darkBadgeClass: 'border-amber-500/30 bg-amber-500/15 text-amber-200',
  },
  high: {
    label: 'High concern',
    Icon: AlertTriangle,
    badgeClass: 'border-rose-300 bg-rose-50 text-rose-900',
    darkBadgeClass: 'border-rose-500/30 bg-rose-500/15 text-rose-200',
  },
};

const TRIGGER_TEXT: Record<NonNullable<NoteDetails['trigger']>, string> = {
  arrived: 'person came into view',
  zone_entry: 'entered an area',
  zone_exit: 'left an area',
  posture_change: 'posture changed',
  activity: 'activity seen',
  heartbeat: 'regular check',
  safety_event: 'safety event',
  absence: 'not seen for a while',
  empty: 'nobody in view',
  rule_count: 'counted by a rule',
};

const MOTION_TEXT: Record<NonNullable<NoteDetails['motion']>, string> = {
  still: 'Very still',
  light: 'Some movement',
  active: 'Moving around',
};

const BAR_COLORS = ['#0F766E', '#4338CA', '#B45309', '#BE185D', '#475569'];

/** "45 s", "12 min", "1 h 5 min". */
export function formatSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

function NoteDetailsPanel({ details, spanMs, dark = false }: { details: NoteDetails; spanMs: number; dark?: boolean }) {
  const spans = Object.entries(details.postureSec ?? {}).sort((a, b) => b[1] - a[1]);
  const total = spans.reduce((n, [, s]) => n + s, 0);
  const facts: string[] = [];
  if (details.motion) facts.push(MOTION_TEXT[details.motion]);
  if (details.stance) facts.push(`Stance: ${details.stance}`);
  if ((details.peopleInView ?? 0) >= 2) facts.push(`${details.peopleInView} people in view`);
  if (spanMs >= 1000) facts.push(`Lasted ${formatSpan(spanMs)}`);
  if (details.trigger) facts.push(`Noted because: ${TRIGGER_TEXT[details.trigger]}`);
  if (details.updates) facts.push(`Updated ${details.updates} ${details.updates === 1 ? 'time' : 'times'}`);
  return (
    <div className={`mt-3 space-y-2.5 text-xs ${dark ? 'text-slate-400' : 'text-[#525D70]'}`} data-testid="note-details">
      {(details.evidence?.length || details.objects?.length) ? (
        <div>
          <div className={`mb-1 font-semibold ${dark ? 'text-slate-200' : 'text-[#171C26]'}`}>
            What was seen{details.confidence ? ` · ${details.confidence === 'likely' ? 'likely' : 'possible'}` : ''}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {details.evidence?.map((e) => (
              <span key={`e-${e}`} className={`rounded-md border px-2 py-0.5 ${dark ? 'border-slate-700 bg-slate-900 text-slate-200' : 'border-[#E5E1D8] bg-white'}`}>{e}</span>
            ))}
            {details.objects?.filter((o) => !details.evidence?.some((e) => e.includes(o))).map((o) => (
              <span key={`o-${o}`} className={`rounded-md border px-2 py-0.5 ${dark ? 'border-teal-500/30 bg-teal-950/60 text-teal-200' : 'border-teal-200 bg-teal-50 text-teal-900'}`}>{o}</span>
            ))}
          </div>
        </div>
      ) : null}
      {total > 0 && (
        <div>
          <div className={`mb-1 font-semibold ${dark ? 'text-slate-200' : 'text-[#171C26]'}`}>Time by posture</div>
          <div className={`flex h-2 w-full overflow-hidden rounded-full ${dark ? 'bg-slate-800' : 'bg-[#E5E1D8]'}`} role="img"
            aria-label={spans.map(([p, s]) => `${p} ${formatSpan(s * 1000)}`).join(', ')}>
            {spans.map(([p, s], i) => (
              <span key={p} style={{ width: `${(s / total) * 100}%`, background: BAR_COLORS[i % BAR_COLORS.length] }} />
            ))}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
            {spans.map(([p, s], i) => (
              <span key={p} className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full" style={{ background: BAR_COLORS[i % BAR_COLORS.length] }} />
                <span className="capitalize">{p}</span> {formatSpan(s * 1000)}
              </span>
            ))}
          </div>
        </div>
      )}
      {facts.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {facts.map((f) => (
            <span key={f} className={`rounded-md border px-2 py-0.5 ${dark ? 'border-slate-700 bg-slate-900 text-slate-300' : 'border-[#E5E1D8] bg-white'}`}>{f}</span>
          ))}
        </div>
      )}
    </div>
  );
}

export function NoteRow({
  note,
  tz = 'UTC',
  timeLabel,
  highlighted = false,
  defaultExpanded = false,
  dark = false,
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
        dark
          ? highlighted
            ? 'border-teal-400 bg-teal-950/40 ring-1 ring-teal-400/30'
            : 'border-slate-800 bg-[#0B111B]/80 hover:bg-slate-900/80'
          : highlighted
            ? 'border-[#0F766E] bg-[#E6F4F1]/45 ring-2 ring-[#0F766E]/25'
            : 'border-[#E5E1D8] bg-white hover:bg-[#F8F7F4]/70'
      } ${className}`}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded((v) => !v)}
        className="flex min-h-[44px] w-full flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-left"
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {expanded ? (
            <ChevronDown className={`h-3.5 w-3.5 shrink-0 ${dark ? 'text-slate-400' : 'text-[#525D70]'}`} aria-hidden="true" />
          ) : (
            <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${dark ? 'text-slate-400' : 'text-[#525D70]'}`} aria-hidden="true" />
          )}

          <span className={`inline-flex items-center gap-1 font-mono text-xs font-semibold tabular-nums ${dark ? 'text-slate-200' : 'text-[#171C26]'}`}>
            <span>{timeLabel ?? timeRange}</span>
          </span>

          {note.personName && (
            <span className={`text-xs font-semibold ${dark ? 'text-teal-300' : 'text-[#0D5F59]'}`}>
              {note.personName}
            </span>
          )}

          {showTrack && (
            <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${dark ? 'bg-slate-800 text-slate-300' : 'bg-[#F1EFE9] text-[#525D70]'}`}>
              Person {note.trackId!.toUpperCase()}
            </span>
          )}

          {zoneLabel && (
            <span className={`inline-flex items-center gap-1 text-xs font-medium capitalize ${dark ? 'text-slate-300' : 'text-[#525D70]'}`}>
              <MapPin className={`h-3 w-3 shrink-0 ${dark ? 'text-teal-400' : 'text-[#0F766E]'}`} aria-hidden="true" />
              <span>{zoneLabel}</span>
            </span>
          )}

          <span className={`font-medium ${dark ? 'text-white' : 'text-[#171C26]'}`}>{note.activity}</span>
          {note.untilAt - note.detectedAt >= 60_000 && (
            <span className={`text-xs ${dark ? 'text-slate-400' : 'text-[#525D70]'}`}>
              ({formatSpan(note.untilAt - note.detectedAt)})
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {note.concern !== 'none' && (
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                dark ? concern.darkBadgeClass : concern.badgeClass
              }`}
            >
              <ConcernIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{concern.label}</span>
            </span>
          )}
          <RouteBadge route={note.source} compact dark={dark} />
        </div>
      </button>

      {expanded && (
        <div
          id={detailsId}
          className={`rounded-b-xl border-t px-4 py-3 text-sm ${
            dark
              ? 'border-slate-800 bg-[#121A28]/70 text-slate-200'
              : 'border-[#E5E1D8] bg-[#F8F7F4]/70 text-[#171C26]'
          }`}
        >
          <p className="leading-relaxed">{note.summary}</p>
          {note.details && <NoteDetailsPanel details={note.details} spanMs={note.untilAt - note.detectedAt} dark={dark} />}

          <div className={`mt-2.5 flex flex-wrap items-center gap-2 text-xs ${dark ? 'text-slate-400' : 'text-[#525D70]'}`}>
            <span className={`rounded-md border px-2 py-0.5 capitalize ${dark ? 'border-slate-700 bg-slate-900' : 'border-[#E5E1D8] bg-white'}`}>
              Posture: {note.posture}
            </span>
            {typeof note.latencyMs === 'number' && (
              <span className={`rounded-md border px-2 py-0.5 font-mono ${dark ? 'border-slate-700 bg-slate-900' : 'border-[#E5E1D8] bg-white'}`}>
                {Math.round(note.latencyMs)} ms
              </span>
            )}
            {note.simulated && (
              <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium ${dark ? 'border-blue-500/30 bg-blue-950/50 text-blue-200' : 'border-blue-200 bg-blue-50 text-blue-900'}`}>
                <FlaskConical className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Simulated demo note</span>
              </span>
            )}
          </div>

          {thumbnailUrl && (
            <img
              src={thumbnailUrl}
              alt={`Captured frame for ${note.activity} at ${startStr}`}
              className={`mt-3 max-h-44 rounded-xl border object-cover ${dark ? 'border-slate-700' : 'border-[#E5E1D8]'}`}
            />
          )}

          {onViewFrame && !thumbnailUrl && (
            <button
              type="button"
              onClick={onViewFrame}
              className={`mt-3 inline-flex min-h-[40px] items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold ${
                dark
                  ? 'border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'
                  : 'border-[#E5E1D8] bg-white text-[#171C26] hover:bg-[#F1EFE9]'
              }`}
            >
              <ImageIcon className={`h-3.5 w-3.5 shrink-0 ${dark ? 'text-teal-400' : 'text-[#0F766E]'}`} aria-hidden="true" />
              <span>View frame</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
