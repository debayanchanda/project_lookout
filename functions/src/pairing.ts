import crypto from 'node:crypto';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { onCall } from 'firebase-functions/v2/https';
import { CALLABLE_OPTS, extractAuthContext, mapToHttpsError } from './config';
import {
  PAIRING_CREATE_MAX_PER_HOUR,
  PAIRING_CREATE_WINDOW_MS,
  PAIRING_FAILURE_MAX_PER_WINDOW,
  PAIRING_FAILURE_WINDOW_MS,
  claimPairingCodeCore,
  createPairingCodeCore,
  type ClaimPairingCodeInput,
  type CreatePairingCodeInput,
} from './pairingLogic';
import {
  checkAndConsumeRateLimit,
  isPairingFailureLimited,
  recordPairingFailure,
} from './rateLimit';
import { timestampToMillis } from './time';
import type { HomeDoc, MemberDoc, PairingCodeDoc, UserDoc } from './types';

function generateSixDigitCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export const createPairingCode = onCall<CreatePairingCodeInput>(CALLABLE_OPTS, async (request) => {
  try {
    const auth = extractAuthContext(request);
    const db = getFirestore();

    return await createPairingCodeCore(
      {
        getMemberRole: async (homeId, uid) => {
          const snap = await db
            .collection('homes')
            .doc(homeId)
            .collection('members')
            .doc(uid)
            .get();
          return snap.exists ? (snap.data() as MemberDoc).role : null;
        },
        consumeCreateRateLimit: async (homeId, nowMs) => {
          const res = await checkAndConsumeRateLimit(db, `pair_create_${homeId}`, {
            maxAttempts: PAIRING_CREATE_MAX_PER_HOUR,
            windowMs: PAIRING_CREATE_WINDOW_MS,
            nowMs,
          });
          return res.allowed;
        },
        generateCode: generateSixDigitCode,
        tryReserveCode: async (code, payload, nowMs) => {
          const codeRef = db.collection('pairingCodes').doc(code);
          return db.runTransaction(async (tx) => {
            const snap = await tx.get(codeRef);
            if (snap.exists) {
              const existing = snap.data() as PairingCodeDoc;
              const existingExpiresMs = timestampToMillis(existing.expiresAt);
              // Code is still active (unexpired) -> collision, retry with another code.
              if (existingExpiresMs !== null && existingExpiresMs > nowMs && !existing.usedBy) {
                return false;
              }
            }
            tx.set(codeRef, {
              homeId: payload.homeId,
              role: payload.role,
              createdBy: payload.createdBy,
              expiresAt: Timestamp.fromMillis(payload.expiresAtMs),
            });
            return true;
          });
        },
        now: () => Date.now(),
      },
      auth,
      request.data,
    );
  } catch (err) {
    throw mapToHttpsError(err);
  }
});

export const claimPairingCode = onCall<ClaimPairingCodeInput>(CALLABLE_OPTS, async (request) => {
  try {
    const auth = extractAuthContext(request);
    const db = getFirestore();

    return await claimPairingCodeCore(
      {
        isFailureLimited: (uid, nowMs) =>
          isPairingFailureLimited(db, uid, {
            maxAttempts: PAIRING_FAILURE_MAX_PER_WINDOW,
            windowMs: PAIRING_FAILURE_WINDOW_MS,
            nowMs,
          }),
        recordFailure: async (uid, nowMs) => {
          await recordPairingFailure(db, uid, {
            windowMs: PAIRING_FAILURE_WINDOW_MS,
            nowMs,
          });
        },
        runClaimTransaction: (fn) =>
          db.runTransaction(async (tx) => {
            const serverTs = FieldValue.serverTimestamp();
            return fn({
              getPairingCode: async (code) => {
                const snap = await tx.get(db.collection('pairingCodes').doc(code));
                return snap.exists ? (snap.data() as PairingCodeDoc) : null;
              },
              getHome: async (homeId) => {
                const snap = await tx.get(db.collection('homes').doc(homeId));
                if (!snap.exists) return null;
                const data = snap.data() as HomeDoc;
                return { name: data.name };
              },
              getMember: async (homeId, uid) => {
                const snap = await tx.get(
                  db.collection('homes').doc(homeId).collection('members').doc(uid),
                );
                return snap.exists ? (snap.data() as MemberDoc) : null;
              },
              getUser: async (uid) => {
                const snap = await tx.get(db.collection('users').doc(uid));
                if (!snap.exists) return null;
                const data = snap.data() as UserDoc;
                return {
                  homes: Array.isArray(data.homes) ? data.homes : [],
                  displayName: data.displayName ?? '',
                };
              },
              createMember: (homeId, uid, member) => {
                tx.set(db.collection('homes').doc(homeId).collection('members').doc(uid), {
                  role: member.role,
                  displayName: member.displayName,
                  fcmTokens: [],
                  joinedAt: serverTs,
                });
              },
              addHomeToUser: (uid, homeId, displayName, userExists) => {
                const userRef = db.collection('users').doc(uid);
                if (userExists) {
                  tx.update(userRef, { homes: FieldValue.arrayUnion(homeId) });
                } else {
                  tx.set(userRef, {
                    displayName,
                    homes: [homeId],
                    createdAt: serverTs,
                  });
                }
              },
              markCodeUsed: (code, uid) => {
                tx.update(db.collection('pairingCodes').doc(code), { usedBy: uid });
              },
            });
          }),
        now: () => Date.now(),
      },
      auth,
      request.data,
    );
  } catch (err) {
    throw mapToHttpsError(err);
  }
});
