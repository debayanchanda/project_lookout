import {
  Activity,
  Ban,
  CheckCircle2,
  Clock,
  Cloud,
  Cpu,
  HelpCircle,
  Monitor,
  SearchX,
} from 'lucide-react';
import type { AnswerDoc } from '@contract/types';

export interface AnswerBubbleProps {
  answer: Pick<AnswerDoc, 'answer' | 'noteTimes' | 'confidence' | 'source' | 'latencyMs'> & {
    viaHub?: boolean;
  };
  question?: string;
  onTimeClick?: (hhmm: string) => void;
  className?: string;
}

function getSourcePresentation(
  source: AnswerDoc['source'],
  latencyMs: number,
  viaHub?: boolean,
): { label: string; Icon: typeof Cpu; badgeClass: string } {
  const sec = (Math.max(0, latencyMs) / 1000).toFixed(1);

  if (viaHub) {
    return {
      label: `Home computer · ${sec} s`,
      Icon: Monitor,
      badgeClass: 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]',
    };
  }
  switch (source) {
    case 'on_device':
      return {
        label: `On this device · ${sec} s`,
        Icon: Cpu,
        badgeClass: 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]',
      };
    case 'in_cloud':
      return {
        label: `Cloud · ${sec} s`,
        Icon: Cloud,
        badgeClass: 'border-indigo-200 bg-indigo-50 text-indigo-900',
      };
    case 'pose_only':
      return {
        label: `Local timeline · ${sec} s`,
        Icon: Activity,
        badgeClass: 'border-[#D6D1C4] bg-[#F1EFE9] text-[#334155]',
      };
    case 'blocked':
      return {
        label: `Blocked · ${sec} s`,
        Icon: Ban,
        badgeClass: 'border-rose-300 bg-rose-50 text-rose-900',
      };
  }
}

const CONFIDENCE_CONFIG: Record<
  AnswerDoc['confidence'],
  {
    label: string;
    Icon: typeof CheckCircle2;
    badgeClass: string;
  }
> = {
  found: {
    label: 'Grounded in notes',
    Icon: CheckCircle2,
    badgeClass: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  },
  partial: {
    label: 'Partial match',
    Icon: HelpCircle,
    badgeClass: 'border-amber-300 bg-amber-50 text-amber-950',
  },
  not_found: {
    label: 'Not seen in notes',
    Icon: SearchX,
    badgeClass: 'border-slate-300 bg-slate-100 text-slate-800',
  },
};

export function AnswerBubble({
  answer,
  question,
  onTimeClick,
  className = '',
}: AnswerBubbleProps) {
  const src = getSourcePresentation(answer.source, answer.latencyMs, answer.viaHub);
  const SrcIcon = src.Icon;
  const conf = CONFIDENCE_CONFIG[answer.confidence];
  const ConfIcon = conf.Icon;

  return (
    <div
      aria-live="polite"
      className={`rounded-2xl border border-[#E5E1D8] bg-white p-4 text-[#171C26] shadow-xs ${className}`}
    >
      {question && (
        <p className="mb-2 text-xs font-medium text-[#525D70]">
          You asked: <span className="text-[#171C26]">&ldquo;{question}&rdquo;</span>
        </p>
      )}

      <p className="text-sm leading-relaxed text-[#171C26] sm:text-[15px]">
        {answer.answer}
      </p>

      {/* Clickable HH:MM citation chips */}
      {answer.noteTimes.length > 0 && (
        <div
          className="mt-3 flex flex-wrap items-center gap-2"
          aria-label="Referenced timeline moments"
        >
          {answer.noteTimes.map((hhmm) => (
            <button
              key={hhmm}
              type="button"
              onClick={() => onTimeClick?.(hhmm)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#99D5C9] bg-[#E6F4F1]/60 px-3 font-mono text-xs font-semibold text-[#0D5F59] transition-colors hover:bg-[#E6F4F1]"
            >
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{hhmm}</span>
            </button>
          ))}
        </div>
      )}

      {/* Footer badges: source + confidence */}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#E5E1D8]/80 pt-2.5 text-xs">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium ${src.badgeClass}`}
        >
          <SrcIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{src.label}</span>
        </span>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium ${conf.badgeClass}`}
        >
          <ConfIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{answer.source === "pose_only" ? "Based on local observations" : conf.label}</span>
        </span>
      </div>
    </div>
  );
}
