import { useEffect, useId, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  confirmMatchText?: string;
  confirmMatchLabel?: string;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  confirmMatchText,
  confirmMatchLabel,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();
  const inputId = useId();
  const [typed, setTyped] = useState('');

  useEffect(() => {
    if (open) {
      setTyped('');
    }
  }, [open, confirmMatchText]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const requiresMatch = Boolean(confirmMatchText && confirmMatchText.length > 0);
  const matchSatisfied = !requiresMatch || typed.trim() === confirmMatchText?.trim();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !matchSatisfied) return;
    void onConfirm();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#171C26]/50 p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-[#E5E1D8] bg-white p-5 text-[#171C26] shadow-xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            {destructive && (
              <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-700 border border-rose-200">
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              </span>
            )}
            <div>
              <h2 id={titleId} className="text-lg font-semibold tracking-tight text-[#171C26]">
                {title}
              </h2>
              <p id={descId} className="mt-1 text-sm leading-relaxed text-[#525D70]">
                {description}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close dialog"
            disabled={busy}
            onClick={onCancel}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#525D70] hover:bg-[#F1EFE9] hover:text-[#171C26]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {requiresMatch && confirmMatchText && (
            <div>
              <label htmlFor={inputId} className="block text-sm font-medium text-[#171C26]">
                {confirmMatchLabel ?? `Type "${confirmMatchText}" to confirm`}
              </label>
              <input
                id={inputId}
                type="text"
                autoComplete="off"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={confirmMatchText}
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              disabled={busy || !matchSatisfied}
              className={`inline-flex min-h-[44px] items-center justify-center rounded-xl px-5 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                destructive
                  ? 'bg-rose-700 hover:bg-rose-800'
                  : 'bg-[#0F766E] hover:bg-[#0D5F59]'
              }`}
            >
              {busy ? 'Working…' : confirmLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
