import { useEffect, useRef } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from 'lucide-react';

export type ToastVariant = 'info' | 'success' | 'warning' | 'error';

export interface ToastProps {
  open: boolean;
  message: string;
  title?: string;
  variant?: ToastVariant;
  actionLabel?: string;
  onAction?: () => void;
  onDismiss?: () => void;
  durationMs?: number;
  className?: string;
}

const VARIANT_CONFIG: Record<
  ToastVariant,
  {
    Icon: typeof Info;
    boxClass: string;
    iconClass: string;
  }
> = {
  info: {
    Icon: Info,
    boxClass: 'border-[#99D5C9] bg-white text-[#171C26]',
    iconClass: 'text-[#0F766E]',
  },
  success: {
    Icon: CheckCircle2,
    boxClass: 'border-emerald-300 bg-emerald-50 text-emerald-950',
    iconClass: 'text-emerald-700',
  },
  warning: {
    Icon: AlertTriangle,
    boxClass: 'border-amber-300 bg-amber-50 text-amber-950',
    iconClass: 'text-amber-700',
  },
  error: {
    Icon: AlertOctagon,
    boxClass: 'border-rose-300 bg-rose-50 text-rose-950',
    iconClass: 'text-rose-700',
  },
};

export function Toast({
  open,
  message,
  title,
  variant = 'info',
  actionLabel,
  onAction,
  onDismiss,
  durationMs,
  className = '',
}: ToastProps) {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    if (!open || !durationMs || durationMs <= 0) return;
    const timer = window.setTimeout(() => {
      dismissRef.current?.();
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [open, durationMs, message]);

  if (!open) return null;

  const { Icon, boxClass, iconClass } = VARIANT_CONFIG[variant];
  const isAssertive = variant === 'error';

  return (
    <div
      role={isAssertive ? 'alert' : 'status'}
      aria-live={isAssertive ? 'assertive' : 'polite'}
      className={`flex items-start gap-3 rounded-2xl border px-4 py-3 shadow-md ${boxClass} ${className}`}
    >
      <Icon className={`mt-0.5 h-5 w-5 shrink-0 ${iconClass}`} aria-hidden="true" />

      <div className="min-w-0 flex-1 text-sm">
        {title && <p className="font-semibold leading-snug">{title}</p>}
        <p className="leading-relaxed">{message}</p>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={onAction}
            className="inline-flex min-h-[44px] items-center rounded-xl px-3 text-xs font-semibold text-[#0F766E] hover:bg-[#E6F4F1]"
          >
            {actionLabel}
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={onDismiss}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl opacity-75 transition-opacity hover:opacity-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
