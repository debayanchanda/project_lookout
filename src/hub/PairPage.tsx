import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Home,
  KeyRound,
  Loader2,
  Monitor,
  Plus,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type { HomeDoc, Role } from '@contract/types';
import {
  signInDemo,
  signInWithGoogle,
  watchAuth,
  type AuthUser,
} from '@/data/auth';
import { firebaseConfigured } from '@/data/firebase';
import { firestoreRepos, type WithId } from '@/data/repos';
import { ensureDemoHome } from '@/demo/seed';
import { Disclaimer } from '@/ui';

export const HUB_ACTIVE_HOME_STORAGE_KEY = 'lookout_hub_active_home';

export interface PairedHubHome {
  homeId: string;
  homeName: string;
  role: Role;
  demo?: boolean;
}

export interface PairPageProps {
  embedded?: boolean;
  onPaired?: (paired: PairedHubHome) => void;
}

export function saveActiveHubHome(paired: PairedHubHome): void {
  try {
    localStorage.setItem(HUB_ACTIVE_HOME_STORAGE_KEY, JSON.stringify(paired));
  } catch {
    // ignore storage errors
  }
}

export function loadActiveHubHome(): PairedHubHome | null {
  try {
    const raw = localStorage.getItem(HUB_ACTIVE_HOME_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PairedHubHome>;
    if (parsed && typeof parsed.homeId === 'string' && parsed.homeId.trim()) {
      return {
        homeId: parsed.homeId,
        homeName: parsed.homeName || "Mum's flat",
        role: parsed.role || 'hub',
        demo: Boolean(parsed.demo),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

export function clearActiveHubHome(): void {
  try {
    localStorage.removeItem(HUB_ACTIVE_HOME_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function mapPairingError(err: unknown): string {
  const rawCode =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code).toLowerCase()
      : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();

  if (rawCode.includes('deadline-exceeded') || msg.includes('deadline-exceeded') || msg.includes('expired')) {
    return 'Code expired. Ask for a new one';
  }
  if (rawCode.includes('already-exists') || msg.includes('already-exists') || msg.includes('already used')) {
    return 'Code already used';
  }
  if (rawCode.includes('not-found') || msg.includes('not-found') || msg.includes('not found')) {
    return 'Code not found. Check the 6 digits.';
  }
  if (
    rawCode.includes('resource-exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('too many')
  ) {
    return 'Too many attempts. Wait 10 minutes and try again.';
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Could not claim that pairing code. Please check your connection and try again.';
}

function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function PairPage({ embedded = false, onPaired }: PairPageProps = {}) {
  const navigate = useNavigate();

  const [mode, setMode] = useState<'code' | 'google'>('code');
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [deviceName, setDeviceName] = useState('Home Hub computer');
  const [claiming, setClaiming] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);

  // Google sign-in & homes list
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [userHomes, setUserHomes] = useState<WithId<HomeDoc>[]>([]);
  const [loadingHomes, setLoadingHomes] = useState(false);

  // Quick create home when signed in with Google
  const [newHomeName, setNewHomeName] = useState("Mum's flat");
  const [newHomeTz, setNewHomeTz] = useState(getBrowserTimezone);
  const [creatingHome, setCreatingHome] = useState(false);

  // Local Demo Hub launch
  const [startingDemo, setStartingDemo] = useState(false);

  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    return watchAuth((u) => {
      setAuthUser(u);
    });
  }, []);

  // Load homes when signed in with a non-anonymous Google account
  useEffect(() => {
    if (!authUser || authUser.isAnonymous || !firebaseConfigured) {
      setUserHomes([]);
      return;
    }

    let active = true;
    setLoadingHomes(true);
    void (async () => {
      try {
        const profile = await firestoreRepos.users.get(authUser.uid);
        const homeIds = profile?.homes ?? [];
        const loaded = await Promise.all(
          homeIds.map((id) => firestoreRepos.homes.get(id).catch(() => null)),
        );
        if (active) {
          setUserHomes(loaded.filter((h): h is WithId<HomeDoc> => h !== null));
        }
      } catch {
        if (active) setUserHomes([]);
      } finally {
        if (active) setLoadingHomes(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [authUser]);

  const finishPairing = (paired: PairedHubHome) => {
    saveActiveHubHome(paired);
    if (onPaired) {
      onPaired(paired);
    } else {
      navigate(paired.demo ? '/hub?demo=1' : '/hub');
    }
  };

  const handleDigitChange = (index: number, raw: string) => {
    setCodeError(null);
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      setDigits((prev) => {
        const next = [...prev];
        next[index] = '';
        return next;
      });
      return;
    }

    // Handle multi-digit paste or autofill into one box
    if (cleaned.length > 1) {
      const chars = cleaned.slice(0, 6).split('');
      setDigits((prev) => {
        const next = [...prev];
        for (let i = 0; i < 6; i++) {
          if (chars[i] !== undefined) next[i] = chars[i]!;
        }
        return next;
      });
      const focusIdx = Math.min(5, chars.length);
      inputRefs.current[focusIdx]?.focus();
      return;
    }

    setDigits((prev) => {
      const next = [...prev];
      next[index] = cleaned[0]!;
      return next;
    });

    if (index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleDigitKeyDown = (
    index: number,
    e: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (e.key === 'Backspace') {
      if (digits[index]) {
        setDigits((prev) => {
          const next = [...prev];
          next[index] = '';
          return next;
        });
      } else if (index > 0) {
        inputRefs.current[index - 1]?.focus();
        setDigits((prev) => {
          const next = [...prev];
          next[index - 1] = '';
          return next;
        });
      }
      e.preventDefault();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleDigitPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '');
    if (!pasted) return;
    e.preventDefault();
    setCodeError(null);
    const chars = pasted.slice(0, 6).split('');
    setDigits((prev) => {
      const next = [...prev];
      for (let i = 0; i < 6; i++) {
        next[i] = chars[i] ?? '';
      }
      return next;
    });
    const focusIdx = Math.min(5, Math.max(0, chars.length - 1));
    inputRefs.current[focusIdx]?.focus();
  };

  const fullCode = digits.join('');

  const handleClaimCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fullCode.length !== 6) {
      setCodeError('Enter all 6 digits of the pairing code.');
      return;
    }
    setClaiming(true);
    setCodeError(null);
    try {
      await signInDemo();
      const res = await firestoreRepos.pairing.claimCode(
        fullCode,
        deviceName.trim() || undefined,
      );
      finishPairing({
        homeId: res.homeId,
        homeName: res.homeName,
        role: res.role,
        demo: false,
      });
    } catch (err) {
      setCodeError(mapPairingError(err));
    } finally {
      setClaiming(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setGoogleBusy(true);
    setGoogleError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setGoogleError(
        err instanceof Error ? err.message : 'Google sign-in could not be completed.',
      );
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleCreateHome = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHomeName.trim()) return;
    setCreatingHome(true);
    setGoogleError(null);
    try {
      const { homeId } = await firestoreRepos.homes.create({
        name: newHomeName.trim(),
        timezone: newHomeTz.trim() || getBrowserTimezone(),
        consentConfirmed: true,
      });
      finishPairing({
        homeId,
        homeName: newHomeName.trim(),
        role: 'owner',
        demo: false,
      });
    } catch (err) {
      setGoogleError(
        err instanceof Error ? err.message : 'Could not create home.',
      );
    } finally {
      setCreatingHome(false);
    }
  };

  const handleRunDemoHub = async () => {
    setStartingDemo(true);
    try {
      const res = await ensureDemoHome(firestoreRepos, { tz: 'Asia/Kolkata' });
      finishPairing({
        homeId: res.homeId,
        homeName: res.seedData?.home.name ?? "Mum's flat (Demo)",
        role: 'owner',
        demo: true,
      });
    } catch {
      finishPairing({
        homeId: 'demo-local-home',
        homeName: "Mum's flat (Demo)",
        role: 'owner',
        demo: true,
      });
    } finally {
      setStartingDemo(false);
    }
  };

  const isSignedInGoogle = Boolean(authUser && !authUser.isAnonymous);

  return (
    <div className={embedded ? '' : 'min-h-screen bg-[#F8F7F4] text-[#171C26]'}>
      {!embedded && (
        <header className="border-b border-[#E5E1D8] bg-white">
          <div className="mx-auto flex max-w-4xl items-center justify-between px-4 py-3 sm:px-6">
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center gap-2 font-bold tracking-tight text-[#171C26]"
            >
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#0F766E] text-white">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <span>Lookout Home Hub</span>
            </Link>
            <Link
              to="/demo"
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-[#0F766E] hover:underline"
            >
              Run guided demo
            </Link>
          </div>
        </header>
      )}

      <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6 sm:py-12">
        <div className="rounded-3xl border border-[#E5E1D8] bg-white p-6 shadow-xs sm:p-8">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-[#99D5C9] bg-[#E6F4F1] text-[#0F766E]">
            <Monitor className="h-6 w-6" aria-hidden="true" />
          </div>

          <h1 className="mt-4 text-2xl font-bold tracking-tight text-[#171C26] sm:text-3xl">
            Set up this computer as the Home Hub
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#525D70]">
            The Home Hub connects to the room camera, runs local pose tracking and on-device AI,
            and sends only calm text notes and safety alerts.
          </p>

          {/* Option Switcher */}
          <div
            role="tablist"
            aria-label="Home Hub pairing options"
            className="mt-6 grid grid-cols-2 gap-2 rounded-2xl border border-[#E5E1D8] bg-[#F1EFE9] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'code'}
              onClick={() => setMode('code')}
              className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold transition-colors ${
                mode === 'code'
                  ? 'bg-[#0F766E] text-white shadow-xs'
                  : 'text-[#525D70] hover:text-[#171C26]'
              }`}
            >
              <KeyRound className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Enter pairing code</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'google'}
              onClick={() => setMode('google')}
              className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl px-3 text-sm font-semibold transition-colors ${
                mode === 'google'
                  ? 'bg-[#0F766E] text-white shadow-xs'
                  : 'text-[#525D70] hover:text-[#171C26]'
              }`}
            >
              <UserCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Sign in with Google</span>
            </button>
          </div>

          {/* Option 1: 6-digit Pairing Code */}
          {mode === 'code' && (
            <form onSubmit={(e) => void handleClaimCode(e)} className="mt-6 space-y-5">
              <div>
                <p className="text-sm font-semibold text-[#171C26]">
                  6-digit code from the Caregiver Portal
                </p>
                <p className="mt-0.5 text-xs text-[#525D70]">
                  In the portal, open Settings → Devices → Add device to generate a single-use
                  code.
                </p>

                <div
                  className="mt-3 flex items-center justify-between gap-2 sm:justify-start sm:gap-3"
                  role="group"
                  aria-label="6-digit pairing code"
                >
                  {digits.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={(el) => {
                        inputRefs.current[idx] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={digit}
                      aria-label={`Digit ${idx + 1} of 6`}
                      onChange={(e) => handleDigitChange(idx, e.target.value)}
                      onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                      onPaste={handleDigitPaste}
                      className="h-14 w-12 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] text-center font-mono text-2xl font-bold text-[#171C26] focus:border-[#0F766E] focus:bg-white sm:h-16 sm:w-14"
                    />
                  ))}
                </div>
              </div>

              <div>
                <label
                  htmlFor="hub-device-name"
                  className="block text-xs font-semibold text-[#171C26]"
                >
                  Computer label <span className="font-normal text-[#525D70]">(optional)</span>
                </label>
                <input
                  id="hub-device-name"
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="e.g. Living room laptop"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                />
              </div>

              {codeError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-900"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{codeError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={claiming || fullCode.length !== 6}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-[#0F766E] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {claiming ? (
                  <>
                    <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                    <span>Pairing this computer…</span>
                  </>
                ) : (
                  <>
                    <span>Pair this computer</span>
                    <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                  </>
                )}
              </button>
            </form>
          )}

          {/* Option 2: Sign in with Google */}
          {mode === 'google' && (
            <div className="mt-6 space-y-5">
              {!isSignedInGoogle ? (
                <div className="space-y-3">
                  <p className="text-sm text-[#525D70]">
                    Sign in with the home owner&apos;s Google account to select an existing home
                    or create one on this computer.
                  </p>
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={() => void handleGoogleSignIn()}
                    className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-[#0F766E] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:opacity-60"
                  >
                    {googleBusy ? (
                      <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                    ) : (
                      <UserCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    <span>Sign in with Google</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-950">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                    <span>
                      Signed in as{' '}
                      <strong>{authUser?.displayName || authUser?.email || 'Caregiver'}</strong>
                    </span>
                  </div>

                  {/* Existing Homes */}
                  <div>
                    <h2 className="text-sm font-semibold text-[#171C26]">Select a home</h2>
                    {loadingHomes ? (
                      <p className="mt-2 flex items-center gap-2 text-xs text-[#525D70]">
                        <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                        <span>Loading your homes…</span>
                      </p>
                    ) : userHomes.length === 0 ? (
                      <p className="mt-1.5 text-xs text-[#525D70]">
                        No homes found yet. Create one below.
                      </p>
                    ) : (
                      <div className="mt-2 space-y-2">
                        {userHomes.map((h) => (
                          <button
                            key={h.id}
                            type="button"
                            onClick={() =>
                              finishPairing({
                                homeId: h.id,
                                homeName: h.name,
                                role: 'owner',
                                demo: h.demo,
                              })
                            }
                            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-4 py-2.5 text-left transition-colors hover:border-[#0F766E] hover:bg-[#E6F4F1]/50"
                          >
                            <span className="flex items-center gap-2.5">
                              <Home className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                              <span>
                                <strong className="block text-sm text-[#171C26]">{h.name}</strong>
                                <span className="text-xs text-[#525D70]">{h.timezone}</span>
                              </span>
                            </span>
                            <ArrowRight className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Create a home */}
                  <form
                    onSubmit={(e) => void handleCreateHome(e)}
                    className="space-y-3 rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4]/70 p-4"
                  >
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#171C26]">
                      <Plus className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                      <span>Or create a new home</span>
                    </h3>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor="pair-new-home-name"
                          className="block text-xs font-medium text-[#525D70]"
                        >
                          Home nickname
                        </label>
                        <input
                          id="pair-new-home-name"
                          type="text"
                          value={newHomeName}
                          onChange={(e) => setNewHomeName(e.target.value)}
                          className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-white px-3 text-sm text-[#171C26]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="pair-new-home-tz"
                          className="block text-xs font-medium text-[#525D70]"
                        >
                          Time zone (IANA)
                        </label>
                        <input
                          id="pair-new-home-tz"
                          type="text"
                          value={newHomeTz}
                          onChange={(e) => setNewHomeTz(e.target.value)}
                          className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-white px-3 font-mono text-xs text-[#171C26]"
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={creatingHome || !newHomeName.trim()}
                      className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white hover:bg-[#0D5F59] disabled:opacity-50"
                    >
                      {creatingHome ? 'Creating…' : 'Create home & continue'}
                    </button>
                  </form>
                </div>
              )}

              {googleError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-900"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{googleError}</span>
                </div>
              )}
            </div>
          )}

          {/* Immediate Local Testing with Demo Home */}
          <div className="mt-7 border-t border-[#E5E1D8] pt-6">
            <div className="flex flex-col items-start justify-between gap-3 rounded-2xl border border-[#99D5C9] bg-[#E6F4F1]/60 p-4 sm:flex-row sm:items-center">
              <div>
                <p className="flex items-center gap-1.5 text-sm font-semibold text-[#171C26]">
                  <Sparkles className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                  <span>Want to test immediately?</span>
                </p>
                <p className="mt-0.5 text-xs text-[#525D70]">
                  Launch the full Home Hub with pre-seeded zones, rules, and demo clips without
                  pairing.
                </p>
              </div>
              <button
                type="button"
                disabled={startingDemo}
                onClick={() => void handleRunDemoHub()}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-[#0F766E] bg-white px-4 text-xs font-semibold text-[#0F766E] transition-colors hover:bg-[#0F766E] hover:text-white disabled:opacity-60 sm:text-sm"
              >
                {startingDemo ? (
                  <Loader2 className="h-4 w-4 motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <Monitor className="h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <span>Run local Hub with Demo Home</span>
              </button>
            </div>
          </div>
        </div>

        <div className="mt-5">
          <Disclaimer compact />
        </div>
      </main>
    </div>
  );
}

export default PairPage;
