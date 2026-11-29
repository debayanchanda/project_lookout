import { Activity, AlertTriangle, EyeOff, WifiOff } from 'lucide-react';
import type { HubState } from '@contract/types';

export interface StatusPillProps {
  state: HubState;
  privacyUntilLabel?: string;
  fps?: number;
  dark?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

const STATE_CONFIG: Record<
  HubState,
  {
    label: string;
    Icon: typeof Activity;
    lightClass: string;
    darkClass: string;
    dotClass: string;
  }
> = {
  monitoring: {
    label: 'Monitoring',
    Icon: Activity,
    lightClass: 'border-emerald-200 bg-emerald-50 text-emerald-900',
    darkClass: 'border-emerald-500/40 bg-emerald-950/70 text-emerald-200',
    dotClass: 'bg-emerald-500',
  },
  limited: {
    label: 'Coverage limited',
    Icon: AlertTriangle,
    lightClass: 'border-amber-300 bg-amber-50 text-amber-950',
    darkClass: 'border-amber-500/40 bg-amber-950/70 text-amber-200',
    dotClass: 'bg-amber-500',
  },
  offline: {
    label: 'Offline',
    Icon: WifiOff,
    lightClass: 'border-rose-300 bg-rose-50 text-rose-900',
    darkClass: 'border-rose-500/40 bg-rose-950/70 text-rose-200',
    dotClass: 'bg-rose-500',
  },
  privacy: {
    label: 'Privacy mode',
    Icon: EyeOff,
    lightClass: 'border-slate-300 bg-slate-100 text-slate-800',
    darkClass: 'border-slate-600 bg-slate-800/80 text-slate-200',
    dotClass: 'bg-slate-400',
  },
};

export function StatusPill({
  state,
  privacyUntilLabel,
  fps,
  dark = false,
  size = 'md',
  className = '',
}: StatusPillProps) {
  const cfg = STATE_CONFIG[state];
  const Icon = cfg.Icon;
  const label =
    state === 'privacy' && privacyUntilLabel
      ? `Privacy until ${privacyUntilLabel}`
      : cfg.label;

  const showFps =
    typeof fps === 'number' && Number.isFinite(fps) && state !== 'offline';

  return (
    <span
      role="status"
      aria-label={showFps ? `${label}, ${Math.round(fps)} frames per second` : label}
      className={`inline-flex items-center gap-1.5 rounded-full border font-medium leading-none whitespace-nowrap ${
        size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-xs sm:text-sm'
      } ${dark ? cfg.darkClass : cfg.lightClass} ${className}`}
    >
      <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
        {state === 'monitoring' && (
          <span
            className={`absolute inline-flex h-full w-full rounded-full opacity-60 motion-safe:animate-ping ${cfg.dotClass}`}
          />
        )}
        <span className={`relative inline-flex h-2 w-2 rounded-full ${cfg.dotClass}`} />
      </span>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
      {showFps && (
        <span
          className={`ml-1 border-l pl-1.5 font-mono text-[11px] opacity-85 ${
            dark ? 'border-white/20' : 'border-current/25'
          }`}
        >
          {Math.round(fps)} fps
        </span>
      )}
    </span>
  );
}
