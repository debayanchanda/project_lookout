import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  AlertOctagon,
  CheckCircle2,
  Clock,
  Edit3,
  FileText,
  FlaskConical,
  Lock,
  PauseCircle,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { NoteDoc } from '@contract/types';
import type { DetectorEvent, RuleDoc, RuleState } from '@/types/app';
import { BUILT_IN_RULES, testRuleAgainstEvents } from '@/rules/engine';
import { ConfirmDialog, EmptyState, Toast, type ToastVariant } from '@/ui';
import { usePortalSession } from '../usePortalSession';

const RULE_STATE_STYLE: Record<
  RuleState,
  { label: string; Icon: typeof CheckCircle2; cls: string }
> = {
  active: {
    label: 'Active',
    Icon: CheckCircle2,
    cls: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  },
  paused: {
    label: 'Paused',
    Icon: PauseCircle,
    cls: 'border-slate-300 bg-slate-100 text-slate-800',
  },
  needs_clarification: {
    label: 'Needs clarification',
    Icon: AlertCircle,
    cls: 'border-amber-300 bg-amber-50 text-amber-950',
  },
  draft: {
    label: 'Draft',
    Icon: FileText,
    cls: 'border-indigo-200 bg-indigo-50 text-indigo-900',
  },
  error: {
    label: 'Error',
    Icon: AlertOctagon,
    cls: 'border-rose-300 bg-rose-50 text-rose-900',
  },
};

function notesToRecentEvents(notes: NoteDoc[]): DetectorEvent[] {
  if (notes.length === 0) return [];
  const sorted = [...notes].sort((a, b) => a.detectedAt - b.detectedAt);
  const latestMs = sorted[sorted.length - 1]!.untilAt;
  const now = Date.now();
  const windowEnd = now - latestMs < 30 * 60_000 ? now : latestMs;
  const windowStart = windowEnd - 30 * 60_000;
  const recent = sorted.filter((n) => n.untilAt >= windowStart && n.detectedAt <= windowEnd);
  const source = recent.length > 0 ? recent : sorted.slice(-10);

  const events: DetectorEvent[] = [];
  for (const n of source) {
    if (n.activity.trim().toLowerCase() === 'no one in view') {
      events.push({
        type: 'absence',
        trackId: 'person-1',
        t: n.detectedAt,
        detectedAt: n.detectedAt,
        zone: n.zone,
        absenceMin: Math.max(1, Math.round((n.untilAt - n.detectedAt) / 60_000)),
      });
    } else {
      events.push({
        type: 'zone_entry',
        trackId: 'person-1',
        t: n.detectedAt,
        detectedAt: n.detectedAt,
        zone: n.zone,
        posture: n.posture,
      });
      const durMin = Math.round((n.untilAt - n.detectedAt) / 60_000);
      if (durMin >= 5 && (n.posture === 'sitting' || n.posture === 'lying')) {
        events.push({
          type: 'still_too_long',
          trackId: 'person-1',
          t: n.untilAt,
          detectedAt: n.untilAt,
          zone: n.zone,
          posture: n.posture,
          stillMin: durMin,
        });
      }
    }
  }
  return events;
}

