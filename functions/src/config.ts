import { getApps, initializeApp } from 'firebase-admin/app';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { isAppError } from './errors';

// Ensure Firebase Admin SDK is initialized exactly once across modules.
if (getApps().length === 0) {
  initializeApp();
}

export const REGION = 'us-central1' as const;

export const CALLABLE_OPTS = {
  region: REGION,
  enforceAppCheck: !(process.env.FUNCTIONS_EMULATOR === 'true' && process.env.GCLOUD_PROJECT === 'demo-lookout'),
} as const;

export const TELEGRAM_ENABLED = process.env.ENABLE_TELEGRAM === 'true';
export const TELEGRAM_BOT_TOKEN = TELEGRAM_ENABLED ? defineSecret('TELEGRAM_BOT_TOKEN') : undefined;
export const TELEGRAM_WEBHOOK_SECRET = TELEGRAM_ENABLED ? defineSecret('TELEGRAM_WEBHOOK_SECRET') : undefined;
// Push works without optional messaging-provider credentials.
export const TELEGRAM_SECRETS = TELEGRAM_BOT_TOKEN ? [TELEGRAM_BOT_TOKEN] : [];

// Timing & policy constants (aligned with remoteconfig.template.json & spec §10/§11.5)
export const PAIRING_CODE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const TELEGRAM_LINK_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const DEMO_HOME_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const HUB_OFFLINE_THRESHOLD_MS = 2 * 60 * 1000; // 2 minutes

export const ESCALATION_REPEAT_MIN = 2;
export const ESCALATION_BACKUP_MIN = 5;
export const ESCALATION_SLOW_AFTER_MIN = 15;
export const ESCALATION_SLOW_INTERVAL_MIN = 5;
export const ESCALATION_MAX_MIN = 60;

export const MAX_HOMES_PER_USER = 10;

export function getPortalBaseUrl(): string {
  const raw = process.env.PORTAL_BASE_URL?.trim();
  return raw ? raw.replace(/\/+$/, '') : 'https://project-lookout-11c52.web.app';
}

export function getTelegramBotUsername(): string {
  const raw = process.env.TELEGRAM_BOT_USERNAME?.trim();
  return raw ? raw.replace(/^@/, '') : 'LookoutSafetyBot';
}

export function readSecretSafely(
  secret: { value(): string } | undefined,
  fallbackEnvKey: string,
): string {
  try {
    const val = secret?.value();
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  } catch {
    // Secret not bound in local/test runtime; fall back to env var.
  }
  return (process.env[fallbackEnvKey] ?? '').trim();
}

export interface AuthContext {
  uid: string;
  isAnonymous: boolean;
  displayName?: string;
}

export function extractAuthContext(
  request: Pick<CallableRequest<unknown>, 'auth'>,
): AuthContext | null {
  if (!request.auth?.uid) {
    return null;
  }
  const token = request.auth.token as Record<string, unknown> | undefined;
  const firebaseClaim = token?.firebase as { sign_in_provider?: unknown } | undefined;
  const signInProvider = firebaseClaim?.sign_in_provider;
  const isAnonymous = signInProvider === 'anonymous';
  const rawName = typeof token?.name === 'string' ? token.name.trim() : undefined;

  return {
    uid: request.auth.uid,
    isAnonymous,
    displayName: rawName && rawName.length > 0 ? rawName.slice(0, 100) : undefined,
  };
}

export function mapToHttpsError(err: unknown): HttpsError {
  if (err instanceof HttpsError) {
    return err;
  }
  if (isAppError(err)) {
    return new HttpsError(err.code, err.message);
  }
  return new HttpsError('internal', 'An unexpected server error occurred.');
}
