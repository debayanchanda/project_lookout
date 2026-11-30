import { useEffect, useId, useState } from 'react';
import { CheckCircle2, Eye, Info, X } from 'lucide-react';
import type { AckOutcome, AlertDoc, Timestamp } from '@contract/types';
import { COPY } from '@/alerts/copy';
import { formatHomeTime } from '@/timeline/timeParse';

export interface AckSheetSavePayload {
  outcome: AckOutcome;
  note: string;
}

export interface AckSheetProps {
  open: boolean;
  alert: Pick<
    AlertDoc,
    | 'title'
    | 'contextLine'
    | 'detectedAt'
    | 'status'
    | 'ackBy'
    | 'ackByName'
    | 'ackAt'
    | 'ackOutcome'
    | 'ackNote'
    | 'alsoSeenBy'
  > & { id?: string };
  currentUid: string;
  tz?: string;
  saving?: boolean;
  onSave: (payload: AckSheetSavePayload) => void | Promise<void>;
  onAlsoSeen?: () => void | Promise<void>;
  onClose: () => void;
}

const MAX_NOTE_LENGTH = 280;

const OUTCOME_OPTIONS: Array<{
  value: AckOutcome;
  label: string;
  hint: string;
}> = [
  {
    value: 'real',
    label: 'Real',
    hint: 'They needed help or a check-in.',
  },
  {
    value: 'false_alarm',
    label: 'False alarm',
    hint: 'Safe movement, no help needed.',
  },
  {
    value: 'other',
    label: 'Other',
    hint: 'Something else happened.',
  },
];

const OUTCOME_DISPLAY: Record<AckOutcome, string> = {
  real: 'Real',
  false_alarm: 'False alarm',
  other: 'Other',
};

