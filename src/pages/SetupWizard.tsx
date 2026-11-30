import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ExternalLink,
  Home,
  Info,
  Loader2,
  Lock,
  Monitor,
  ShieldCheck,
} from 'lucide-react';
import { firestoreRepos } from '@/data/repos';
import { ensureDemoHome } from '@/demo/seed';
import { Disclaimer, PairingCodeDisplay } from '@/ui';
import { LookoutMark } from '@/ui/LookoutBrand';

const COMMON_TIMEZONES: readonly string[] = [
  'Asia/Kolkata',
  'Europe/London',
  'Europe/Dublin',
  'Europe/Paris',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Auckland',
  'UTC',
];

function detectLocalTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.trim().length > 0 ? tz : 'UTC';
  } catch {
    return 'UTC';
  }
}

const STEP_META = [
  { id: 1, title: 'Home details', Icon: Home },
  { id: 2, title: 'Consent & Safety', Icon: ShieldCheck },
  { id: 3, title: 'Privacy choices', Icon: Lock },
  { id: 4, title: 'Connect computer', Icon: Monitor },
] as const;

interface PairingState {
  code: string;
  qr: string;
  expiresAt: number;
}

function generateLocalPreviewPairing(): PairingState {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  return {
    code,
    qr: `fsm://pair?code=${code}`,
    expiresAt: Date.now() + 15 * 60_000,
  };
}

