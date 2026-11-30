import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertOctagon,
  ArrowLeft,
  ArrowRight,
  LayoutDashboard,
  Loader2,
  LogIn,
  Monitor,
  Play,
  ShieldCheck,
} from 'lucide-react';
import {
  completeGoogleRedirectSignIn,
  signInWithGoogle,
  watchAuth,
} from '@/data/auth';
import { firestoreRepos } from '@/data/repos';
import { Disclaimer } from '@/ui';

function formatAuthError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Sign-in was cancelled. Try again whenever you are ready.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Pop-up was blocked by your browser. Allow pop-ups for this site (or use Chrome) and try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This domain is not authorized for Google sign-in. Open the hosted portal or localhost.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Could not reach the sign-in service. Check your internet connection and try again.';
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Could not complete sign-in. You can still explore the live preview below.';
}

export function SignIn() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigatedRef = useRef(false);

  const finishSignedInUser = useCallback(
    async (user: { uid: string; displayName: string | null }) => {
      if (navigatedRef.current) return;
      navigatedRef.current = true;
      setBusy(true);
      try {
        try {
          await firestoreRepos.users.ensureProfile(
            user.uid,
            user.displayName ?? 'Caregiver',
          );
        } catch {
          // Profile creation may be provisioned server-side; continue safely
        }

        let existingHomes: string[] = [];
        try {
          const profile = await firestoreRepos.users.get(user.uid);
          if (profile && Array.isArray(profile.homes)) {
            existingHomes = profile.homes;
          }
        } catch {
          // Fall back to setup wizard if profile cannot be read yet
        }

        if (existingHomes.length > 0) {
          navigate(`/home/${existingHomes[0]}`);
        } else {
          navigate('/setup');
        }
      } catch (err) {
        navigatedRef.current = false;
        setError(formatAuthError(err));
      } finally {
        setBusy(false);
      }
    },
    [navigate],
  );

  useEffect(() => {
    let active = true;
    void completeGoogleRedirectSignIn()
      .then((user) => {
        if (active && user) {
          void finishSignedInUser(user);
        }
      })
      .catch((err) => {
        if (active) setError(formatAuthError(err));
      });

    const unsub = watchAuth((u) => {
      if (active && u && !u.isAnonymous) {
        void finishSignedInUser(u);
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, [finishSignedInUser]);

  const handleGoogleSignIn = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);

    try {
      const user = await signInWithGoogle();
      await finishSignedInUser(user);
    } catch (err) {
      setError(formatAuthError(err));
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8F7F4] text-[#171C26] flex flex-col justify-between px-4 py-8 sm:px-6">
      <div className="mx-auto w-full max-w-md">
        <Link
          to="/"
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-[#525D70] transition-colors hover:text-[#171C26]"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Back to Lookout</span>
        </Link>
      </div>

      <main className="mx-auto my-6 w-full max-w-md">
        <div className="rounded-3xl border border-[#E5E1D8] bg-white p-6 shadow-xs sm:p-8">
          {/* Brand header */}
          <div className="flex flex-col items-center text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#99D5C9] bg-[#E6F4F1] text-[#0F766E]">
              <ShieldCheck className="h-7 w-7" aria-hidden="true" />
            </div>
            <h1 className="mt-4 text-2xl font-bold tracking-tight text-[#171C26]">
              Sign in to Lookout
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-[#525D70]">
              Check on your home, respond to alerts, and adjust safety rules from anywhere.
            </p>
          </div>

          {/* Error banner */}
          {error && (
            <div
              role="alert"
              className="mt-5 flex items-start gap-2.5 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-3 text-sm text-rose-950"
            >
              <AlertOctagon
                className="mt-0.5 h-4 w-4 shrink-0 text-rose-700"
                aria-hidden="true"
              />
              <span className="leading-snug">{error}</span>
            </div>
          )}

          {/* Primary Google Sign-In button */}
          <div className="mt-6">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleGoogleSignIn()}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-xl bg-[#0F766E] px-5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? (
                <Loader2
                  className="h-4 w-4 shrink-0 motion-safe:animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{busy ? 'Signing in…' : 'Continue with Google'}</span>
            </button>
          </div>

          {/* Secondary exploration options */}
          <div className="mt-7 border-t border-[#E5E1D8] pt-6">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#525D70]">
              Want to explore first?
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[#525D70]">
              Try the full Caregiver Portal or guided fall demo with seeded sample data — no account needed.
            </p>
            <div className="mt-3.5 grid gap-2.5">
              <Link
                to="/home/demo"
                className="inline-flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-4 py-2.5 text-sm font-semibold text-[#171C26] transition-colors hover:border-[#0F766E]/40 hover:bg-[#E6F4F1]/50"
              >
                <span className="inline-flex items-center gap-2">
                  <LayoutDashboard
                    className="h-4 w-4 shrink-0 text-[#0F766E]"
                    aria-hidden="true"
                  />
                  <span>Open Caregiver Portal Preview</span>
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-[#525D70]" aria-hidden="true" />
              </Link>

              <Link
                to="/demo"
                className="inline-flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl border border-[#E5E1D8] bg-white px-4 py-2.5 text-sm font-semibold text-[#171C26] transition-colors hover:border-[#0F766E]/40 hover:bg-[#F8F7F4]"
              >
                <span className="inline-flex items-center gap-2">
                  <Play className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                  <span>Run Guided Demo</span>
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-[#525D70]" aria-hidden="true" />
              </Link>
            </div>
          </div>

          {/* Hub setup link */}
          <div className="mt-6 rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4]/80 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <Monitor
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]"
                  aria-hidden="true"
                />
                <div>
                  <p className="text-sm font-semibold text-[#171C26]">
                    Setting up the home computer?
                  </p>
                  <p className="mt-0.5 text-xs text-[#525D70]">
                    Pair this browser as the Home Hub using a 6-digit code.
                  </p>
                </div>
              </div>
              <Link
                to="/hub/pair"
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#0F766E] transition-colors hover:bg-[#E6F4F1]/60"
              >
                Pair Hub
              </Link>
            </div>
          </div>
        </div>
      </main>

      <footer className="mx-auto w-full max-w-md">
        <Disclaimer />
      </footer>
    </div>
  );
}

export default SignIn;
