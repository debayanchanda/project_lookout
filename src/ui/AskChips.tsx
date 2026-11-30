import { Sparkles } from 'lucide-react';

export const DEFAULT_ASK_CHIPS: readonly string[] = [
  'When did she last eat?',
  'Anything unusual this morning?',
  'Summarise her day',
  'Why did you alert me?',
];

export interface AskChipsProps {
  chips?: readonly string[];
  onSelect: (question: string) => void;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
}

export function AskChips({
  chips = DEFAULT_ASK_CHIPS,
  onSelect,
  disabled = false,
  compact = false,
  className = '',
}: AskChipsProps) {
  if (chips.length === 0) return null;

  return (
    <div
      role="group"
      aria-label="Suggested questions"
      className={`flex items-center gap-2 ${compact ? 'overflow-x-auto p-1 sm:flex-wrap sm:overflow-visible' : 'flex-wrap'} ${className}`}
    >
      {chips.map((chip) => (
        <button
          key={chip}
          type="button"
          disabled={disabled}
          onClick={() => onSelect(chip)}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-white px-3.5 py-2 text-xs font-medium text-[#171C26] transition-colors hover:border-[#0F766E]/50 hover:bg-[#E6F4F1]/60 hover:text-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
          <span>{chip}</span>
        </button>
      ))}
    </div>
  );
}
