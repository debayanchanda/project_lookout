/**
 * Firebase Auth & Web Push (FCM) token registration for Lookout (§12, CONTRACT §4 & §5).
 *
 * Offline/unconfigured demo fallback:
 *  - `signInDemo()` uses Firebase `signInAnonymously` when available, and falls back
 *    cleanly to deterministic `LOCAL_DEMO_UID` ('local-demo-visitor') when Firebase
 *    is unconfigured or the browser is offline.
 */
import {
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { arrayRemove, arrayUnion, doc, updateDoc } from 'firebase/firestore';
import { deleteToken, getMessaging, getToken, isSupported } from 'firebase/messaging';
import { app, auth, db, firebaseConfigured } from '@/data/firebase';

export const LOCAL_DEMO_UID = 'local-demo-visitor';

export interface AuthUser {
  uid: string;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
  isAnonymous: boolean;
}

const localAuthListeners = new Set<(user: AuthUser | null) => void>();
let localFallbackUser: AuthUser | null = null;

function toAuthUser(user: User): AuthUser {
  return {
    uid: user.uid,
    displayName: user.displayName,
    email: user.email,
    photoURL: user.photoURL,
    isAnonymous: user.isAnonymous,
  };
}

function setLocalFallbackUser(user: AuthUser | null): void {
  localFallbackUser = user;
  for (const listener of localAuthListeners) {
    listener(user);
  }
}

/**
 * Signs in a caregiver or home owner with Google.
 * Uses popup first and falls back to redirect if the browser blocks popups.
 */
export async function signInWithGoogle(): Promise<User> {
  if (!firebaseConfigured || !auth) {
    throw new Error('Firebase Auth is not configured in this environment.');
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    const cred = await signInWithPopup(auth, provider);
    setLocalFallbackUser(null);
    return cred.user;
  } catch (err: unknown) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';

    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, provider);
      throw new Error('Redirecting to Google sign-in...');
    }
    throw err;
  }
}

/**
 * Completes a pending Google redirect sign-in if the browser returned from
 * `signInWithRedirect` (e.g. when popups were blocked).
 */
export async function completeGoogleRedirectSignIn(): Promise<User | null> {
  if (!firebaseConfigured || !auth) return null;
  const cred = await getRedirectResult(auth);
  if (cred?.user) {
    setLocalFallbackUser(null);
    return cred.user;
  }
  return null;
}

/**
 * Signs in a demo visitor anonymously.
 * If Firebase is unconfigured, the browser is offline, or auth times out,
 * returns deterministic `LOCAL_DEMO_UID` so the guided demo works cleanly
 * without network dependencies.
 */
export async function signInDemo(timeoutMs = 4_000): Promise<string> {
  const fallbackToLocal = (): string => {
    setLocalFallbackUser({
      uid: LOCAL_DEMO_UID,
      displayName: 'Demo visitor',
      email: null,
      photoURL: null,
      isAnonymous: true,
    });
    return LOCAL_DEMO_UID;
  };

  if (!firebaseConfigured || !auth) {
    return fallbackToLocal();
  }

  if (auth.currentUser) {
    return auth.currentUser.uid;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return fallbackToLocal();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const cred = await Promise.race([
      signInAnonymously(auth),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('auth-timeout')), timeoutMs);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    setLocalFallbackUser(null);
    return cred.user.uid;
  } catch {
    if (timer !== undefined) clearTimeout(timer);
    return fallbackToLocal();
  }
}

/**
 * Signs out the current Firebase or local fallback user.
 */
export async function signOutUser(): Promise<void> {
  setLocalFallbackUser(null);
  if (firebaseConfigured && auth) {
    const uid = auth.currentUser?.uid;
    if (uid) {
      const registrations = readPushRegistrations().filter((r) => r.uid === uid);
      await Promise.all(registrations.map((r) => unregisterWebPushToken(r.homeId, uid, r.token)));
      if (app && registrations.length) {
        try { await deleteToken(getMessaging(app)); } catch { /* best effort */ }
      }
      writePushRegistrations(readPushRegistrations().filter((r) => r.uid !== uid));
    }
    await signOut(auth);
  }
}

/**
 * Subscribes to authentication state changes.
 * Returns an unsubscribe function.
 */
export function watchAuth(cb: (user: AuthUser | null) => void): () => void {
  const localListener = (u: AuthUser | null) => {
    if (!auth?.currentUser) {
      cb(u);
    }
  };
  localAuthListeners.add(localListener);

  if (!firebaseConfigured || !auth) {
    cb(localFallbackUser);
    return () => {
      localAuthListeners.delete(localListener);
    };
  }

  const unsubFirebase = onAuthStateChanged(auth, (user) => {
    if (user) {
      cb(toAuthUser(user));
    } else {
      cb(localFallbackUser);
    }
  });

  return () => {
    localAuthListeners.delete(localListener);
    unsubFirebase();
  };
}

/**
 * Registers the browser's FCM web push token via `/firebase-messaging-sw.js`
 * and persists it via `arrayUnion` on `homes/{homeId}/members/{uid}.fcmTokens`.
 *
 * Requires `VITE_FIREBASE_VAPID_KEY` and granted Notification permission.
 * Never throws; returns `null` when unavailable or unpermitted.
 */
type PushRegistration = { homeId: string; uid: string; token: string };
const PUSH_REGISTRATIONS_KEY = 'lookout_push_registrations';
function readPushRegistrations(): PushRegistration[] {
  try { return JSON.parse(localStorage.getItem(PUSH_REGISTRATIONS_KEY) ?? '[]'); }
  catch { return []; }
}
function writePushRegistrations(registrations: PushRegistration[]): void {
  try { localStorage.setItem(PUSH_REGISTRATIONS_KEY, JSON.stringify(registrations)); }
  catch { /* Browser may restrict persistence. */ }
}

export async function registerWebPushToken(
  homeId: string,
  uid: string,
): Promise<string | null> {
  const vapidKey = import.meta.env?.VITE_FIREBASE_VAPID_KEY;
  if (!vapidKey || !firebaseConfigured || !app || !db) {
    return null;
  }
  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    Notification.permission !== 'granted'
  ) {
    return null;
  }

  try {
    const supported = await isSupported();
    if (!supported) return null;

    const registration = await navigator.serviceWorker.register(
      '/firebase-messaging-sw.js',
      { scope: '/push/' },
    );
    const messaging = getMessaging(app);
    const token = await getToken(messaging, {
      vapidKey,
      serviceWorkerRegistration: registration,
    });
    if (!token) return null;

    await updateDoc(doc(db, 'homes', homeId, 'members', uid), {
      fcmTokens: arrayUnion(token),
    });
    writePushRegistrations([
      ...readPushRegistrations().filter((r) => r.homeId !== homeId || r.uid !== uid),
      { homeId, uid, token },
    ]);
    return token;
  } catch {
    return null;
  }
}

/**
 * Removes a web push token from `homes/{homeId}/members/{uid}.fcmTokens` on sign-out.
 */
export async function unregisterWebPushToken(
  homeId: string,
  uid: string,
  token: string,
): Promise<void> {
  if (!firebaseConfigured || !db || !token) return;
  try {
    await updateDoc(doc(db, 'homes', homeId, 'members', uid), {
      fcmTokens: arrayRemove(token),
    });
  } catch {
    // Best-effort cleanup on sign-out
  }
}
