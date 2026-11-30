import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  actionLabel?: string;
  onAction?: () => void;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  className?: string;
}

export function EmptyState({
  title,
  description,
  icon,
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  className = '',
}: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center rounded-2xl border border-[#E5E1D8] bg-white px-6 py-10 text-center text-[#171C26] ${className}`}
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#99D5C9] bg-[#E6F4F1] text-[#0F766E]">
        {icon ?? <ShieldCheck className="h-6 w-6" aria-hidden="true" />}
      </div>

      <h3 className="mt-4 text-base font-semibold tracking-tight text-[#171C26]">
        {title}
      </h3>

      {description && (
        <p className="mt-1.5 max-w-md text-sm leading-relaxed text-[#525D70]">
          {description}
        </p>
      )}

      {(actionLabel || secondaryActionLabel) && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          {actionLabel && onAction && (
            <button
              type="button"
              onClick={onAction}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#0F766E] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59]"
            >
              {actionLabel}
            </button>
          )}
          {secondaryActionLabel && onSecondaryAction && (
            <button
              type="button"
              onClick={onSecondaryAction}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
            >
              {secondaryActionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