export function SetupWizard() {
  const navigate = useNavigate();
  const homeNameId = useId();
  const tzId = useId();
  const consentId = useId();

  const detectedTz = useMemo(() => detectLocalTimeZone(), []);
  const timezoneOptions = useMemo(() => {
    const set = new Set<string>([detectedTz, ...COMMON_TIMEZONES]);
    return Array.from(set);
  }, [detectedTz]);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [homeName, setHomeName] = useState("Mum's flat");
  const [timezone, setTimezone] = useState(detectedTz);
  const [consentChecked, setConsentChecked] = useState(false);

  const [cloudFramesAllowed, setCloudFramesAllowed] = useState(true);
  const [alertImagesEnabled, setAlertImagesEnabled] = useState(false);

  const [creating, setCreating] = useState(false);
  const [createdHomeId, setCreatedHomeId] = useState<string | null>(null);
  const [isPreviewFallback, setIsPreviewFallback] = useState(false);
  const [pairing, setPairing] = useState<PairingState | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const provisionHomeAndCode = useCallback(async () => {
    setCreating(true);
    setCreateError(null);

    const trimmedName = homeName.trim() || "Mum's flat";
    try {
      const { homeId } = await firestoreRepos.homes.create({
        name: trimmedName,
        timezone,
        consentConfirmed: true,
        settings: {
          cloudFramesAllowed,
          alertImagesEnabled,
          strictLocal: false,
        },
      });
      setCreatedHomeId(homeId);
      setIsPreviewFallback(false);

      try {
        const pairData = await firestoreRepos.pairing.createCode(homeId, 'hub');
        setPairing(pairData);
      } catch {
        setPairing(generateLocalPreviewPairing());
      }
    } catch {
      // Unauthenticated, offline, or unconfigured Firebase -> fall back smoothly to demo preview
      try {
        const demoRes = await ensureDemoHome(firestoreRepos, { tz: timezone });
        await demoRes.repos.homes.updateMeta(demoRes.homeId, {
          name: trimmedName,
          timezone,
        });
        await demoRes.repos.homes.updateSettings(demoRes.homeId, {
          cloudFramesAllowed,
          alertImagesEnabled,
          strictLocal: false,
        });
        const pairData = await demoRes.repos.pairing.createCode(demoRes.homeId, 'hub');
        setCreatedHomeId('demo');
        setIsPreviewFallback(true);
        setPairing(pairData);
      } catch {
        setCreatedHomeId('demo');
        setIsPreviewFallback(true);
        setPairing(generateLocalPreviewPairing());
      }
    } finally {
      setCreating(false);
    }
  }, [homeName, timezone, cloudFramesAllowed, alertImagesEnabled]);

  useEffect(() => {
    if (step === 4 && !createdHomeId && !creating) {
      void provisionHomeAndCode();
    }
  }, [step, createdHomeId, creating, provisionHomeAndCode]);

  const handleRegenerateCode = async () => {
    if (regenerating) return;
    setRegenerating(true);
    try {
      if (createdHomeId && !isPreviewFallback) {
        const next = await firestoreRepos.pairing.createCode(createdHomeId, 'hub');
        setPairing(next);
      } else {
        setPairing(generateLocalPreviewPairing());
      }
    } catch {
      setPairing(generateLocalPreviewPairing());
    } finally {
      setRegenerating(false);
    }
  };

  const canGoNext =
    (step === 1 && homeName.trim().length > 0) ||
    (step === 2 && consentChecked) ||
    step === 3;

  const handleNext = () => {
    if (!canGoNext) return;
    if (step < 4) {
      setStep((s) => (s + 1) as 1 | 2 | 3 | 4);
    }
  };

  const handleBack = () => {
    if (step > 1) {
      setStep((s) => (s - 1) as 1 | 2 | 3 | 4);
    }
  };

  const progressPct = (step / 4) * 100;

  return (
    <div className="min-h-dvh bg-[#F8F7F4] px-4 py-6 text-[#171C26] sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-xl">
        {/* Top nav */}
        <div className="flex items-center justify-between gap-3">
          <Link
            to="/signin"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2 text-sm font-medium text-[#525D70] hover:text-[#171C26]"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Back to sign in</span>
          </Link>

          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0F766E]">
            <LookoutMark size={20} />
            <span>Lookout Setup</span>
          </span>
        </div>

        {/* Unified Step Card with Integrated Progress */}
        <main className="surface-card mt-5 overflow-hidden">
          <div className="border-b border-[#E5E1D8] bg-[#F8F7F4]/60 px-6 py-4 sm:px-8">
            <div className="flex items-center justify-between text-xs font-semibold text-[#525D70]">
              <span className="font-mono tabular-nums">Step {step} of 4</span>
              <span className="text-[#0F766E]">{STEP_META[step - 1]!.title}</span>
            </div>
            <div
              className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#E5E1D8]"
              role="progressbar"
              aria-valuenow={step}
              aria-valuemin={1}
              aria-valuemax={4}
              aria-label={`Setup progress: step ${step} of 4`}
            >
              <div
                className="h-full rounded-full bg-[#0F766E] transition-[width] duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            <ol className="mt-3.5 grid grid-cols-4 gap-2">
              {STEP_META.map((item) => {
                const Icon = item.Icon;
                const done = item.id < step;
                const current = item.id === step;
                return (
                  <li
                    key={item.id}
                    aria-current={current ? 'step' : undefined}
                    className={`flex items-center justify-center gap-1.5 rounded-full py-1 text-xs font-medium sm:justify-start ${
                      current
                        ? 'font-semibold text-[#0D5F59]'
                        : done
                          ? 'text-[#0F766E]'
                          : 'text-[#525D70]/75'
                    }`}
                  >
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-semibold ${
                        done
                          ? 'border-[#0F766E] bg-[#0F766E] text-white'
                          : current
                            ? 'border-[#0F766E] bg-white text-[#0F766E]'
                            : 'border-[#E5E1D8] bg-white text-[#525D70]'
                      }`}
                    >
                      {done ? (
                        <Check className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Icon className="h-3 w-3" aria-hidden="true" />
                      )}
                    </span>
                    <span className="hidden truncate sm:inline">{item.title}</span>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="p-6 sm:p-8">
          {/* Step 1: Home details */}
          {step === 1 && (
            <div className="space-y-5">
              <div>
                <h1 className="page-title text-[#171C26]">
                  Name this home
                </h1>
                <p className="page-intro text-[#525D70]">
                  Pick a short nickname and the home&apos;s local time zone.
                </p>
              </div>

              <div>
                <label
                  htmlFor={homeNameId}
                  className="block text-sm font-semibold text-[#171C26]"
                >
                  Home nickname
                </label>
                <input
                  id={homeNameId}
                  type="text"
                  value={homeName}
                  onChange={(e) => setHomeName(e.target.value)}
                  placeholder="Mum's flat"
                  maxLength={80}
                  className="mt-1.5 min-h-[46px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-4 text-sm text-[#171C26] placeholder:text-[#525D70]/70 focus:border-[#0F766E] focus:bg-white"
                />
                <p className="mt-1.5 text-xs text-[#525D70]">
                  Avoid full legal names or street addresses.
                </p>
              </div>

              <div>
                <label
                  htmlFor={tzId}
                  className="block text-sm font-semibold text-[#171C26]"
                >
                  Home time zone
                </label>
                <select
                  id={tzId}
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="mt-1.5 min-h-[46px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                >
                  {timezoneOptions.map((tzOpt) => (
                    <option key={tzOpt} value={tzOpt}>
                      {tzOpt}
                      {tzOpt === detectedTz ? ' (detected)' : ''}
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-xs text-[#525D70]">
                  Alerts, notes, and schedules always use the home&apos;s local time.
                </p>
              </div>
            </div>
          )}

          {/* Step 2: Consent & Safety */}
          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h1 className="page-title text-[#171C26]">
                  Consent &amp; safety
                </h1>
                <p className="page-intro text-[#525D70]">
                  Built for open, agreed-upon family care, never hidden surveillance.
                </p>
              </div>

              <label
                htmlFor={consentId}
                className={`flex min-h-[56px] cursor-pointer items-start gap-3 rounded-2xl border p-4 transition-colors ${
                  consentChecked
                    ? 'border-[#0F766E] bg-[#E6F4F1]/55'
                    : 'border-[#E5E1D8] bg-[#F8F7F4]/60 hover:bg-[#F8F7F4]'
                }`}
              >
                <input
                  id={consentId}
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                  className="mt-0.5 h-5 w-5 shrink-0 accent-[#0F766E]"
                />
                <span className="text-sm font-semibold leading-snug text-[#171C26]">
                  The person being monitored knows about and agrees to this camera
                </span>
              </label>

              <p className="flex items-start gap-2.5 text-xs leading-relaxed text-[#525D70]">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>
                  Let regular visitors and aides know a safety camera is running. Privacy Mode can hide video anytime while keeping fall alerts active.
                </span>
              </p>

              <Disclaimer compact />
            </div>
          )}

          {/* Step 3: Privacy choices */}
          {step === 3 && (
            <div className="space-y-5">
              <div>
                <h1 className="page-title text-[#171C26]">
                  Privacy choices
                </h1>
                <p className="page-intro text-[#525D70]">
                  Continuous video never leaves the house. Choose when single still photos are allowed.
                </p>
              </div>

              <div className="divide-y divide-[#E5E1D8] border-y border-[#E5E1D8]">
                {/* Toggle 1: cloudFramesAllowed */}
                <div className="flex items-start justify-between gap-4 py-4">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-[#171C26]">
                      Allow one photo to the cloud when the on-device AI is unsure
                    </p>
                    <p className="text-xs leading-relaxed text-[#525D70]">
                      Recommended. Sends still frames only on ambiguous falls or visual rules, never for routine notes.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={cloudFramesAllowed}
                    aria-label="Allow one photo to the cloud when the on-device AI is unsure"
                    onClick={() => setCloudFramesAllowed((v) => !v)}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                      cloudFramesAllowed ? 'bg-[#0F766E]' : 'bg-[#D6D1C4]'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                        cloudFramesAllowed ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {/* Toggle 2: alertImagesEnabled */}
                <div className="flex items-start justify-between gap-4 py-4">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-[#171C26]">
                      Send alert photos to family phones
                    </p>
                    <p className="text-xs leading-relaxed text-[#525D70]">
                      Off by default. Attaches one encrypted still photo to urgent alerts; expires after 24 hours.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={alertImagesEnabled}
                    aria-label="Send alert photos to family phones"
                    onClick={() => setAlertImagesEnabled((v) => !v)}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                      alertImagesEnabled ? 'bg-[#0F766E]' : 'bg-[#D6D1C4]'
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                        alertImagesEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Honest sync explanation (§29.3) */}
              <p className="flex items-start gap-2.5 text-xs leading-relaxed text-[#525D70]">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span>
                  <strong className="font-semibold text-[#171C26]">Always synced:</strong>{' '}
                  text-only alerts, activity notes, and hub status. Change these anytime in Settings.
                </span>
              </p>
            </div>
          )}

          {/* Step 4: Connect the home computer */}
          {step === 4 && (
            <div className="space-y-5">
              <div>
                <h1 className="page-title text-[#171C26]">
                  Connect the home computer
                </h1>
                <p className="page-intro text-[#525D70]">
                  Enter this single-use code on the computer connected to the room camera.
                </p>
              </div>

              {isPreviewFallback && (
                <div
                  role="status"
                  className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-xs leading-relaxed text-amber-950"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                  <span>
                    Preview mode: prepared a local preview home for{' '}
                    <strong>{homeName.trim() || "Mum's flat"}</strong>.
                  </span>
                </div>
              )}

              {createError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-3 text-sm text-rose-900"
                >
                  {createError}
                </div>
              )}

              {creating || !pairing ? (
                <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] py-12 text-sm text-[#525D70]">
                  <Loader2
                    className="h-6 w-6 text-[#0F766E] motion-safe:animate-spin"
                    aria-hidden="true"
                  />
                  <span>Generating pairing code…</span>
                </div>
              ) : (
                <>
                  <PairingCodeDisplay
                    code={pairing.code}
                    qr={pairing.qr}
                    expiresAt={pairing.expiresAt}
                    role="hub"
                    loading={regenerating}
                    onRegenerate={() => void handleRegenerateCode()}
                  />

                  <div className="flex items-center justify-between gap-3 border-t border-[#E5E1D8] pt-4 text-xs text-[#525D70]">
                    <span>Open Lookout Home Hub on that computer and enter the 6 digits.</span>
                    <Link
                      to="/hub"
                      className="inline-flex min-h-[40px] shrink-0 items-center gap-1 font-semibold text-[#0F766E] hover:underline"
                    >
                      <span>Open Hub</span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    </Link>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Footer navigation buttons */}
          <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-[#E5E1D8] pt-5">
            {step > 1 && step < 4 ? (
              <button
                type="button"
                onClick={handleBack}
                className="btn-secondary px-4 text-sm"
              >
                <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Back</span>
              </button>
            ) : (
              <span />
            )}

            {step < 4 ? (
              <button
                type="button"
                disabled={!canGoNext}
                onClick={handleNext}
                className="btn-primary px-6 text-sm disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span>{step === 3 ? 'Create home & get code' : 'Next'}</span>
                <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                disabled={creating || !createdHomeId}
                onClick={() => navigate(`/home/${createdHomeId ?? 'demo'}`)}
                className="btn-primary px-6 text-sm disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Go to dashboard</span>
              </button>
            )}
          </div>
          </div>
        </main>
      </div>
    </div>
  );
}

export default SetupWizard;
