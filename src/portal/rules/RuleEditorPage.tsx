import { EVENT_TYPE_LABELS, clauseQualifiers, exampleRules, insertAreaName } from '@/rules/describe';
import { AreaChips } from '@/ui/AreaChips';
import { createPeopleStore } from '@/people/store';
import { usePeopleState } from '@/people/usePeople';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  FlaskConical,
  Info,
  Loader2,
  MapPin,
  Radio,
  Sparkles,
} from 'lucide-react';
import type { InferenceRoute, NoteDoc } from '@contract/types';
import type {
  CompiledRule,
  DetectorEvent,
  RuleClause,
  RuleDoc,
  RuleEventType,
  RuleState,
} from '@/types/app';
import { compileRule } from '@/rules/compile';
import { BUILT_IN_RULES, testRuleAgainstEvents } from '@/rules/engine';
import { RouteBadge, Toast, type ToastVariant } from '@/ui';
import { usePortalSession } from '../usePortalSession';

const EXAMPLE_PROMPTS: readonly string[] = [
  'Alert me when someone enters the doorway between 10 pm and 6 am',
  'Alert if nobody is seen for 2 hours during the day',
  'Alert when someone is near the doorway holding a cardboard box',
];

// Labels live in '@/rules/describe' (shared with the sandbox and rule lists).

const COOLDOWN_OPTIONS = [5, 10, 30] as const;


function formatSchedule(clause: RuleClause): string {
  const days =
    clause.schedule.days.length === 0 || clause.schedule.days.length === 7
      ? 'Every day'
      : clause.schedule.days.map((d) => d.charAt(0).toUpperCase() + d.slice(1)).join(', ');
  if (clause.schedule.all_day) {
    return `${days} · All day`;
  }
  return `${days} · ${clause.schedule.start_hhmm ?? '??'}–${clause.schedule.end_hhmm ?? '??'}`;
}

function buildRecentDetectorEvents(notes: NoteDoc[]): DetectorEvent[] {
  if (notes.length === 0) return [];
  const sorted = [...notes].sort((a, b) => a.detectedAt - b.detectedAt);
  const latestMs = sorted[sorted.length - 1]!.untilAt;
  const now = Date.now();
  const windowEnd = now - latestMs < 30 * 60_000 ? now : latestMs;
  const windowStart = windowEnd - 30 * 60_000;
  const recent = sorted.filter((n) => n.untilAt >= windowStart && n.detectedAt <= windowEnd);
  const source = recent.length > 0 ? recent : sorted.slice(-10);

  const out: DetectorEvent[] = [];
  for (const n of source) {
    if (n.activity.trim().toLowerCase() === 'no one in view') {
      out.push({
        type: 'absence',
        trackId: 'person-1',
        t: n.detectedAt,
        detectedAt: n.detectedAt,
        zone: n.zone,
        absenceMin: Math.max(1, Math.round((n.untilAt - n.detectedAt) / 60_000)),
      });
    } else {
      out.push({
        type: 'zone_entry',
        trackId: 'person-1',
        t: n.detectedAt,
        detectedAt: n.detectedAt,
        zone: n.zone,
        posture: n.posture,
      });
    }
  }
  return out;
}

