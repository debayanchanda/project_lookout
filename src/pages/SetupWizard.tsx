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
    <div className="min-h-screen bg-[#F8F7F4] text-[#171C26] px-4 py-6 sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-2xl">
        {/* Top nav */}
        <div className="flex items-center justify-between gap-3">
          <Link
            to="/signin"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-[#525D70] transition-colors hover:text-[#171C26]"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Back to sign in</span>
          </Link>

          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#0F766E]">
            <LookoutMark size={20} />
            <span>Lookout Setup</span>
          </span>
        </div>

        {/* Progress header */}
        <div className="mt-4 rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs sm:p-5">
          <div className="flex items-center justify-between text-xs font-semibold text-[#525D70]">
            <span>Step {step} of 4</span>
            <span className="text-[#0F766E]">{STEP_META[step - 1]!.title}</span>
          </div>
          <div
            className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[#F1EFE9]"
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

          <ol className="mt-4 grid grid-cols-4 gap-2">
            {STEP_META.map((item) => {
              const Icon = item.Icon;
              const done = item.id < step;
              const current = item.id === step;
              return (
                <li
                  key={item.id}
                  aria-current={current ? 'step' : undefined}
                  className={`flex flex-col items-center gap-1 rounded-xl px-1.5 py-2 text-center text-xs font-medium ${
                    current
                      ? 'bg-[#E6F4F1] text-[#0D5F59]'
                      : done
                        ? 'text-[#0F766E]'
                        : 'text-[#525D70]'
                  }`}
                >
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full border text-xs font-semibold ${
                      done
                        ? 'border-[#0F766E] bg-[#0F766E] text-white'
                        : current
                          ? 'border-[#0F766E] bg-white text-[#0F766E]'
                          : 'border-[#E5E1D8] bg-[#F8F7F4] text-[#525D70]'
                    }`}
                  >
                    {done ? (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </span>
                  <span className="hidden sm:inline">{item.title}</span>
                </li>
              );
            })}
          </ol>
        </div>

        {/* Step card */}
        <main className="mt-5 rounded-3xl border border-[#E5E1D8] bg-white p-6 shadow-xs sm:p-8">
          {/* Step 1: Home details */}
          {step === 1 && (
            <div className="space-y-5">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[#171C26] sm:text-2xl">
                  Name this home
                </h1>
                <p className="mt-1 text-sm text-[#525D70]">
                  Choose a warm, easy-to-recognise nickname and the home&apos;s local time zone.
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
                  className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-4 text-sm text-[#171C26] placeholder:text-[#525D70]/70 focus:border-[#0F766E] focus:bg-white"
                />
                <p className="mt-1.5 text-xs text-[#525D70]">
                  Avoid using full legal names or street addresses.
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
                  className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                >
                  {timezoneOptions.map((tzOpt) => (
                    <option key={tzOpt} value={tzOpt}>
                      {tzOpt}
                      {tzOpt === detectedTz ? ' (detected)' : ''}
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-xs text-[#525D70]">
                  All alerts, daily notes, and rule schedules display in the home&apos;s local time.
                </p>
              </div>
            </div>
          )}

          {/* Step 2: Consent & Safety */}
          {step === 2 && (
            <div className="space-y-5">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[#171C26] sm:text-2xl">
                  Consent &amp; safety promise
                </h1>
                <p className="mt-1 text-sm text-[#525D70]">
                  Lookout is built for open, agreed-upon family safety — never hidden surveillance.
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
                  className="mt-1 h-5 w-5 shrink-0 accent-[#0F766E]"
                />
                <span className="text-sm font-semibold leading-snug text-[#171C26]">
                  The person being monitored knows about and agrees to this camera
                </span>
              </label>

              <div className="flex items-start gap-3 rounded-2xl border border-[#99D5C9] bg-[#E6F4F1]/45 p-4 text-sm text-[#0D5F59]">
                <Info className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Tip for visitors and helpers</p>
                  <p className="mt-1 text-xs leading-relaxed">
                    Let regular guests and care aides know a safety camera is running in the room.
                    You can turn on Privacy Mode anytime from the portal to hide the camera view
                    while keeping pose-only safety alerts active.
                  </p>
                </div>
              </div>

              <Disclaimer />
            </div>
          )}

          {/* Step 3: Privacy choices */}
          {step === 3 && (
            <div className="space-y-5">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[#171C26] sm:text-2xl">
                  Privacy choices
                </h1>
                <p className="mt-1 text-sm text-[#525D70]">
                  Video never leaves the house. Choose whether single still photos can ever be
                  shared when helpful.
                </p>
              </div>

              {/* Toggle 1: cloudFramesAllowed */}
              <div className="rounded-2xl border border-[#E5E1D8] bg-white p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-[#171C26]">
                      Allow one photo to the cloud when the on-device AI is unsure
                    </p>
                    <p className="text-xs leading-relaxed text-[#525D70]">
                      Recommended (on by default). If a possible fall or visual rule is ambiguous
                      on your home computer, Lookout sends a single still frame (not video) to
                      cloud Gemini for a second opinion. Routine activity notes never send photos
                      to the cloud.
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
              </div>

              {/* Toggle 2: alertImagesEnabled */}
              <div className="rounded-2xl border border-[#E5E1D8] bg-white p-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-[#171C26]">
                      Send alert photos to family phones
                    </p>
                    <p className="text-xs leading-relaxed text-[#525D70]">
                      Off by default. When enabled, a single encrypted still photo is attached to
                      alerts so paired caregivers can see what happened. Photos are readable only
                      by home members and expire after 24 hours.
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
              <div className="flex items-start gap-2.5 rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] p-4 text-xs leading-relaxed text-[#525D70]">
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <p>
                  <strong className="font-semibold text-[#171C26]">
                    What always syncs:
                  </strong>{' '}
                  text-only safety alerts, short activity notes, and hub status always sync
                  through Firebase so family phones receive notifications and can ask questions
                  about the day. You can change these privacy choices anytime in Settings.
                </p>
              </div>
            </div>
          )}

          {/* Step 4: Connect the home computer */}
          {step === 4 && (
            <div className="space-y-5">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[#171C26] sm:text-2xl">
                  Connect the home computer
                </h1>
                <p className="mt-1 text-sm text-[#525D70]">
                  Open Lookout on the computer connected to the room camera and enter this
                  single-use pairing code.
                </p>
              </div>

              {isPreviewFallback && (
                <div
                  role="status"
                  className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-xs leading-relaxed text-amber-950"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                  <span>
                    Preview mode: Firebase sign-in or backend functions are not active in this
                    browser session, so we prepared a live local preview home for{' '}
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
                  <span>Creating home and generating pairing code…</span>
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

                  <div className="rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4]/80 p-4 text-sm">
                    <p className="font-semibold text-[#171C26]">Next on the home computer</p>
                    <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs leading-relaxed text-[#525D70]">
                      <li>Open Chrome on the home computer and visit the Home Hub page.</li>
                      <li>Choose &ldquo;Enter pairing code&rdquo; and type the 6 digits above.</li>
                      <li>Pick your room camera or webcam, draw any bed/sofa zones, and start monitoring.</li>
                    </ol>
                    <Link
                      to="/hub"
                      className="mt-3 inline-flex min-h-[44px] items-center gap-1.5 text-xs font-semibold text-[#0F766E] hover:underline"
                    >
                      <span>Open Home Hub setup instructions</span>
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
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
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
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span>{step === 3 ? 'Create home & get code' : 'Next'}</span>
                <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                disabled={creating || !createdHomeId}
                onClick={() => navigate(`/home/${createdHomeId ?? 'demo'}`)}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0F766E] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Go to dashboard</span>
              </button>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

export default SetupWizard;