export function RulesListPage() {
  const navigate = useNavigate();
  const { homeId, routeHomeId, rules, notes, repos, tz, currentUid } = usePortalSession();

  const [deleteTarget, setDeleteTarget] = useState<RuleDoc | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [testResults, setTestResults] = useState<
    Record<string, { count: number; times: string[] }>
  >({});
  const [toast, setToast] = useState<{
    open: boolean;
    message: string;
    variant: ToastVariant;
  }>({ open: false, message: '', variant: 'info' });

  const { builtInRules, customRules } = useMemo(() => {
    const byId = new Map(rules.map((r) => [r.id, r]));
    const builtIns = BUILT_IN_RULES.map((base) => {
      const override = byId.get(base.id);
      if (!override) return base;
      // Enforce built-in lock invariant even if stored document omits flags
      return {
        ...base,
        ...override,
        builtIn: true,
        locked: base.locked,
      };
    });
    const builtInIds = new Set(BUILT_IN_RULES.map((r) => r.id));
    const customs = rules.filter((r) => !r.builtIn && !builtInIds.has(r.id));
    return { builtInRules: builtIns, customRules: customs };
  }, [rules]);

  const handleToggleRule = async (rule: RuleDoc) => {
    if (rule.locked) return;
    if (
      rule.state === 'needs_clarification' ||
      (rule.compiled?.clauses?.length ?? 0) === 0
    ) {
      setToast({
        open: true,
        variant: 'warning',
        message: 'Edit this rule to finish clarification before activating it.',
      });
      return;
    }

    const nextState: RuleState = rule.state === 'active' ? 'paused' : 'active';
    try {
      await repos.rules.upsert(homeId, {
        ...rule,
        createdBy: rules.find((stored) => stored.id === rule.id)?.createdBy ?? currentUid,
        state: nextState,
        updatedAt: Date.now(),
      });
      setToast({
        open: true,
        variant: 'success',
        message: nextState === 'active' ? 'Rule activated.' : 'Rule paused.',
      });
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not update rule status.',
      });
    }
  };

  const handleTestRule = (rule: RuleDoc) => {
    const events = notesToRecentEvents(notes);
    const res = testRuleAgainstEvents(rule, events, tz);
    setTestResults((prev) => ({ ...prev, [rule.id]: res }));
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteTarget.locked) return;
    setDeleting(true);
    try {
      await repos.rules.remove(homeId, deleteTarget.id);
      setDeleteTarget(null);
      setToast({ open: true, variant: 'info', message: 'Rule deleted.' });
    } catch {
      setToast({ open: true, variant: 'error', message: 'Could not delete rule.' });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#171C26]">
            Safety rules
          </h1>
          <p className="mt-0.5 text-sm text-[#525D70]">
            Always-on safety protection plus custom rules written in plain English.
          </p>
        </div>

        <Link
          to={`/home/${routeHomeId}/rules/new`}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59]"
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Add rule</span>
        </Link>
      </div>

      <Toast
        open={toast.open}
        message={toast.message}
        variant={toast.variant}
        durationMs={4000}
        onDismiss={() => setToast((t) => ({ ...t, open: false }))}
      />

      {/* Built-in Safety Rules */}
      <section aria-label="Built-in safety rules" className="space-y-3">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
          <h2 className="text-lg font-semibold tracking-tight text-[#171C26]">
            Built-in safety rules
          </h2>
        </div>

        <div className="grid gap-3">
          {builtInRules.map((rule) => {
            const isLocked = Boolean(rule.locked);
            const isActive = rule.state === 'active';
            const title =
              rule.id === 'builtin-fall'
                ? 'Possible fall'
                : rule.id === 'builtin-help'
                  ? 'Help gesture'
                  : rule.id === 'builtin-hub-offline'
                    ? 'Hub offline'
                    : rule.id === 'builtin-absence'
                      ? 'Absence check-in'
                      : rule.id === 'builtin-still'
                        ? 'Still for too long'
                        : rule.text;

            return (
              <div
                key={rule.id}
                className="flex flex-col gap-3 rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-[#171C26]">{title}</h3>
                    {isLocked ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#99D5C9] bg-[#E6F4F1] px-2.5 py-0.5 text-[11px] font-semibold text-[#0D5F59]">
                        <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>Always on</span>
                      </span>
                    ) : (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                          isActive
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                            : 'border-slate-300 bg-slate-100 text-slate-800'
                        }`}
                      >
                        {isActive ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                        ) : (
                          <PauseCircle className="h-3 w-3 shrink-0" aria-hidden="true" />
                        )}
                        <span>{isActive ? 'Active' : 'Paused'}</span>
                      </span>
                    )}
                    {rule.urgent && (
                      <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-900">
                        Urgent
                      </span>
                    )}
                  </div>
                  <p className="text-sm text-[#525D70]">
                    {rule.compiled.human_summary || rule.text}
                  </p>
                </div>

                {!isLocked && (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isActive}
                      aria-label={`Toggle ${title}`}
                      onClick={() => void handleToggleRule(rule)}
                      className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${
                        isActive ? 'bg-[#0F766E]' : 'bg-[#D6D1C4]'
                      }`}
                    >
                      <span
                        className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                          isActive ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(`/home/${routeHomeId}/rules/${rule.id}`)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
                    >
                      <Edit3 className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                      <span>Edit</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Custom Rules */}
      <section aria-label="Custom rules" className="space-y-3">
        <h2 className="text-lg font-semibold tracking-tight text-[#171C26]">
          Custom rules
        </h2>

        {customRules.length === 0 ? (
          <EmptyState
            title="No custom rules yet"
            description="Describe when you want a gentle heads-up in plain English — for example, entering the doorway late at night."
            actionLabel="Add rule"
            onAction={() => navigate(`/home/${routeHomeId}/rules/new`)}
          />
        ) : (
          <div className="grid gap-3">
            {customRules.map((rule) => {
              const st = RULE_STATE_STYLE[rule.state] ?? RULE_STATE_STYLE.draft;
              const StIcon = st.Icon;
              const isActive = rule.state === 'active';
              const canToggle =
                rule.state !== 'needs_clarification' &&
                (rule.compiled?.clauses?.length ?? 0) > 0;
              const testRes = testResults[rule.id];

              return (
                <article
                  key={rule.id}
                  className="rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs sm:p-5"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${st.cls}`}
                        >
                          <StIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{st.label}</span>
                        </span>
                        {rule.urgent && (
                          <span className="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-900">
                            Urgent
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 text-xs text-[#525D70]">
                          <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>Cooldown {rule.cooldownMin} min</span>
                        </span>
                      </div>

                      <p className="text-base font-semibold text-[#171C26]">
                        {rule.compiled.human_summary || rule.text}
                      </p>

                      {rule.compiled.human_summary && rule.text && (
                        <p className="text-xs text-[#525D70]">
                          &ldquo;{rule.text}&rdquo;
                        </p>
                      )}
                    </div>

                    {/* Active switch */}
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-xs font-medium text-[#525D70]">Active</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isActive}
                        disabled={!canToggle}
                        aria-label={`Activate rule: ${rule.compiled.human_summary || rule.text}`}
                        onClick={() => void handleToggleRule(rule)}
                        className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                          isActive ? 'bg-[#0F766E]' : 'bg-[#D6D1C4]'
                        }`}
                      >
                        <span
                          className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                            isActive ? 'translate-x-6' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {/* Inline Test Result */}
                  {testRes && (
                    <div
                      role="status"
                      className="mt-3 rounded-xl border border-[#99D5C9] bg-[#E6F4F1]/55 px-3.5 py-2 text-xs font-medium text-[#0D5F59]"
                    >
                      Would have fired {testRes.count}× in the last 30 min
                      {testRes.times.length > 0 ? ` (${testRes.times.join(', ')})` : ''}.
                    </div>
                  )}

                  {/* Row Actions */}
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#E5E1D8]/80 pt-3">
                    <button
                      type="button"
                      onClick={() => navigate(`/home/${routeHomeId}/rules/${rule.id}`)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
                    >
                      <Edit3 className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTestRule(rule)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
                    >
                      <FlaskConical
                        className="h-3.5 w-3.5 shrink-0 text-[#0F766E]"
                        aria-hidden="true"
                      />
                      <span>Test</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(rule)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/50 px-3.5 text-xs font-semibold text-rose-800 transition-colors hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Delete confirmation dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete rule?"
        description={`This removes "${deleteTarget?.compiled.human_summary || deleteTarget?.text || 'this rule'}". Built-in fall and help alerts remain active.`}
        confirmLabel="Delete rule"
        destructive
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      />
    </div>
  );
}

export default RulesListPage;
