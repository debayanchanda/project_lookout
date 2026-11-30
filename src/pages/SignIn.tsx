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
} from 'lucide-react';
import {
  completeGoogleRedirectSignIn,
  signInWithGoogle,
  watchAuth,
} from '@/data/auth';
import { firestoreRepos } from '@/data/repos';
import { Disclaimer } from '@/ui';
import { LookoutMark } from '@/ui/LookoutBrand';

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
    <div className="flex min-h-dvh flex-col bg-[#F8F7F4] px-4 py-6 text-[#171C26] sm:px-6 sm:py-10">
      <div className="mx-auto w-full max-w-md">
        <Link
          to="/"
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-2 text-sm font-medium text-[#525D70] hover:text-[#171C26]"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Back to Lookout</span>
        </Link>
      </div>

      <main className="mx-auto my-auto w-full max-w-md py-6">
        <div className="surface-card p-6 sm:p-8">
          {/* Brand header */}
          <div className="flex flex-col items-start">
            <LookoutMark tiled size={42} />
            <h1 className="mt-5 page-title text-[#171C26]">
              Sign in to Lookout
            </h1>
            <p className="page-intro text-[#525D70]">
              Check on your home and respond to alerts.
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

          {/* Primary Google Sign-In CTA */}
          <div className="mt-7">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleGoogleSignIn()}
              className="btn-primary min-h-[50px] w-full px-5 text-sm sm:text-base disabled:cursor-not-allowed disabled:opacity-60"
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
          <div className="mt-7 border-t border-[#E5E1D8] pt-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#525D70]">
              Or explore first
            </p>
            <div className="mt-2 divide-y divide-[#E5E1D8]/70">
              <Link
                to="/home/demo"
                className="flex min-h-[46px] w-full items-center justify-between gap-2 py-2 text-sm font-medium text-[#171C26] hover:text-[#0F766E]"
              >
                <span className="inline-flex items-center gap-2.5">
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
                className="flex min-h-[46px] w-full items-center justify-between gap-2 py-2 text-sm font-medium text-[#171C26] hover:text-[#0F766E]"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Play className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                  <span>Run Guided Demo</span>
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-[#525D70]" aria-hidden="true" />
              </Link>

              <Link
                to="/hub/pair"
                className="flex min-h-[46px] w-full items-center justify-between gap-2 py-2 text-sm font-medium text-[#171C26] hover:text-[#0F766E]"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Monitor className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                  <span>Pair a Home Hub computer</span>
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-[#525D70]" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      </main>

      <footer className="mx-auto w-full max-w-md pt-4">
        <Disclaimer compact />
      </footer>
    </div>
  );
}

export default SignIn;
