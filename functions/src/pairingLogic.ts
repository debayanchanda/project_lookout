import { AppError, assertSafeId, sanitizeText } from './errors';
import { timestampToMillis } from './time';
import type { HomeDoc, MemberDoc, PairingCodeDoc, UserDoc } from './types';

export const PAIRING_CODE_PATTERN = /^\d{6}$/;
export const PAIRING_CREATE_MAX_PER_HOUR = 10;
export const PAIRING_CREATE_WINDOW_MS = 60 * 60 * 1000;
export const PAIRING_FAILURE_MAX_PER_WINDOW = 5;
export const PAIRING_FAILURE_WINDOW_MS = 10 * 60 * 1000;
export const PAIRING_CODE_TTL_MS = 15 * 60 * 1000;
export const PAIRING_COLLISION_RETRIES = 5;
export const MAX_HOMES_PER_USER = 10;

export interface PairingAuthInfo {
  uid: string;
  isAnonymous: boolean;
  displayName?: string;
}

export interface CreatePairingCodeInput {
  homeId?: unknown;
  role?: unknown;
}

export interface CreatePairingCodeResult {
  code: string;
  expiresAt: number;
  qr: string;
}

export interface CreatePairingDeps {
  getMemberRole: (homeId: string, uid: string) => Promise<MemberDoc['role'] | null>;
  consumeCreateRateLimit: (homeId: string, nowMs: number) => Promise<boolean>;
  generateCode: () => string;
  tryReserveCode: (
    code: string,
    payload: { homeId: string; role: 'caregiver' | 'hub'; createdBy: string; expiresAtMs: number },
    nowMs: number,
  ) => Promise<boolean>;
  now: () => number;
}

export async function createPairingCodeCore(
  deps: CreatePairingDeps,
  auth: PairingAuthInfo | null,
  raw: CreatePairingCodeInput | undefined,
): Promise<CreatePairingCodeResult> {
  if (!auth) {
    throw new AppError('unauthenticated', 'Authentication required.');
  }

  const data = raw ?? {};
  const homeId = assertSafeId(data.homeId, 'homeId');
  const role = data.role;
  if (role !== 'caregiver' && role !== 'hub') {
    throw new AppError('invalid-argument', 'role must be "caregiver" or "hub".');
  }

  const callerRole = await deps.getMemberRole(homeId, auth.uid);
  if (callerRole !== 'owner') {
    throw new AppError('permission-denied', 'Only the home owner can create pairing codes.');
  }

  const nowMs = deps.now();
  const allowed = await deps.consumeCreateRateLimit(homeId, nowMs);
  if (!allowed) {
    throw new AppError(
      'resource-exhausted',
      'Pairing code limit reached (max 10 per hour per home).',
    );
  }

  const expiresAtMs = nowMs + PAIRING_CODE_TTL_MS;

  for (let attempt = 0; attempt < PAIRING_COLLISION_RETRIES; attempt++) {
    const code = deps.generateCode();
    if (!PAIRING_CODE_PATTERN.test(code)) {
      continue;
    }
    const reserved = await deps.tryReserveCode(
      code,
      { homeId, role, createdBy: auth.uid, expiresAtMs },
      nowMs,
    );
    if (reserved) {
      return {
        code,
        expiresAt: expiresAtMs,
        qr: `fsm://pair?code=${code}`,
      };
    }
  }

  throw new AppError('aborted', 'Could not generate a unique pairing code. Please try again.');
}

export interface ClaimPairingCodeInput {
  code?: unknown;
  deviceName?: unknown;
  displayName?: unknown;
  /** Intentionally ignored per §29.3 — role is ALWAYS derived from the stored pairing code. */
  role?: unknown;
}

export interface ClaimPairingCodeResult {
  homeId: string;
  homeName: string;
  role: 'caregiver' | 'hub';
}

export interface ClaimTxStore {
  getPairingCode: (code: string) => Promise<PairingCodeDoc | null>;
  getHome: (homeId: string) => Promise<Pick<HomeDoc, 'name'> | null>;
  getMember: (homeId: string, uid: string) => Promise<MemberDoc | null>;
  getUser: (uid: string) => Promise<Pick<UserDoc, 'homes' | 'displayName'> | null>;
  createMember: (
    homeId: string,
    uid: string,
    member: { role: 'caregiver' | 'hub'; displayName: string },
  ) => void;
  addHomeToUser: (uid: string, homeId: string, displayName: string, userExists: boolean) => void;
  markCodeUsed: (code: string, uid: string) => void;
}

