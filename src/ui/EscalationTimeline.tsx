import { useEffect, useRef, useState } from 'react';
import { BellRing, CheckCircle2, Clock, Repeat, Users } from 'lucide-react';

export interface EscalationTimelineProps {
  level?: 0 | 1 | 2;
  autoDemo?: boolean;
  speedMultiplier?: number;
  acknowledged?: boolean;
  acknowledgedBy?: string;
  onAcknowledge?: () => void;
  onLevelChange?: (level: 0 | 1 | 2) => void;
  className?: string;
}

interface StepDef {
  level: 0 | 1 | 2;
  minuteMark: number;
  timeLabel: string;
  title: string;
  detail: string;
  Icon: typeof BellRing;
}

const STEPS: StepDef[] = [
  {
    level: 0,
    minuteMark: 0,
    timeLabel: '0 min',
    title: 'Main caregiver',
    detail: 'Immediate notification sent to primary contact.',
    Icon: BellRing,
  },
  {
    level: 1,
    minuteMark: 2,
    timeLabel: '2 min',
    title: 'Re-send notice',
    detail: 'Follow-up alert sent if no one has acknowledged.',
    Icon: Repeat,
  },
  {
    level: 2,
    minuteMark: 5,
    timeLabel: '5 min',
    title: 'Backup contacts',
    detail: 'Backup family members notified to check in.',
    Icon: Users,
  },
];

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function levelFromSimSec(simSec: number): 0 | 1 | 2 {
  if (simSec >= 300) return 2;
  if (simSec >= 120) return 1;
  return 0;
}

function formatSimClock(simSec: number): string {
  const clamped = Math.max(0, Math.min(300, Math.floor(simSec)));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function EscalationTimeline({
  level,
  autoDemo = false,
  speedMultiplier = 10,
  acknowledged = false,
  acknowledgedBy,
  onAcknowledge,
  onLevelChange,
  className = '',
}: EscalationTimelineProps) {
  const reducedMotion = prefersReducedMotion();
  const [simSec, setSimSec] = useState(0);
  const [demoLevel, setDemoLevel] = useState<0 | 1 | 2>(level ?? 0);
  const startMonoRef = useRef<number | null>(null);
  const lastReportedLevelRef = useRef<0 | 1 | 2>(level ?? 0);

  // Sync controlled level when provided and not in autoDemo
  useEffect(() => {
    if (level !== undefined && !autoDemo) {
      setDemoLevel(level);
    }
  }, [level, autoDemo]);

  // Accelerated 10x monotonic demo clock (disabled when acknowledged or prefers-reduced-motion)
  useEffect(() => {
    if (!autoDemo || acknowledged || reducedMotion) {
      return;
    }

    const nowFn = () =>
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    startMonoRef.current = nowFn();

    const timer = window.setInterval(() => {
      if (startMonoRef.current === null) return;
      const elapsedRealSec = (nowFn() - startMonoRef.current) / 1000;
      const simulated = Math.min(300, elapsedRealSec * speedMultiplier);
      setSimSec(simulated);
      const nextLevel = levelFromSimSec(simulated);
      if (nextLevel !== lastReportedLevelRef.current) {
        lastReportedLevelRef.current = nextLevel;
        setDemoLevel(nextLevel);
        onLevelChange?.(nextLevel);
      }
    }, 250);

    return () => window.clearInterval(timer);
  }, [autoDemo, acknowledged, reducedMotion, speedMultiplier, onLevelChange]);

  const activeLevel: 0 | 1 | 2 = autoDemo && !reducedMotion ? demoLevel : (level ?? demoLevel);
  const progressPct = acknowledged
    ? (activeLevel / 2) * 100
    : autoDemo && !reducedMotion
      ? Math.min(100, (simSec / 300) * 100)
      : (activeLevel / 2) * 100;

  return (
    <section
      aria-label="Alert escalation timeline"
      className={`rounded-2xl border border-[#E5E1D8] bg-white p-4 text-[#171C26] shadow-xs sm:p-5 ${className}`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold tracking-tight text-[#171C26]">
            Escalation chain
          </h3>
          {autoDemo && !acknowledged && (
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#525D70]">
              <Clock className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
              {reducedMotion ? (
                <span>Reduced motion active · static escalation steps</span>
              ) : (
                <span>
                  Demo clock ({speedMultiplier}×):{' '}
                  <strong className="font-mono text-[#171C26]">
                    {formatSimClock(simSec)} / 5:00
                  </strong>
                </span>
              )}
            </p>
          )}
        </div>

        {acknowledged ? (
          <span
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-900"
          >
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Escalation stopped
              {acknowledgedBy ? ` · Acknowledged by ${acknowledgedBy}` : ' · Acknowledged'}
            </span>
          </span>
        ) : (
          onAcknowledge && (
            <button
              type="button"
              onClick={onAcknowledge}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59]"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Acknowledge</span>
            </button>
          )
        )}
      </div>

      {/* Progress track */}
      <div
        className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-[#F1EFE9]"
        aria-hidden="true"
      >
        <div
          className={`h-full rounded-full ${
            acknowledged ? 'bg-emerald-600' : 'bg-[#0F766E]'
          } ${reducedMotion ? '' : 'transition-[width] duration-300 ease-linear'}`}
          style={{ width: `${Math.max(4, progressPct)}%` }}
        />
      </div>

      {/* Steps */}
      <ol className="mt-4 grid gap-3 sm:grid-cols-3">
        {STEPS.map((step) => {
          const Icon = step.Icon;
          const isReached = step.level <= activeLevel;
          const isCurrent = step.level === activeLevel && !acknowledged;
          const isCompleted = step.level < activeLevel || (acknowledged && step.level <= activeLevel);

          return (
            <li
              key={step.level}
              aria-current={isCurrent ? 'step' : undefined}
              className={`rounded-xl border p-3 transition-colors ${
                isCurrent
                  ? 'border-[#0F766E] bg-[#E6F4F1]/60'
                  : isCompleted
                    ? 'border-emerald-200 bg-emerald-50/50'
                    : 'border-[#E5E1D8] bg-[#F8F7F4]/60 opacity-80'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[#525D70]">
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isCurrent
                        ? 'text-[#0F766E]'
                        : isCompleted
                          ? 'text-emerald-700'
                          : 'text-[#525D70]'
                    }`}
                    aria-hidden="true"
                  />
                  <span>{step.timeLabel}</span>
                </span>
                {isCompleted ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Sent</span>
                  </span>
                ) : isCurrent ? (
                  <span className="rounded-full bg-[#0F766E] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                    Active
                  </span>
                ) : (
                  <span className="text-[11px] text-[#525D70]">
                    {acknowledged ? 'Cancelled' : 'Pending'}
                  </span>
                )}
              </div>
              <p
                className={`mt-1.5 text-sm font-semibold ${
                  isReached ? 'text-[#171C26]' : 'text-[#525D70]'
                }`}
              >
                {step.title}
              </p>
              <p className="mt-0.5 text-xs leading-snug text-[#525D70]">{step.detail}</p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