export function RuleEditorPage() {
  const { ruleId } = useParams<{ ruleId?: string }>();
  const navigate = useNavigate();
  const { homeId, routeHomeId, home, rules, notes, currentUid, repos, router, tz, isDemo } =
    usePortalSession();
  // Names enrolled by face recognition, so rules can say "when Mom eats".
  const peopleStore = useMemo(() => createPeopleStore(homeId, isDemo), [homeId, isDemo]);
  const peopleNames = usePeopleState(peopleStore).people.map((p) => p.name);

  const textareaId = useId();
  const cooldownId = useId();

  const existingRule = useMemo(() => {
    if (!ruleId || ruleId === 'new') return null;
    return (
      rules.find((r) => r.id === ruleId) ??
      BUILT_IN_RULES.find((r) => r.id === ruleId) ??
      null
    );
  }, [ruleId, rules]);

  const [text, setText] = useState<string>(() => existingRule?.text ?? '');
  const [compiled, setCompiled] = useState<CompiledRule | null>(
    () => existingRule?.compiled ?? null,
  );
  const [compileRoute, setCompileRoute] = useState<InferenceRoute | null>(null);
  const [compiling, setCompiling] = useState(false);

  const [clarificationReplies, setClarificationReplies] = useState<
    Record<number, string>
  >({});

  const [urgent, setUrgent] = useState<boolean>(() => existingRule?.urgent ?? false);
  const [cooldownMin, setCooldownMin] = useState<number>(
    () => existingRule?.cooldownMin ?? 10,
  );

  const [testResult, setTestResult] = useState<{ count: number; times: string[] } | null>(
    null,
  );
  const [liveTestRemainingSec, setLiveTestRemainingSec] = useState<number>(0);
  const liveTestStartMonoRef = useRef<number | null>(null);

  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<{
    open: boolean;
    message: string;
    variant: ToastVariant;
  }>({ open: false, message: '', variant: 'info' });

  // Hydrate when existingRule finishes loading asynchronously
  const hydratedIdRef = useRef<string | null>(existingRule?.id ?? null);
  useEffect(() => {
    if (existingRule && hydratedIdRef.current !== existingRule.id) {
      hydratedIdRef.current = existingRule.id;
      setText(existingRule.text);
      setCompiled(existingRule.compiled);
      setUrgent(existingRule.urgent);
      setCooldownMin(existingRule.cooldownMin);
    }
  }, [existingRule]);

  // Monotonic 60-second live dry-run timer
  useEffect(() => {
    if (liveTestRemainingSec <= 0) return;
    const monoNow = () =>
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (liveTestStartMonoRef.current === null) {
      liveTestStartMonoRef.current = monoNow();
    }

    const id = window.setInterval(() => {
      if (liveTestStartMonoRef.current === null) return;
      const elapsedSec = (monoNow() - liveTestStartMonoRef.current) / 1000;
      const next = Math.max(0, Math.ceil(60 - elapsedSec));
      setLiveTestRemainingSec(next);
      if (next <= 0) {
        liveTestStartMonoRef.current = null;
      }
    }, 500);

    return () => window.clearInterval(id);
  }, [liveTestRemainingSec > 0]);

  const handleCompile = async (clarification?: string) => {
    const trimmed = text.trim();
    if (!trimmed || compiling) return;

    setCompiling(true);
    setTestResult(null);
    try {
      const res = await compileRule({
        text: trimmed,
        zones: home?.zones ?? [],
        people: peopleNames,
        previousDraft: clarification ? (compiled ?? undefined) : undefined,
        clarification,
        origin: 'caregiver_device',
        askText: (task, input) => router.askText(task, input),
      });
      setCompiled(res.compiled);
      setCompileRoute(res.route);
      setClarificationReplies({});
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not check this rule right now. Please try again.',
      });
    } finally {
      setCompiling(false);
    }
  };

  const handleUpdateClarifications = async () => {
    if (!compiled) return;
    const combined = compiled.ambiguities
      .map((q, idx) => {
        const ans = (clarificationReplies[idx] ?? '').trim();
        return ans ? `${q} -> ${ans}` : '';
      })
      .filter(Boolean)
      .join('; ');

    if (!combined) {
      setToast({
        open: true,
        variant: 'warning',
        message: 'Enter a reply to at least one clarification question first.',
      });
      return;
    }

    await handleCompile(combined);
  };

  const buildRuleDoc = (state: RuleState): RuleDoc => ({
    id: existingRule?.id ?? `rule-${Date.now()}`,
    text: text.trim(),
    compiled: compiled ?? {
      clauses: [],
      ambiguities: [],
      unsupported: [],
      human_summary: text.trim(),
    },
    state,
    cooldownMin,
    urgent,
    builtIn: existingRule?.builtIn ?? false,
    locked: existingRule?.locked ?? false,
    createdBy: rules.find((stored) => stored.id === ruleId)?.createdBy ?? currentUid,
    updatedAt: Date.now(),
    version: (existingRule?.version ?? 0) + 1,
  });

  const handleDryRunTest = () => {
    if (!compiled) return;
    const draft = buildRuleDoc('draft');
    const events = buildRecentDetectorEvents(notes);
    setTestResult(testRuleAgainstEvents(draft, events, tz));
  };

  const handleToggleLiveTest = () => {
    if (liveTestRemainingSec > 0) {
      liveTestStartMonoRef.current = null;
      setLiveTestRemainingSec(0);
    } else {
      liveTestStartMonoRef.current =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      setLiveTestRemainingSec(60);
    }
  };

  const handleSave = async (activate: boolean) => {
    if (saving || !text.trim()) return;
    if (activate && (!compiled || compiled.ambiguities.length > 0 || compiled.clauses.length === 0)) {
      return;
    }

    const nextState: RuleState = activate
      ? 'active'
      : compiled && compiled.ambiguities.length > 0
        ? 'needs_clarification'
        : 'draft';

    setSaving(true);
    try {
      await repos.rules.upsert(homeId, buildRuleDoc(nextState));
      navigate(`/home/${routeHomeId}/rules`);
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not save rule. Please try again.',
      });
    } finally {
      setSaving(false);
    }
  };

  const hasAmbiguities = Boolean(compiled && compiled.ambiguities.length > 0);
  const hasClauses = Boolean(compiled && compiled.clauses.length > 0);
  const canActivate = !compiling && !saving && hasClauses && !hasAmbiguities;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <Link
          to={`/home/${routeHomeId}/rules`}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-1 text-sm font-medium text-[#525D70] hover:text-[#171C26]"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Back to rules</span>
        </Link>

        <h1 className="mt-2 text-2xl font-bold tracking-tight text-[#171C26]">
          {existingRule ? 'Edit rule' : 'Create a plain-English rule'}
        </h1>
        <p className="mt-1 text-sm text-[#525D70]">
          Describe when to alert you. Lookout turns it into clear room, schedule, and
          movement checks so there are no surprises.
        </p>
      </div>

      <Toast
        open={toast.open}
        message={toast.message}
        variant={toast.variant}
        durationMs={4500}
        onDismiss={() => setToast((t) => ({ ...t, open: false }))}
      />

      {/* Rule Textarea + Example Chips */}
      <section className="rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs space-y-4">
        <div>
          <label
            htmlFor={textareaId}
            className="block text-sm font-semibold text-[#171C26]"
          >
            Describe when to alert you…
          </label>
          <textarea
            id={textareaId}
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="e.g. Count how many times she goes through the bathroom door"
            className="mt-1.5 w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-4 py-3 text-sm text-[#171C26] placeholder:text-[#525D70]/75 focus:border-[#0F766E] focus:bg-white"
          />
        </div>

        <AreaChips zones={home?.zones ?? []} onPick={(name) => setText((t) => insertAreaName(t, name))} />

        {/* Example prompt chips */}
        <div>
          <p className="text-xs font-medium text-[#525D70]">Try an example:</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {[...exampleRules(home?.zones ?? [], peopleNames), ...EXAMPLE_PROMPTS].slice(0, 6).map((example) => (
              <button
                key={example}
                type="button"
                onClick={() => setText(example)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-3 py-2 text-left text-xs font-medium text-[#171C26] transition-colors hover:border-[#0F766E]/40 hover:bg-[#E6F4F1]/60"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>{example}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            disabled={compiling || text.trim().length === 0}
            onClick={() => void handleCompile()}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0F766E] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {compiling ? (
              <Loader2 className="h-4 w-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{compiling ? 'Checking rule…' : 'Check rule'}</span>
          </button>

          {compileRoute && <RouteBadge route={compileRoute} />}
        </div>
      </section>

      {/* Preview Card */}
      {compiled && (
        <section
          aria-label="Rule preview"
          className="rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold tracking-tight text-[#171C26]">
              Rule preview
            </h2>
            {compileRoute && (
              <span className="text-xs font-medium text-[#525D70]">
                {compileRoute === 'on_device'
                  ? 'Compiled on this device'
                  : 'Compiled in the cloud'}
              </span>
            )}
          </div>

          {compiled.human_summary && (
            <p className="rounded-xl border border-[#99D5C9] bg-[#E6F4F1]/50 px-4 py-3 text-sm font-semibold text-[#0D5F59]">
              {compiled.human_summary}
            </p>
          )}

          {/* Structured Clauses */}
          {compiled.clauses.length > 0 && (
            <div className="space-y-3">
              {compiled.clauses.map((clause, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/70 p-4 text-sm"
                >
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-[#525D70]">
                        Event
                      </p>
                      <p className="mt-0.5 font-semibold text-[#171C26]">
                        {EVENT_TYPE_LABELS[clause.event_type] ?? clause.event_type}
                      </p>
                      {clauseQualifiers(clause, { includeDuration: false }).length > 0 && (
                        <p className="mt-0.5 text-xs font-medium text-[#0D5F59]">
                          {clauseQualifiers(clause, { includeDuration: false }).join(' · ')}
                        </p>
                      )}
                    </div>

                    <div>
                      <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#525D70]">
                        <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>Area</span>
                      </p>
                      <p className="mt-0.5 font-semibold capitalize text-[#171C26]">
                        {clause.zone_name ?? 'Any area'}
                      </p>
                    </div>

                    <div>
                      <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#525D70]">
                        <Calendar className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>Schedule</span>
                      </p>
                      <p className="mt-0.5 font-medium text-[#171C26]">
                        {formatSchedule(clause)}
                      </p>
                    </div>

                    {clause.duration_min !== null && clause.event_type !== 'left_through' && (
                      <div>
                        <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#525D70]">
                          <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span>Duration</span>
                        </p>
                        <p className="mt-0.5 font-semibold text-[#171C26]">
                          {clause.duration_min} min
                        </p>
                      </div>
                    )}
                  </div>

                  {clause.visual_question && (
                    <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#E5E1D8] bg-white px-3 py-2 text-xs text-[#171C26]">
                      <Eye
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0F766E]"
                        aria-hidden="true"
                      />
                      <span>
                        <strong className="font-semibold">Visual check:</strong>{' '}
                        {clause.visual_question}
                      </span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Yellow Ambiguities Box */}
          {hasAmbiguities && (
            <div
              role="region"
              aria-label="Rule ambiguities"
              className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950 space-y-3"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle
                  className="mt-0.5 h-5 w-5 shrink-0 text-amber-700"
                  aria-hidden="true"
                />
                <div>
                  <h3 className="text-sm font-semibold">Needs clarification</h3>
                  <p className="mt-0.5 text-xs text-amber-900">
                    Answer the question{compiled.ambiguities.length > 1 ? 's' : ''} below
                    so Lookout doesn&apos;t guess.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                {compiled.ambiguities.map((question, idx) => (
                  <div key={idx} className="space-y-1.5">
                    <label
                      htmlFor={`ambiguity-reply-${idx}`}
                      className="block text-sm font-medium text-amber-950"
                    >
                      {question}
                    </label>
                    <input
                      id={`ambiguity-reply-${idx}`}
                      type="text"
                      value={clarificationReplies[idx] ?? ''}
                      onChange={(e) =>
                        setClarificationReplies((prev) => ({
                          ...prev,
                          [idx]: e.target.value,
                        }))
                      }
                      placeholder="Type your answer…"
                      className="min-h-[44px] w-full rounded-xl border border-amber-300 bg-white px-3.5 text-sm text-[#171C26] focus:border-[#0F766E]"
                    />
                  </div>
                ))}
              </div>

              <button
                type="button"
                disabled={compiling}
                onClick={() => void handleUpdateClarifications()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-amber-800 px-4 text-sm font-semibold text-white transition-colors hover:bg-amber-900 disabled:opacity-50"
              >
                {compiling ? (
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                ) : null}
                <span>Update</span>
              </button>
            </div>
          )}

          {/* Grey Unsupported Box */}
          {compiled.unsupported.length > 0 && (
            <div
              role="region"
              aria-label="Unsupported requests"
              className="rounded-2xl border border-slate-300 bg-slate-100 p-4 text-slate-900 space-y-2"
            >
              <div className="flex items-start gap-2">
                <Info className="mt-0.5 h-5 w-5 shrink-0 text-slate-700" aria-hidden="true" />
                <div>
                  <h3 className="text-sm font-semibold">Not supported by the camera</h3>
                  <ul className="mt-1 list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-700">
                    {compiled.unsupported.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                  <p className="mt-2 text-xs text-slate-700">
                    Suggestion: Lookout checks rooms/zones, times, movement, and visible
                    actions without identifying people, diagnosing health, or listening to audio.
                    Try rewriting around a zone or time window.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Test Section */}
          {hasClauses && (
            <div className="border-t border-[#E5E1D8] pt-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleDryRunTest}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
                >
                  <FlaskConical
                    className="h-4 w-4 shrink-0 text-[#0F766E]"
                    aria-hidden="true"
                  />
                  <span>Test</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleLiveTest}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-4 text-sm font-semibold transition-colors ${
                    liveTestRemainingSec > 0
                      ? 'border-[#0F766E] bg-[#E6F4F1] text-[#0D5F59]'
                      : 'border-[#E5E1D8] bg-white text-[#171C26] hover:bg-[#F8F7F4]'
                  }`}
                >
                  <Radio className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {liveTestRemainingSec > 0
                      ? `Testing live (${liveTestRemainingSec} s) · Stop`
                      : 'Test live 60 s'}
                  </span>
                </button>
              </div>

              {testResult && (
                <p
                  role="status"
                  className="rounded-xl border border-[#99D5C9] bg-[#E6F4F1]/50 px-3.5 py-2.5 text-sm font-medium text-[#0D5F59]"
                >
                  Would have fired {testResult.count}× in the last 30 min
                  {testResult.times.length > 0 ? ` (${testResult.times.join(', ')})` : ''}
                </p>
              )}

              {liveTestRemainingSec > 0 && (
                <p
                  role="status"
                  className="text-xs text-[#525D70]"
                >
                  Dry-run active for {liveTestRemainingSec} s — matches are logged locally
                  without sending alerts to contacts.
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* Options */}
      <section className="rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs space-y-4">
        <h2 className="text-base font-semibold tracking-tight text-[#171C26]">
          Alert options
        </h2>

        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-semibold text-[#171C26]">Urgent alert</p>
            <p className="mt-0.5 text-xs text-[#525D70]">
              Urgent alerts bypass quiet hours and escalate to backup contacts if unanswered.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={urgent}
            aria-label="Urgent alert"
            onClick={() => setUrgent((v) => !v)}
            className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
              urgent ? 'bg-rose-600' : 'bg-[#D6D1C4]'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                urgent ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="border-t border-[#E5E1D8] pt-4">
          <label
            htmlFor={cooldownId}
            className="block text-sm font-semibold text-[#171C26]"
          >
            Cooldown between repeat alerts
          </label>
          <select
            id={cooldownId}
            value={cooldownMin}
            onChange={(e) => setCooldownMin(Number(e.target.value))}
            className="mt-1.5 min-h-[44px] w-full max-w-xs rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
          >
            {COOLDOWN_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-end gap-2.5">
        <button
          type="button"
          onClick={() => navigate(`/home/${routeHomeId}/rules`)}
          className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
        >
          Cancel
        </button>

        <button
          type="button"
          disabled={saving || text.trim().length === 0}
          onClick={() => void handleSave(false)}
          className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F1EFE9] disabled:opacity-50"
        >
          Save as draft
        </button>

        <button
          type="button"
          disabled={!canActivate}
          onClick={() => void handleSave(true)}
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Activate</span>
        </button>
      </div>
    </div>
  );
}

export default RuleEditorPage;
