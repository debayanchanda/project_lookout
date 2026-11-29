import { Clock, Info, MessageCircle, ShieldCheck } from 'lucide-react';
import type { Decision } from '@contract/types';
import { DECISION_LABELS, DEMO_PREVIEW_BANNER } from '@/alerts/copy';
import { formatHomeTime } from '@/timeline/timeParse';

export interface ChatPreviewProps {
  homeName: string;
  title: string;
  contextLine: string;
  detectedAt: number;
  decision?: Decision;
  tz?: string;
  thumbnailUrl?: string | null;
  allowThumbnail?: boolean;
  className?: string;
}

export function ChatPreview({
  homeName,
  title,
  contextLine,
  detectedAt,
  decision,
  tz = 'UTC',
  thumbnailUrl,
  allowThumbnail = true,
  className = '',
}: ChatPreviewProps) {
  const homeTime = formatHomeTime(detectedAt, tz);
  const decisionText = decision ? DECISION_LABELS[decision] : null;
  const displayContextLine =
    decisionText && contextLine.trim() === decisionText
      ? ''
      : decisionText && contextLine.endsWith(` · ${decisionText}`)
        ? contextLine.slice(0, -(decisionText.length + 3))
        : contextLine;
  const showImage = Boolean(thumbnailUrl && allowThumbnail);

  return (
    <section
      aria-label="Chat alert preview"
      className={`overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white text-[#171C26] shadow-xs ${className}`}
    >
      {/* Demo preview banner */}
      <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-950">
        <Info className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
        <span>{DEMO_PREVIEW_BANNER}</span>
      </div>

      {/* Generic messaging header (zero third-party logos) */}
      <div className="flex items-center justify-between gap-2 border-b border-[#E5E1D8] bg-[#F8F7F4]/90 px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#E6F4F1] text-[#0F766E]">
            <MessageCircle className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm font-semibold leading-tight text-[#171C26]">{homeName}</p>
            <p className="text-[11px] text-[#525D70]">Family safety alert chat</p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#525D70]">
          <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{homeTime}</span>
        </span>
      </div>

      {/* Incoming message bubble */}
      <div className="bg-[#F8F7F4]/50 p-4">
        <div className="max-w-md rounded-2xl rounded-tl-sm border border-[#E5E1D8] bg-white p-3.5 shadow-xs">
          {showImage && thumbnailUrl && (
            <img
              src={thumbnailUrl}
              alt={`Alert snapshot for ${title}`}
              className="mb-3 max-h-40 w-full rounded-xl border border-[#E5E1D8] object-cover"
            />
          )}

          <p className="text-sm font-semibold text-[#171C26]">{title}</p>
          {displayContextLine && (
            <p className="mt-1 text-sm leading-relaxed text-[#525D70]">{displayContextLine}</p>
          )}

          {decisionText && (
            <p className="mt-2.5 flex items-start gap-1.5 border-t border-[#E5E1D8]/80 pt-2 text-xs text-[#525D70]">
              <ShieldCheck
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0F766E]"
                aria-hidden="true"
              />
              <span>{decisionText}</span>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
