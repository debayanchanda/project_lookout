import { ShieldAlert } from 'lucide-react';
import { DISCLAIMER_TEXT } from '@/alerts/copy';

interface DisclaimerProps {
  compact?: boolean;
  className?: string;
}

export function Disclaimer({ compact = false, className = '' }: DisclaimerProps) {
  return (
    <div
      role="note"
      aria-label="Safety disclaimer"
      className={`flex items-start gap-2.5 rounded-xl text-[#525D70] ${
        compact
          ? 'text-xs leading-relaxed'
          : 'border border-[#E5E1D8] bg-[#F1EFE9]/65 px-4 py-3 text-xs leading-relaxed sm:text-sm'
      } ${className}`}
    >
      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]/80" aria-hidden="true" />
      <p className="leading-relaxed">{DISCLAIMER_TEXT}</p>
    </div>
  );
}
