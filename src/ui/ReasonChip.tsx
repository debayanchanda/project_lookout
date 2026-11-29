import { useId, useState } from 'react';
import {
  Clock,
  FileText,
  GitCompareArrows,
  HelpCircle,
  Laptop,
  Lock,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import type { EscalationReason } from '@contract/types';
import { REASON_SHORT_LABELS, REASON_TOOLTIPS } from '@/alerts/copy';

export interface ReasonChipProps {
  reason: EscalationReason;
  dark?: boolean;
  className?: string;
}

const REASON_ICONS: Record<EscalationReason, typeof HelpCircle> = {
  unclear: HelpCircle,
  disagrees_with_pose: GitCompareArrows,
  flips: RefreshCw,
  no_on_device: Laptop,
  on_device_busy: Clock,
  too_long: FileText,
  caregiver_device: Smartphone,
  policy_blocked: Lock,
};

export function ReasonChip({ reason, dark = false, className = '' }: ReasonChipProps) {
  const [open, setOpen] = useState(false);
  const tooltipId = useId();
  const Icon = REASON_ICONS[reason];
  const shortLabel = REASON_SHORT_LABELS[reason];
  const tooltip = REASON_TOOLTIPS[reason];

  return (
    <span
      className={`relative inline-flex items-center ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        title={tooltip}
        aria-label={`${shortLabel}: ${tooltip}`}
        aria-describedby={open ? tooltipId : undefined}
        aria-expanded={open}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            setOpen(false);
          }
        }}
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F766E] ${
          dark
            ? 'border-amber-400/35 bg-amber-950/60 text-amber-200 hover:bg-amber-900/70'
            : 'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100'
        }`}
      >
        <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{shortLabel}</span>
      </button>

      {open && (
        <span
          id={tooltipId}
          role="tooltip"
          className={`pointer-events-none absolute bottom-full left-1/2 z-30 mb-1.5 w-max max-w-[240px] -translate-x-1/2 rounded-lg border px-2.5 py-1.5 text-xs leading-snug shadow-md ${
            dark
              ? 'border-slate-600 bg-slate-900 text-slate-100'
              : 'border-[#E5E1D8] bg-[#171C26] text-white'
          }`}
        >
          {tooltip}
        </span>
      )}
    </span>
  );
}
