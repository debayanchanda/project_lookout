import { Timestamp, type Firestore } from 'firebase-admin/firestore';

export interface SlidingWindowLimit {
  maxAttempts: number;
  windowMs: number;
  nowMs?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
}

export const RATE_LIMITS_COLLECTION = '_rateLimits';
export const PAIRING_FAILURES_COLLECTION = '_pairingFailures';

/**
 * Sliding-window rate limiter backed by a Firestore transaction.
 * Consumes a slot only when allowed.
 */
export async function checkAndConsumeRateLimit(
  db: Firestore,
  docId: string,
  opts: SlidingWindowLimit,
): Promise<RateLimitResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = nowMs - opts.windowMs;
  const ref = db.collection(RATE_LIMITS_COLLECTION).doc(docId);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const rawAttempts = snap.exists ? (snap.data()?.attempts as unknown) : [];
    const recent = Array.isArray(rawAttempts)
      ? rawAttempts.filter((t): t is number => typeof t === 'number' && t > cutoff)
      : [];

    if (recent.length >= opts.maxAttempts) {
      return { allowed: false, count: recent.length };
    }

    recent.push(nowMs);
    tx.set(ref, {
      attempts: recent,
      updatedAt: Timestamp.fromMillis(nowMs),
    });

    return { allowed: true, count: recent.length };
  });
}

/**
 * Checks whether a uid has exceeded pairing failure rate limits.
 * Read-only so it can be checked before running the pairing claim transaction.
 */
export async function isPairingFailureLimited(
  db: Firestore,
  uid: string,
  opts: SlidingWindowLimit,
): Promise<boolean> {
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = nowMs - opts.windowMs;
  const snap = await db.collection(PAIRING_FAILURES_COLLECTION).doc(uid).get();
  if (!snap.exists) return false;

  const rawAttempts = snap.data()?.attempts as unknown;
  const recent = Array.isArray(rawAttempts)
    ? rawAttempts.filter((t): t is number => typeof t === 'number' && t > cutoff)
    : [];
  return recent.length >= opts.maxAttempts;
}

/**
 * Persists a failed pairing attempt in its OWN transaction so failures remain
 * recorded even when the pairing claim transaction aborts (§29.3).
 */
export async function recordPairingFailure(
  db: Firestore,
  uid: string,
  opts: { windowMs: number; nowMs?: number },
): Promise<number> {
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = nowMs - opts.windowMs;
  const ref = db.collection(PAIRING_FAILURES_COLLECTION).doc(uid);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const rawAttempts = snap.exists ? (snap.data()?.attempts as unknown) : [];
    const recent = Array.isArray(rawAttempts)
      ? rawAttempts.filter((t): t is number => typeof t === 'number' && t > cutoff)
      : [];
    recent.push(nowMs);
    tx.set(ref, {
      attempts: recent,
      updatedAt: Timestamp.fromMillis(nowMs),
    });
    return recent.length;
  });
}