function tsToEpochMs(
  ts:
    | Timestamp
    | { toMillis?: () => number; seconds?: number; nanoseconds?: number }
    | number
    | undefined,
): number | undefined {
  if (ts === undefined || ts === null) return undefined;
  if (typeof ts === 'number') return ts;
  if (typeof (ts as { toMillis?: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (typeof ts.seconds === 'number') {
    return ts.seconds * 1000 + Math.floor((ts.nanoseconds ?? 0) / 1_000_000);
  }
  return undefined;
}

export function AckSheet({
  open,
  alert,
  currentUid,
  tz = 'UTC',
  saving = false,
  onSave,
  onAlsoSeen,
  onClose,
}: AckSheetProps) {
  const titleId = useId();
  const noteId = useId();

  const [outcome, setOutcome] = useState<AckOutcome>(alert.ackOutcome ?? 'real');
  const [note, setNote] = useState<string>(alert.ackNote ?? '');

  useEffect(() => {
    if (open) {
      setOutcome(alert.ackOutcome ?? 'real');
      setNote(alert.ackNote ?? '');
    }
  }, [open, alert.id, alert.ackOutcome, alert.ackNote]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, saving, onClose]);

  if (!open) return null;

  const isAckedByOther = Boolean(alert.ackBy && alert.ackBy !== currentUid);
  const isAckedBySelf = Boolean(alert.ackBy && alert.ackBy === currentUid);

  const ackEpoch = tsToEpochMs(alert.ackAt) ?? alert.detectedAt;
  const ackTimeLabel = formatHomeTime(ackEpoch, tz);
  const handledBanner = COPY.alreadyHandled(
    alert.ackByName || 'another caregiver',
    ackTimeLabel,
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    void onSave({
      outcome,
      note: note.trim().slice(0, MAX_NOTE_LENGTH),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#171C26]/50 p-3 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div
        data-guide="ack-form" role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-[#E5E1D8] bg-white p-5 text-[#171C26] shadow-xl sm:p-6"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id={titleId} className="text-lg font-semibold tracking-tight text-[#171C26]">
              {isAckedByOther
                ? 'Alert status'
                : isAckedBySelf
                  ? 'Update acknowledgement'
                  : 'Acknowledge alert'}
            </h2>
            <p className="mt-0.5 text-sm text-[#525D70]">{alert.title}</p>
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={onClose}
            disabled={saving}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#525D70] transition-colors hover:bg-[#F1EFE9] hover:text-[#171C26]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Already handled by another caregiver */}
        {isAckedByOther ? (
          <div className="mt-4 space-y-4">
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-medium text-emerald-950"
            >
              <CheckCircle2
                className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700"
                aria-hidden="true"
              />
              <span>{handledBanner}</span>
            </div>

            {(alert.ackOutcome || alert.ackNote) && (
              <div className="rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] p-3.5 text-sm">
                {alert.ackOutcome && (
                  <p>
                    <span className="text-[#525D70]">Outcome: </span>
                    <strong className="font-semibold text-[#171C26]">
                      {OUTCOME_DISPLAY[alert.ackOutcome]}
                    </strong>
                  </p>
                )}
                {alert.ackNote && (
                  <p className="mt-1.5 text-[#171C26]">{alert.ackNote}</p>
                )}
              </div>
            )}

            {alert.alsoSeenBy && alert.alsoSeenBy.length > 0 && (
              <p className="text-xs text-[#525D70]">
                Also seen by:{' '}
                {alert.alsoSeenBy.map((entry) => entry.name).join(', ')}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
              {onAlsoSeen && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void onAlsoSeen()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:opacity-60"
                >
                  <Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Also seen</span>
                </button>
              )}
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
              >
                Close
              </button>
            </div>
          </div>
        ) : (
          <form data-guide="ack-save" onSubmit={handleSubmit} className="mt-4 space-y-4">
            {isAckedBySelf && (
              <div className="flex items-start gap-2 rounded-xl border border-[#99D5C9] bg-[#E6F4F1] p-3 text-xs text-[#0D5F59]">
                <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  You acknowledged this alert at {ackTimeLabel}. You can update the outcome or add a note below.
                </span>
              </div>
            )}

            {/* Outcome radio group */}
            <fieldset>
              <legend className="text-sm font-semibold text-[#171C26]">What happened?</legend>
              <div
                role="radiogroup"
                aria-label="Alert outcome"
                className="mt-2 grid gap-2"
              >
                {OUTCOME_OPTIONS.map((opt) => {
                  const selected = outcome === opt.value;
                  return (
                    <label
                      key={opt.value}
                      className={`flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                        selected
                          ? 'border-[#0F766E] bg-[#E6F4F1]/60'
                          : 'border-[#E5E1D8] bg-white hover:bg-[#F8F7F4]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="ack-outcome"
                        value={opt.value}
                        checked={selected}
                        onChange={() => setOutcome(opt.value)}
                        className="mt-1 h-4 w-4 accent-[#0F766E]"
                      />
                      <span className="flex flex-col">
                        <span className="text-sm font-semibold text-[#171C26]">
                          {opt.label}
                        </span>
                        <span className="text-xs text-[#525D70]">{opt.hint}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            {/* Optional note */}
            <div>
              <div className="flex items-center justify-between">
                <label htmlFor={noteId} className="text-sm font-semibold text-[#171C26]">
                  Note <span className="font-normal text-[#525D70]">(optional)</span>
                </label>
                <span className="font-mono text-xs text-[#525D70]">
                  {note.length} / {MAX_NOTE_LENGTH}
                </span>
              </div>
              <textarea
                id={noteId}
                rows={3}
                maxLength={MAX_NOTE_LENGTH}
                value={note}
                onChange={(e) => setNote(e.target.value.slice(0, MAX_NOTE_LENGTH))}
                placeholder="e.g. Called her, she bent down to pick up her glasses."
                className="mt-1.5 w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/50 px-3.5 py-2.5 text-sm text-[#171C26] placeholder:text-[#525D70]/70 focus:border-[#0F766E] focus:bg-white"
              />
            </div>

            {/* Buttons */}
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={saving}
                onClick={onClose}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:opacity-60"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{saving ? 'Saving…' : 'Save'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
