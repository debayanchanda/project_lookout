import { useMemo, useState } from 'react';
import {
  Activity,
  Ban,
  ChevronDown,
  ChevronRight,
  Cloud,
  Cpu,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { RouteStep } from '@contract/types';
import type { AiLogEntry } from '@/types/app';
import type { TelemetryCounters } from '@/ai/telemetry';
import { formatHomeTime } from '@/timeline/timeParse';
import { RouteBadge } from './RouteBadge';
import { ReasonChip } from './ReasonChip';

export interface BehindTheScenesTraceProps {
  entries: AiLogEntry[];
  counters?: TelemetryCounters;
  compact?: boolean;
  dark?: boolean;
  tz?: string;
  emptyMessage?: string;
  className?: string;
}

const TASK_LABELS: Record<RouteStep['task'], string> = {
  zone_suggestion: 'Area suggestions',
  fall_check: 'Fall check',
  visual_rule: 'Visual rule',
  note: 'Activity note',
  ask: 'Ask',
  rule_compile: 'Rule compile',
  summary: 'Summary',
};

function formatImageKb(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  const kb = bytes / 1024;
  return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
}

function formatRowBytes(bytes: number): string {
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

function formatPrettyJson(entry: AiLogEntry): string {
  if (entry.rawJson) {
    try {
      return JSON.stringify(JSON.parse(entry.rawJson), null, 2);
    } catch {
      return entry.rawJson;
    }
  }
  return JSON.stringify(
    {
      task: entry.task,
      route: entry.route,
      ...(entry.reason ? { reason: entry.reason } : {}),
      ...(entry.result !== undefined ? { result: entry.result } : {}),
      ...(entry.latencyMs !== undefined ? { latencyMs: entry.latencyMs } : {}),
      ...(entry.imageBytes !== undefined ? { imageBytes: entry.imageBytes } : {}),
      ok: entry.ok,
    },
    null,
    2,
  );
}

function deriveCounters(entries: AiLogEntry[]): TelemetryCounters {
  let onDevice = 0;
  let cloud = 0;
  let poseOnly = 0;
  let blocked = 0;
  let imageBytes = 0;
  for (const e of entries) {
    if (e.route === 'on_device') onDevice += 1;
    else if (e.route === 'in_cloud') {
      cloud += 1;
      if (typeof e.imageBytes === 'number' && e.imageBytes > 0) {
        imageBytes += e.imageBytes;
      }
    } else if (e.route === 'pose_only') poseOnly += 1;
    else if (e.route === 'blocked') blocked += 1;
  }
  return { onDevice, cloud, poseOnly, blocked, imageBytes, videoBytes: 0 };
}

export function BehindTheScenesTrace({
  entries,
  counters,
  compact = false,
  dark = false,
  tz,
  emptyMessage = 'No AI steps yet. Local pose tracking runs continuously on this device.',
  className = '',
}: BehindTheScenesTraceProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const effectiveTz = useMemo(() => {
    if (tz) return tz;
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  }, [tz]);

  const resolvedCounters = useMemo(
    () => counters ?? deriveCounters(entries),
    [counters, entries],
  );

  // Reverse-chronological order (newest first)
  const orderedEntries = useMemo(() => {
    return [...entries]
      .map((entry, idx) => ({ entry, idx }))
      .sort((a, b) => (b.entry.at !== a.entry.at ? b.entry.at - a.entry.at : b.idx - a.idx))
      .map((item) => item.entry);
  }, [entries]);

  const toggleRow = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <section
      aria-label="Behind the scenes AI routing trace"
      className={`flex flex-col rounded-2xl border ${
        dark
          ? 'border-slate-800 bg-[#0B111B] text-slate-100'
          : 'border-[#E5E1D8] bg-white text-[#171C26]'
      } ${className}`}
    >
      {/* Header & Counters */}
      <div
        className={`border-b ${compact ? 'px-3.5 py-2.5' : 'px-4 py-3.5'} ${
          dark ? 'border-slate-800 bg-[#121A28]/80' : 'border-[#E5E1D8] bg-[#F8F7F4]/80'
        } rounded-t-2xl`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal
              className={`h-4 w-4 shrink-0 ${dark ? 'text-teal-300' : 'text-[#0F766E]'}`}
              aria-hidden="true"
            />
            <h3 className="text-sm font-semibold tracking-tight">Behind the scenes</h3>
          </div>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium ${
              dark
                ? 'bg-emerald-950/70 text-emerald-200 border border-emerald-500/35'
                : 'bg-emerald-50 text-emerald-900 border border-emerald-200'
            }`}
          >
            <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>Video bytes 0 B</span>
          </span>
        </div>

        {/* Summary counters line */}
        <p
          className={`mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs ${
            dark ? 'text-slate-300' : 'text-[#525D70]'
          }`}
        >
          <span>
            On-device <strong className={dark ? 'text-teal-200' : 'text-[#171C26]'}>{resolvedCounters.onDevice}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Cloud <strong className={dark ? 'text-indigo-200' : 'text-[#171C26]'}>{resolvedCounters.cloud}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Image bytes to cloud{' '}
            <strong className={dark ? 'text-slate-100' : 'text-[#171C26]'}>
              {formatImageKb(resolvedCounters.imageBytes)}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Video bytes{' '}
            <strong className={dark ? 'text-emerald-300' : 'text-[#0D5F59]'}>0 B</strong>
          </span>
        </p>

        {/* Compact route legend */}
        {!compact && (
          <div
            aria-label="Route badge legend"
            className={`mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-2 text-[11px] ${
              dark ? 'border-slate-800 text-slate-400' : 'border-[#E5E1D8] text-[#525D70]'
            }`}
          >
            <span className="inline-flex items-center gap-1">
              <Cpu className={`h-3 w-3 ${dark ? 'text-teal-300' : 'text-[#0F766E]'}`} aria-hidden="true" />
              <span>Local Nano</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Cloud className={`h-3 w-3 ${dark ? 'text-indigo-300' : 'text-indigo-700'}`} aria-hidden="true" />
              <span>Cloud second opinion</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Activity className={`h-3 w-3 ${dark ? 'text-slate-300' : 'text-slate-600'}`} aria-hidden="true" />
              <span>Pose tracking</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Ban className={`h-3 w-3 ${dark ? 'text-rose-300' : 'text-rose-700'}`} aria-hidden="true" />
              <span>Privacy / cap blocked</span>
            </span>
          </div>
        )}
      </div>

      {/* Live Trace List */}
      <div
        aria-live="polite"
        aria-relevant="additions text"
        className={`divide-y overflow-y-auto ${
          dark ? 'divide-slate-800/80' : 'divide-[#E5E1D8]/80'
        } ${compact ? 'max-h-72' : 'max-h-[420px]'}`}
      >
        {orderedEntries.length === 0 ? (
          <p
            className={`px-4 py-6 text-center text-xs leading-relaxed ${
              dark ? 'text-slate-400' : 'text-[#525D70]'
            }`}
          >
            {emptyMessage}
          </p>
        ) : (
          orderedEntries.map((entry) => {
            const isExpanded = Boolean(expandedIds[entry.id]);
            const timeStr = formatHomeTime(entry.at, effectiveTz);
            const taskLabel = TASK_LABELS[entry.task] ?? entry.task;
            const panelId = `trace-detail-${entry.id}`;

            return (
              <div
                key={entry.id}
                className={`transition-colors ${
                  dark ? 'hover:bg-slate-900/60' : 'hover:bg-[#F8F7F4]/70'
                }`}
              >
                <div
                  className={`flex flex-wrap items-center gap-2 ${
                    compact ? 'px-3 py-2' : 'px-4 py-2.5'
                  }`}
                >
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={panelId}
                    onClick={() => toggleRow(entry.id)}
                    className={`inline-flex min-h-[36px] flex-1 flex-wrap items-center gap-2 text-left text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] rounded-lg`}
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
                    )}
                    <span
                      className={`font-mono text-[11px] ${
                        dark ? 'text-slate-400' : 'text-[#525D70]'
                      }`}
                    >
                      {timeStr}
                    </span>
                    <span className="font-semibold">{taskLabel}</span>
                    <RouteBadge route={entry.route} compact dark={dark} />
                    {typeof entry.latencyMs === 'number' && (
                      <span
                        className={`font-mono text-[11px] ${
                          dark ? 'text-slate-400' : 'text-[#525D70]'
                        }`}
                      >
                        {Math.round(entry.latencyMs)} ms
                      </span>
                    )}
                    {typeof entry.imageBytes === 'number' && entry.imageBytes > 0 && (
                      <span
                        className={`font-mono text-[11px] ${
                          dark ? 'text-indigo-300' : 'text-indigo-800'
                        }`}
                      >
                        {formatRowBytes(entry.imageBytes)}
                      </span>
                    )}
                    {!entry.ok && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          dark
                            ? 'bg-rose-950 text-rose-200 border border-rose-500/40'
                            : 'bg-rose-100 text-rose-900'
                        }`}
                      >
                        Fallback
                      </span>
                    )}
                  </button>

                  {entry.reason && <ReasonChip reason={entry.reason} dark={dark} />}
                </div>

                {isExpanded && (
                  <div
                    id={panelId}
                    className={`border-t px-4 py-3 text-xs ${
                      dark
                        ? 'border-slate-800 bg-[#121A28] text-slate-200'
                        : 'border-[#E5E1D8] bg-[#F8F7F4] text-[#171C26]'
                    }`}
                  >
                    {entry.result && (
                      <p className="mb-2">
                        <span className={dark ? 'text-slate-400' : 'text-[#525D70]'}>Result: </span>
                        <span className="font-medium">{entry.result}</span>
                      </p>
                    )}
                    {typeof entry.inputChars === 'number' && (
                      <p className={`mb-2 font-mono text-[11px] ${dark ? 'text-slate-400' : 'text-[#525D70]'}`}>
                        Input size: {entry.inputChars} chars
                      </p>
                    )}
                    <pre
                      className={`overflow-x-auto rounded-lg border p-2.5 font-mono text-[11px] leading-relaxed ${
                        dark
                          ? 'border-slate-700 bg-[#0B111B] text-teal-100'
                          : 'border-[#E5E1D8] bg-white text-[#171C26]'
                      }`}
                    >
                      {formatPrettyJson(entry)}
                    </pre>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
