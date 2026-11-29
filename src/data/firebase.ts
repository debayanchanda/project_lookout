/**
 * Firebase Web SDK bootstrap for Lookout.
 *
 * Security invariants (§2, §15, §29):
 *  - App Check (reCAPTCHA Enterprise) is initialized BEFORE Firestore, Storage,
 *    Functions, Remote Config, or AI Logic.
 *  - Debug token is strictly gated on import.meta.env.DEV and never bundled
 *    into production builds.
 *  - All AI inference routes through firebase/ai (GoogleAIBackend).
 */
import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  type AppCheck,
} from 'firebase/app-check';
import { getAI, GoogleAIBackend, type AI } from 'firebase/ai';
import { getAuth, type Auth } from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import { getFunctions, type Functions } from 'firebase/functions';
import { getRemoteConfig, type RemoteConfig } from 'firebase/remote-config';
import { getStorage, type FirebaseStorage } from 'firebase/storage';

export interface FirebaseRuntimeStatus {
  configured: boolean;
  appCheckInitialized: boolean;
  appCheckError: string | null;
  projectId: string;
}

const env = import.meta.env ?? ({} as ImportMetaEnv);

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY ?? '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  projectId: env.VITE_FIREBASE_PROJECT_ID ?? '',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET ?? '',
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? '',
  appId: env.VITE_FIREBASE_APP_ID ?? '',
};

export const firebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId,
);

let app: FirebaseApp | null = null;
let appCheck: AppCheck | null = null;
let ai: AI | null = null;
let db: Firestore | null = null;
let auth: Auth | null = null;
let storage: FirebaseStorage | null = null;
let rc: RemoteConfig | null = null;
let functions: Functions | null = null;
let appCheckError: string | null = null;

if (firebaseConfigured) {
  app = getApps().length > 0 ? getApps()[0]! : initializeApp(firebaseConfig);

  // App Check MUST be initialized before Firestore, Storage, Functions, AI Logic.
  if (typeof window !== 'undefined') {
    try {
      if (env.DEV && env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN) {
        (globalThis as Record<string, unknown>).FIREBASE_APPCHECK_DEBUG_TOKEN =
          env.VITE_FIREBASE_APPCHECK_DEBUG_TOKEN;
      }
      const siteKey = env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY;
      if (siteKey) {
        appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaEnterpriseProvider(siteKey),
          isTokenAutoRefreshEnabled: true,
        });
      }
    } catch (err) {
      appCheckError = err instanceof Error ? err.message : String(err);
    }
  }

  ai = getAI(app, { backend: new GoogleAIBackend() });

  try {
    db =
      typeof window !== 'undefined' && typeof indexedDB !== 'undefined'
        ? initializeFirestore(app, {
            localCache: persistentLocalCache({
              tabManager: persistentMultipleTabManager(),
            }),
          })
        : getFirestore(app);
  } catch {
    db = getFirestore(app);
  }

  auth = getAuth(app);
  storage = getStorage(app);
  functions = getFunctions(app, env.VITE_FIREBASE_FUNCTIONS_REGION || 'us-central1');

  if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') {
    try {
      rc = getRemoteConfig(app);
    } catch {
      rc = null;
    }
  }
}

export const firebaseStatus: FirebaseRuntimeStatus = {
  configured: firebaseConfigured,
  appCheckInitialized: Boolean(appCheck),
  appCheckError,
  projectId: firebaseConfig.projectId || 'unconfigured',
};

export { app, appCheck, ai, db, auth, storage, rc, functions };
