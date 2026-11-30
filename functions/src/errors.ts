/**
 * Structured application errors mapped to Firebase HttpsError at callable boundaries.
 * Pure module with zero firebase-functions import so core logic is directly unit-testable.
 */
export type AppErrorCode =
  | 'invalid-argument'
  | 'unauthenticated'
  | 'permission-denied'
  | 'not-found'
  | 'already-exists'
  | 'deadline-exceeded'
  | 'resource-exhausted'
  | 'failed-precondition'
  | 'aborted'
  | 'internal';

export class AppError extends Error {
  public readonly code: AppErrorCode;

  constructor(code: AppErrorCode, message: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

export const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function assertSafeId(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !SAFE_ID_PATTERN.test(value)) {
    throw new AppError('invalid-argument', `Invalid ${fieldName}.`);
  }
  return value;
}

export function sanitizeText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}
