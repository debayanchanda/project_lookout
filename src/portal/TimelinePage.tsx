import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  EyeOff,
  Loader2,
  MessageSquare,
} from 'lucide-react';
import type { AlertDoc, NoteDoc } from '@contract/types';
import type { WithId } from '@/data/repos';
import { askQuestion, type AskQuestionResult } from '@/timeline/ask';
import {
  formatHomeDateHeading,
  formatHomeTime,
  getHomeDateParts,
  homeWallClockToEpochMs,
  shiftCalendarDate,
} from '@/timeline/timeParse';
import { AlertCard, AnswerBubble, AskBar, EmptyState, NoteRow } from '@/ui';
import { usePortalSession } from './usePortalSession';

type TimelineItem =
  | { kind: 'note'; id: string; at: number; note: WithId<NoteDoc> }
  | { kind: 'alert'; id: string; at: number; alert: WithId<AlertDoc> }
  | { kind: 'privacy'; id: string; at: number; untilAt: number };

interface AskHistoryEntry {
  id: string;
  question: string;
  result: AskQuestionResult;
}

export function TimelinePage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const {
    homeId,
    routeHomeId,
    alerts,
    notes,
    rollups,
    privacyActive,
    privacyUntilMs,
    currentUid,
    repos,
    router,
    config,
    isDemo,
    tz,
    loading,
    nowEpochMs,
  } = usePortalSession();

  // 0 = Today, -1 = Yesterday, etc.
  const [dayOffset, setDayOffset] = useState<number>(0);
  const [highlightedTime, setHighlightedTime] = useState<string | null>(null);
  const [askPending, setAskPending] = useState(false);
  const [askHistory, setAskHistory] = useState<AskHistoryEntry[]>([]);
  const [answerSheetExpanded, setAnswerSheetExpanded] = useState(true);

  const askInputRef = useRef<HTMLInputElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  // Auto-focus Ask input when navigated with ?focusAsk=1
  useEffect(() => {
    if (searchParams.get('focusAsk') === '1') {
      askInputRef.current?.focus();
    }
  }, [searchParams]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const selectedDay = useMemo(() => {
    const todayParts = getHomeDateParts(nowEpochMs, tz);
    const shifted = shiftCalendarDate(
      todayParts.year,
      todayParts.month,
      todayParts.day,
      dayOffset,
    );
    const fromMs = homeWallClockToEpochMs(
      shifted.year,
      shifted.month,
      shifted.day,
      0,
      0,
      0,
      tz,
    );
    const toMs = homeWallClockToEpochMs(
      shifted.year,
      shifted.month,
      shifted.day,
      23,
      59,
      59,
      tz,
      999,
    );
    const heading = formatHomeDateHeading(fromMs + 12 * 3_600_000, tz);
    const label =
      dayOffset === 0 ? 'Today' : dayOffset === -1 ? 'Yesterday' : heading;

    return { fromMs, toMs, heading, label };
  }, [nowEpochMs, tz, dayOffset]);

  const timelineItems = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [];

    for (const note of notes) {
      if (note.detectedAt >= selectedDay.fromMs && note.detectedAt <= selectedDay.toMs) {
        items.push({
          kind: 'note',
          id: `note-item-${note.id}`,
          at: note.detectedAt,
          note,
        });
      }
    }

    for (const alert of alerts) {
      if (alert.detectedAt >= selectedDay.fromMs && alert.detectedAt <= selectedDay.toMs) {
        items.push({
          kind: 'alert',
          id: `alert-item-${alert.id}`,
          at: alert.detectedAt,
          alert,
        });
      }
    }

    if (dayOffset === 0 && privacyActive && privacyUntilMs !== null) {
      items.push({
        kind: 'privacy',
        id: 'privacy-active-span',
        at: nowEpochMs,
        untilAt: privacyUntilMs,
      });
    }

    return items.sort((a, b) => a.at - b.at);
  }, [notes, alerts, selectedDay, dayOffset, privacyActive, privacyUntilMs, nowEpochMs]);

  const handleScrollToTime = (hhmm: string) => {
    const anchorId = `note-${hhmm.replace(':', '')}`;
    setHighlightedTime(hhmm);

    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedTime(null);
    }, 6_000);

    const findAndScroll = () => {
      const el =
        document.getElementById(anchorId) ??
        document.querySelector(`[data-note-time="${hhmm}"]`);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    };

    // If note isn't in current day view, check if it exists in Today and switch
    const existsInCurrent = document.getElementById(anchorId);
    if (!existsInCurrent && dayOffset !== 0) {
      setDayOffset(0);
      window.setTimeout(findAndScroll, 80);
    } else {
      findAndScroll();
    }
  };

  const handleAskSubmit = async (question: string) => {
    if (askPending) return;
    setAskPending(true);
    setAnswerSheetExpanded(true);

    try {
      const result = await askQuestion({
        question,
        origin: 'caregiver_device',
        homeId,
        uid: currentUid,
        tz,
        notes,
        rollups,
        repos,
        askText: (task, input) => router.askText(task, input),
        hubTimeoutMs: isDemo ? 350 : config.ai.askHubTimeoutSec * 1000,
        maxTokens: config.ai.onDeviceMaxTokens,
      });

      setAskHistory((prev) => [
        {
          id: `ask-${Date.now()}`,
          question,
          result,
        },
        ...prev,
      ]);
    } catch {
      setAskHistory((prev) => [
        {
          id: `ask-err-${Date.now()}`,
          question,
          result: {
            answer: 'Could not get an answer right now. Please try again in a moment.',
            noteTimes: [],
            confidence: 'not_found',
            source: 'blocked',
            latencyMs: 0,
            at: Date.now(),
            steps: [],
            rangeLabel: 'today',
            defaultedRange: true,
          },
        },
        ...prev,
      ]);
    } finally {
      setAskPending(false);
    }
  };

  const latestAnswer = askHistory[0] ?? null;

  return (
    <div className="space-y-5">
      {/* Header + Date Switcher */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="page-title text-[#171C26]">
            Timeline &amp; Ask
          </h1>
          <p className="page-intro text-[#525D70]">
            Short activity notes and alerts in home time ({tz}).
          </p>
        </div>

        {/* Date switcher: [‹ Yesterday | Today ›] */}
        <div
          role="group"
          aria-label="Choose day"
          className="inline-flex items-center rounded-full border border-[#E5E1D8] bg-white p-1 shadow-xs"
        >
          <button
            type="button"
            onClick={() => setDayOffset((d) => d - 1)}
            aria-label="Previous day"
            className={`inline-flex min-h-[40px] items-center gap-1 rounded-full px-3.5 text-sm font-semibold transition-colors ${
              dayOffset === -1
                ? 'bg-[#E6F4F1] text-[#0D5F59]'
                : 'text-[#171C26] hover:bg-[#F8F7F4]'
            }`}
          >
            <ChevronLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{dayOffset === 0 ? 'Yesterday' : 'Earlier'}</span>
          </button>

          <span className="h-4 w-px bg-[#E5E1D8]" aria-hidden="true" />

          <button
            type="button"
            disabled={dayOffset >= 0}
            onClick={() => setDayOffset((d) => Math.min(0, d + 1))}
            aria-label="Next day"
            className={`inline-flex min-h-[40px] items-center gap-1 rounded-full px-3.5 text-sm font-semibold transition-colors disabled:opacity-60 ${
              dayOffset === 0
                ? 'bg-[#E6F4F1] text-[#0D5F59]'
                : 'text-[#171C26] hover:bg-[#F8F7F4]'
            }`}
          >
            <span>{dayOffset === 0 ? 'Today' : dayOffset === -1 ? 'Today' : 'Next'}</span>
            <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Selected date caption */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E1D8] py-2.5 text-xs text-[#525D70]">
        <span className="font-semibold text-[#171C26]">
          {selectedDay.label} · {selectedDay.heading}
        </span>
        <span>
          {timelineItems.filter((i) => i.kind === 'note').length} notes ·{' '}
          {timelineItems.filter((i) => i.kind === 'alert').length} alerts
        </span>
      </div>

      {/* Vertical Timeline */}
      {loading && timelineItems.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#525D70]">
          <Loader2 className="h-5 w-5 text-[#0F766E] motion-safe:animate-spin" aria-hidden="true" />
          <span>Loading timeline…</span>
        </div>
      ) : timelineItems.length === 0 ? (
        <EmptyState
          title={`No activity recorded for ${selectedDay.label.toLowerCase()}`}
          description="Activity and alerts from the home computer will appear here."
          actionLabel={dayOffset !== 0 ? 'Jump to Today' : undefined}
          onAction={dayOffset !== 0 ? () => setDayOffset(0) : undefined}
        />
      ) : (
        <ol className="relative space-y-3 border-l-2 border-[#E5E1D8] pl-4 sm:pl-5">
          {timelineItems.map((item) => {
            if (item.kind === 'alert') {
              return (
                <li key={item.id} className="relative">
                  <span
                    className="absolute -left-[23px] top-5 h-3 w-3 rounded-full border-2 border-white bg-rose-600 sm:-left-[27px]"
                    aria-hidden="true"
                  />
                  <AlertCard
                    alert={item.alert}
                    tz={tz}
                    compact
                    onDetails={() =>
                      navigate(`/home/${routeHomeId}/alerts/${item.alert.id}`)
                    }
                  />
                </li>
              );
            }

            if (item.kind === 'privacy') {
              const startStr = formatHomeTime(item.at, tz);
              const untilStr = formatHomeTime(item.untilAt, tz);
              return (
                <li key={item.id} className="relative">
                  <span
                    className="absolute -left-[23px] top-4 h-3 w-3 rounded-full border-2 border-white bg-slate-400 sm:-left-[27px]"
                    aria-hidden="true"
                  />
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-100/90 px-4 py-3 text-sm text-slate-700">
                    <EyeOff className="h-4 w-4 shrink-0 text-slate-600" aria-hidden="true" />
                    <span className="font-mono text-xs font-semibold">
                      {startStr}–{untilStr}
                    </span>
                    <span className="font-medium">
                      Privacy mode active — video hidden, safety alerts still on.
                    </span>
                  </div>
                </li>
              );
            }

            const startHHMM = formatHomeTime(item.note.detectedAt, tz);
            const endHHMM = formatHomeTime(item.note.untilAt, tz);
            const anchorId = `note-${startHHMM.replace(':', '')}`;
            const isNoOneInView =
              item.note.activity.trim().toLowerCase() === 'no one in view';
            const isHighlighted = highlightedTime === startHHMM;

            if (isNoOneInView) {
              return (
                <li key={item.id} id={anchorId} data-note-time={startHHMM} className="relative">
                  <span
                    className="absolute -left-[23px] top-4 h-3 w-3 rounded-full border-2 border-white bg-slate-300 sm:-left-[27px]"
                    aria-hidden="true"
                  />
                  <div
                    className={`rounded-xl border border-dashed px-4 py-3 text-sm transition-colors ${
                      isHighlighted
                        ? 'border-[#0F766E] bg-[#E6F4F1]/50 ring-2 ring-[#0F766E]/25'
                        : 'border-[#D6D1C4] bg-[#F1EFE9]/80 text-[#525D70]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="font-mono text-xs font-semibold text-[#171C26]">
                          {startHHMM === endHHMM ? startHHMM : `${startHHMM}–${endHHMM}`}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-[#171C26]">No one in view</span>
                      </div>
                      <span className="text-xs text-[#525D70]">{item.note.summary}</span>
                    </div>
                  </div>
                </li>
              );
            }

            return (
              <li key={item.id} id={anchorId} className="relative">
                <span
                  className={`absolute -left-[23px] top-4 h-3 w-3 rounded-full border-2 border-white sm:-left-[27px] ${
                    item.note.concern === 'high'
                      ? 'bg-rose-500'
                      : item.note.concern === 'low'
                        ? 'bg-amber-500'
                        : 'bg-[#0F766E]'
                  }`}
                  aria-hidden="true"
                />
                <NoteRow
                  note={item.note}
                  tz={tz}
                  highlighted={isHighlighted}
                />
              </li>
            );
          })}
        </ol>
      )}

      {/* Pinned Bottom Ask Panel + Expandable Answer Sheet */}
      <section
        aria-label="Ask about the day"
        className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-20 rounded-2xl border border-[#E5E1D8] bg-white p-3 shadow-sm floating-chrome sm:p-4 lg:bottom-4"
      >
        {/* Expandable answer sheet */}
        {(latestAnswer || askPending) && (
          <div className="mb-3 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#171C26]">
                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>
                  {askPending
                    ? 'Waiting for answer…'
                    : `Answer (${askHistory.length})`}
                </span>
              </div>
              {latestAnswer && (
                <button
                  type="button"
                  onClick={() => setAnswerSheetExpanded((v) => !v)}
                  className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-[#0F766E] hover:bg-[#E6F4F1]"
                >
                  <span>{answerSheetExpanded ? 'Hide' : 'Show'}</span>
                  {answerSheetExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              )}
            </div>

            {answerSheetExpanded && latestAnswer && (
              <div className="mt-2.5 max-h-[min(18rem,35dvh)] space-y-2.5 overflow-y-auto">
                {askHistory.slice(0, 3).map((entry) => (
                  <AnswerBubble
                    key={entry.id}
                    question={entry.question}
                    answer={entry.result}
                    onTimeClick={handleScrollToTime}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        <AskBar
          inputRef={askInputRef}
          onSubmit={(q) => void handleAskSubmit(q)}
          pending={askPending}
          pendingCaption="Asking the home computer… (switching to cloud in 8 s)"
          showChips
          compactChips
        />
      </section>
    </div>
  );
}

export default TimelinePage;
