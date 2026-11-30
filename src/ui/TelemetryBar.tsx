import { useId, useState } from 'react';
import { Cloud, Cpu, Info, Lock, Sparkles } from 'lucide-react';
import type { AiLogEntry, Availability } from '@/types/app';
import type { TelemetryCounters } from '@/ai/telemetry';
import { RouteBadge } from './RouteBadge';

export interface TelemetryBarProps {
  counters: TelemetryCounters;
  modeOnly?: boolean;
  showMode?: boolean;
  entries?: AiLogEntry[];
  strictLocal: boolean;
  onToggleStrictLocal: (next: boolean) => void;
  aiAvailability?: Availability;
  dark?: boolean;
  className?: string;
}

function availabilitySummary(ai?: Availability): { label: string; ready: boolean } | null {
  if (!ai) return null;
  if (ai.text === 'ready' && ai.image === 'ready') {
    return { label: 'On-device text and image AI ready', ready: true };
  }
  if (ai.text === 'ready') {
    return { label: 'On-device text ready · image AI unavailable', ready: false };
  }
  if (ai.text === 'downloading' || ai.image === 'downloading') {
    return { label: 'On-device AI downloading…', ready: false };
  }
  return { label: 'Local AI unavailable; cloud review requires permission', ready: false };
}

const STRICT_LOCAL_TOOLTIP =
  'Strict local AI disables cloud model calls. Notes and alerts still sync with authorized family devices.';

export function TelemetryBar({
  counters,
  modeOnly = false,
  showMode = true,
  entries,
  strictLocal,
  onToggleStrictLocal,
  aiAvailability,
  dark = false,
  className = '',
}: TelemetryBarProps) {
  const [showTip, setShowTip] = useState(false);
  const tipId = useId();

  const lastEntry = entries && entries.length > 0 ? entries[entries.length - 1] : undefined;
  const avail = availabilitySummary(aiAvailability);

  return (
    <div
      role="region"
      aria-label="Live hybrid AI telemetry"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-2.5 ${
        modeOnly ? 'text-[#171C26] !border-0 !p-0' : dark
          ? 'border-slate-800 bg-[#0B111B] text-slate-100'
          : 'border-[#E5E1D8] bg-white text-[#171C26] shadow-xs'
      } ${className}`}
    >
      {/* Left: Counters & Last route */}
      {!modeOnly && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <div className="inline-flex items-center gap-1.5">
          <Cpu
            className={`h-3.5 w-3.5 shrink-0 ${dark ? 'text-teal-300' : 'text-[#0F766E]'}`}
            aria-hidden="true"
          />
          <span className={dark ? 'text-slate-400' : 'text-[#525D70]'}>On-device attempts</span>
          <strong className="font-mono font-semibold">{counters.onDevice}</strong>
        </div>

        <div className="inline-flex items-center gap-1.5">
          <Cloud
            className={`h-3.5 w-3.5 shrink-0 ${dark ? 'text-blue-300' : 'text-blue-700'}`}
            aria-hidden="true"
          />
          <span className={dark ? 'text-slate-400' : 'text-[#525D70]'}>Cloud attempts</span>
          <strong className="font-mono font-semibold">{counters.cloud}</strong>
        </div>

        {lastEntry && (
          <div className="inline-flex items-center gap-1.5">
            <span className={`text-[11px] ${dark ? 'text-slate-400' : 'text-[#525D70]'}`}>
              Last:
            </span>
            <RouteBadge route={lastEntry.route} compact dark={dark} />
          </div>
        )}

        {avail && (
          <span
            className={`inline-flex items-center gap-1 py-0.5 text-[11px] font-medium ${
              avail.ready
                ? dark
                  ? 'border-teal-500/40 bg-teal-950/60 text-teal-200'
                  : 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]'
                : dark
                  ? 'text-slate-300'
                  : 'text-[#525D70]'
            }`}
          >
            <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{strictLocal && !avail.ready ? 'Image review unavailable on-device · cloud is off' : avail.label}</span>
          </span>
        )}
      </div>}

      {/* Right: Hybrid AI | Strict local AI switch */}
      {showMode && <div className="flex items-center gap-2">
        <div
          role="radiogroup"
          aria-label="AI routing mode"
          className={`inline-flex rounded-xl border p-0.5 ${
            dark
              ? 'border-slate-700 bg-[#121A28]'
              : 'border-[#E5E1D8] bg-[#F1EFE9]'
          }`}
        >
          <button
            type="button"
            role="radio"
            aria-checked={!strictLocal}
            onClick={() => onToggleStrictLocal(false)}
            className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
              !strictLocal
                ? dark
                  ? 'bg-teal-600 text-white shadow-xs'
                  : 'bg-[#0F766E] text-white shadow-xs'
                : dark
                  ? 'text-slate-300 hover:text-white'
                  : 'text-[#525D70] hover:text-[#171C26]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Hybrid AI</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={strictLocal}
            onClick={() => onToggleStrictLocal(true)}
            className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
              strictLocal
                ? dark
                  ? 'bg-slate-200 text-[#0B111B] shadow-xs'
                  : 'bg-[#171C26] text-white shadow-xs'
                : dark
                  ? 'text-slate-300 hover:text-white'
                  : 'text-[#525D70] hover:text-[#171C26]'
            }`}
          >
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Strict local AI</span>
          </button>
        </div>

        <span
          className="relative inline-flex"
          onMouseEnter={() => setShowTip(true)}
          onMouseLeave={() => setShowTip(false)}
        >
          <button
            type="button"
            title={STRICT_LOCAL_TOOLTIP}
            aria-label={STRICT_LOCAL_TOOLTIP}
            aria-describedby={showTip ? tipId : undefined}
            aria-expanded={showTip}
            onFocus={() => setShowTip(true)}
            onBlur={() => setShowTip(false)}
            onClick={() => setShowTip((v) => !v)}
            className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border transition-colors ${
              dark
                ? 'border-slate-700 bg-[#121A28] text-slate-300 hover:text-white'
                : 'border-[#E5E1D8] bg-[#F8F7F4] text-[#525D70] hover:text-[#171C26]'
            }`}
          >
            <Info className="h-4 w-4" aria-hidden="true" />
          </button>
          {showTip && (
            <span
              id={tipId}
              role="tooltip"
              className={`pointer-events-none absolute right-0 bottom-full z-30 mb-2 w-64 rounded-xl border p-2.5 text-xs leading-relaxed shadow-lg ${
                dark
                  ? 'border-slate-600 bg-slate-900 text-slate-100'
                  : 'border-[#E5E1D8] bg-[#171C26] text-white'
              }`}
            >
              {STRICT_LOCAL_TOOLTIP}
            </span>
          )}
        </span>
      </div>}
    </div>
  );
}
