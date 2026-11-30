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
    lightClass: 'text-[#0D5F59]',
    darkClass: 'text-teal-200',
  },
  in_cloud: {
    Icon: Cloud,
    lightClass: 'text-indigo-900',
    darkClass: 'text-indigo-200',
  },
  pose_only: {
    Icon: Activity,
    lightClass: 'text-[#334155]',
    darkClass: 'text-slate-200',
  },
  blocked: {
    Icon: Ban,
    lightClass: 'text-rose-900',
    darkClass: 'text-rose-200',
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
      className={`inline-flex items-center gap-1.5 font-medium leading-none whitespace-nowrap ${
        compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs'
      } ${dark ? darkClass : lightClass} ${className}`}
    >
      <Icon className={compact ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5 shrink-0'} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
