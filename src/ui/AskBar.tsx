import { useId, useState, type Ref } from 'react';
import { Loader2, Send } from 'lucide-react';
import { AskChips, DEFAULT_ASK_CHIPS } from './AskChips';

export interface AskBarProps {
  onSubmit: (question: string) => void;
  chips?: readonly string[];
  showChips?: boolean;
  pending?: boolean;
  pendingCaption?: string;
  placeholder?: string;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  compactChips?: boolean;
  className?: string;
}

export function AskBar({
  onSubmit,
  chips = DEFAULT_ASK_CHIPS,
  showChips = true,
  pending = false,
  pendingCaption = 'Asking the home computer… Cloud fallback in 8 s.',
  placeholder = 'Ask about her day…',
  disabled = false,
  inputRef,
  compactChips = false,
  className = '',
}: AskBarProps) {
  const [value, setValue] = useState('');
  const inputId = useId();
  const isBusy = pending || disabled;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || isBusy) return;
    onSubmit(trimmed);
    setValue('');
  };

  const handleChipSelect = (q: string) => {
    if (isBusy) return;
    setValue('');
    onSubmit(q);
  };

  return (
    <div className={`space-y-2.5 ${className}`}>
      {showChips && chips.length > 0 && (
        <AskChips
          chips={chips}
          onSelect={handleChipSelect}
          disabled={isBusy}
          compact={compactChips}
        />
      )}

      <form onSubmit={handleSubmit} className="flex items-stretch gap-2" aria-label="Ask about the day">
        <label htmlFor={inputId} className="sr-only">
          Ask about the day
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={isBusy}
          placeholder={placeholder}
          className="min-h-11 min-w-0 flex-1 rounded-full border border-[#E5E1D8] bg-white px-4 text-base text-[#171C26] sm:text-sm placeholder:text-[#525D70]/80 focus:border-[#0F766E] disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={isBusy || value.trim().length === 0}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-full bg-[#0F766E] px-3.5 sm:px-5 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? (
            <Loader2 className="h-4 w-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>Ask</span>
        </button>
      </form>

      {pending && (
        <p
          role="status"
          aria-live="polite"
          className="flex items-center gap-2 text-xs font-medium text-[#525D70]"
        >
          <Loader2
            className="h-3.5 w-3.5 shrink-0 text-[#0F766E] motion-safe:animate-spin"
            aria-hidden="true"
          />
          <span>{pendingCaption}</span>
        </p>
      )}
    </div>
  );
}