export interface ClaimPairingDeps {
  isFailureLimited: (uid: string, nowMs: number) => Promise<boolean>;
  recordFailure: (uid: string, nowMs: number) => Promise<void>;
  runClaimTransaction: <T>(fn: (tx: ClaimTxStore) => Promise<T>) => Promise<T>;
  now: () => number;
}

const FAILURE_COUNTED_CODES = new Set([
  'invalid-argument',
  'not-found',
  'deadline-exceeded',
  'already-exists',
  'permission-denied',
]);

export async function claimPairingCodeCore(
  deps: ClaimPairingDeps,
  auth: PairingAuthInfo | null,
  raw: ClaimPairingCodeInput | undefined,
): Promise<ClaimPairingCodeResult> {
  if (!auth) {
    throw new AppError('unauthenticated', 'Authentication required.');
  }

  const nowMs = deps.now();

  // Check brute-force failure rate limit BEFORE starting the transaction (§29.3).
  if (await deps.isFailureLimited(auth.uid, nowMs)) {
    throw new AppError(
      'resource-exhausted',
      'Too many failed pairing attempts. Please try again in 10 minutes.',
    );
  }

  const data = raw ?? {};
  const normalizedCode = typeof data.code === 'string' ? data.code.trim() : '';
  if (!PAIRING_CODE_PATTERN.test(normalizedCode)) {
    await deps.recordFailure(auth.uid, nowMs);
    throw new AppError('not-found', 'Pairing code not found.');
  }

  const requestedDisplayName =
    sanitizeText(data.deviceName, 100) ?? sanitizeText(data.displayName, 100) ?? auth.displayName;

  try {
    return await deps.runClaimTransaction(async (tx) => {
      const codeDoc = await tx.getPairingCode(normalizedCode);
      if (!codeDoc) {
        throw new AppError('not-found', 'Pairing code not found.');
      }

      // Synchronous expiry check (TTL deletion is asynchronous per §29.3).
      const expiresAtMs = timestampToMillis(codeDoc.expiresAt);
      if (expiresAtMs === null || expiresAtMs <= nowMs) {
        throw new AppError('deadline-exceeded', 'Code expired. Ask for a new one.');
      }

      if (codeDoc.usedBy) {
        throw new AppError('already-exists', 'Code already used.');
      }

      // CRITICAL §29.3: Derive role strictly from stored pairingCodes/{code}.role.
      const storedRole = codeDoc.role;
      if (storedRole !== 'caregiver' && storedRole !== 'hub') {
        throw new AppError('failed-precondition', 'Pairing code has an invalid role.');
      }

      // Per §11.5: Caregiver role requires non-anonymous sign-in (Google); Hub allows anonymous.
      if (storedRole === 'caregiver' && auth.isAnonymous) {
        throw new AppError(
          'permission-denied',
          'Google sign-in is required to join a home as a caregiver.',
        );
      }

      const [homeDoc, existingMember, existingUser] = await Promise.all([
        tx.getHome(codeDoc.homeId),
        tx.getMember(codeDoc.homeId, auth.uid),
        tx.getUser(auth.uid),
      ]);

      if (!homeDoc) {
        throw new AppError('not-found', 'Home no longer exists.');
      }

      if (existingMember) {
        throw new AppError('already-exists', 'You are already a member of this home.');
      }

      const existingHomes = existingUser?.homes ?? [];
      if (existingHomes.length >= MAX_HOMES_PER_USER && !existingHomes.includes(codeDoc.homeId)) {
        throw new AppError(
          'resource-exhausted',
          `You can belong to at most ${MAX_HOMES_PER_USER} homes.`,
        );
      }

      const memberDisplayName =
        requestedDisplayName ?? (storedRole === 'hub' ? 'Home Hub' : 'Caregiver');

      tx.createMember(codeDoc.homeId, auth.uid, {
        role: storedRole,
        displayName: memberDisplayName,
      });
      tx.addHomeToUser(
        auth.uid,
        codeDoc.homeId,
        existingUser?.displayName || memberDisplayName,
        existingUser !== null,
      );
      tx.markCodeUsed(normalizedCode, auth.uid);

      return {
        homeId: codeDoc.homeId,
        homeName: homeDoc.name,
        role: storedRole,
      };
    });
  } catch (err) {
    // CRITICAL §29.3: Record failed attempt OUTSIDE the aborted claim transaction.
    if (err instanceof AppError && FAILURE_COUNTED_CODES.has(err.code)) {
      await deps.recordFailure(auth.uid, nowMs);
    }
    throw err;
  }
}
