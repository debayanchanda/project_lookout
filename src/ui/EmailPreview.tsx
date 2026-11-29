import { Clock, ExternalLink, Info, Mail, ShieldCheck } from 'lucide-react';
import type { Decision } from '@contract/types';
import { DECISION_LABELS, DEMO_PREVIEW_BANNER } from '@/alerts/copy';
import { formatHomeTime } from '@/timeline/timeParse';

export interface EmailPreviewProps {
  title: string;
  contextLine: string;
  detectedAt: number;
  decision?: Decision;
  tz?: string;
  toEmail?: string;
  homeName?: string;
  onAcknowledgeClick?: () => void;
  className?: string;
}

export function EmailPreview({
  title,
  contextLine,
  detectedAt,
  decision,
  tz = 'UTC',
  toEmail = 'you@example.com',
  homeName,
  onAcknowledgeClick,
  className = '',
}: EmailPreviewProps) {
  const homeTime = formatHomeTime(detectedAt, tz);
  const decisionText = decision ? DECISION_LABELS[decision] : null;
  const displayContextLine =
    decisionText && contextLine.trim() === decisionText
      ? ''
      : decisionText && contextLine.endsWith(` · ${decisionText}`)
        ? contextLine.slice(0, -(decisionText.length + 3))
        : contextLine;

  return (
    <section
      aria-label="Email alert preview"
      className={`overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white text-[#171C26] shadow-xs ${className}`}
    >
      {/* Demo preview banner */}
      <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-950">
        <Info className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
        <span>{DEMO_PREVIEW_BANNER}</span>
      </div>

      {/* Envelope header */}
      <div className="border-b border-[#E5E1D8] bg-[#F8F7F4]/80 px-4 py-3 text-xs">
        <div className="mb-2 flex items-center gap-2 text-[#0F766E]">
          <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="font-semibold uppercase tracking-wide">Email notification</span>
        </div>

        <dl className="grid grid-cols-[64px_1fr] gap-x-2 gap-y-1">
          <dt className="font-medium text-[#525D70]">From:</dt>
          <dd className="font-mono text-[#171C26]">
            Lookout Safety &lt;alerts@lookout.local&gt;
          </dd>

          <dt className="font-medium text-[#525D70]">To:</dt>
          <dd className="font-mono text-[#171C26]">{toEmail}</dd>

          <dt className="font-medium text-[#525D70]">Subject:</dt>
          <dd className="font-semibold text-[#171C26]">{title}</dd>
        </dl>
      </div>

      {/* Email body */}
      <div className="space-y-3 px-4 py-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#525D70]">
          {homeName && <span className="font-semibold text-[#171C26]">{homeName}</span>}
          <span className="inline-flex items-center gap-1 font-mono">
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{homeTime} home time</span>
          </span>
        </div>

        {displayContextLine && (
          <p className="leading-relaxed text-[#171C26]">{displayContextLine}</p>
        )}

        {decisionText && (
          <div className="flex items-start gap-2 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-3 py-2 text-xs text-[#525D70]">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <span>{decisionText}</span>
          </div>
        )}

        <div className="pt-1">
          <button
            type="button"
            onClick={onAcknowledgeClick}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59]"
          >
            <span>Open &amp; Acknowledge</span>
            <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
