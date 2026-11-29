import { Activity, Ban, Cloud, Cpu } from 'lucide-react';
import type { InferenceRoute } from '@contract/types';
import { ROUTE_LABELS } from '@/alerts/copy';

export interface RouteBadgeProps {
  route: InferenceRoute;
  compact?: boolean;
  dark?: boolean;
  className?: string;
}

const ROUTE_STYLE: Record<
  InferenceRoute,
  {
    Icon: typeof Cpu;
    lightClass: string;
    darkClass: string;
  }
> = {
  on_device: {
    Icon: Cpu,
    lightClass: 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]',
    darkClass: 'border-teal-500/45 bg-teal-950/75 text-teal-200',
  },
  in_cloud: {
    Icon: Cloud,
    lightClass: 'border-indigo-200 bg-indigo-50 text-indigo-900',
    darkClass: 'border-indigo-400/45 bg-indigo-950/75 text-indigo-200',
  },
  pose_only: {
    Icon: Activity,
    lightClass: 'border-[#D6D1C4] bg-[#F1EFE9] text-[#334155]',
    darkClass: 'border-slate-600 bg-slate-800/80 text-slate-200',
  },
  blocked: {
    Icon: Ban,
    lightClass: 'border-rose-300 bg-rose-50 text-rose-900',
    darkClass: 'border-rose-500/45 bg-rose-950/75 text-rose-200',
  },
};

export function RouteBadge({
  route,
  compact = false,
  dark = false,
  className = '',
}: RouteBadgeProps) {
  const { Icon, lightClass, darkClass } = ROUTE_STYLE[route];
  const label = ROUTE_LABELS[route];

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border font-medium leading-none whitespace-nowrap ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
      } ${dark ? darkClass : lightClass} ${className}`}
    >
      <Icon className={compact ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0'} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
