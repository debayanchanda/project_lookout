import { FieldValue, Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { onCall } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import {
  CALLABLE_OPTS,
  MAX_HOMES_PER_USER,
  extractAuthContext,
  mapToHttpsError,
} from './config';
import { AppError, assertSafeId } from './errors';
import {
  assertCanRemoveMember,
  computePrivacyUntilMs,
  validateApplyPrivacyInput,
  validateCreateHomeInput,
  validateDemoHomeInput,
  validateRemoveMemberInput,
  type ApplyPrivacyInput,
  type CreateDemoHomeInput,
  type CreateHomeInput,
  type RemoveMemberInput,
} from './homesLogic';
import { checkAndConsumeRateLimit } from './rateLimit';
import type { MemberDoc, Role } from './types';

const DEMO_RATE_LIMIT_MAX = 5;
const DEMO_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour

/**
 * Deletes a home, all of its Firestore subcollections, associated pairing/Telegram
 * tokens, Storage files under homes/{homeId}/, and removes homeId from every member's
 * users/{uid}.homes list. Reused by both deleteHome and cleanupDemoHomes.
 */
export async function deleteHomeCompletely(db: Firestore, homeId: string): Promise<void> {
  const homeRef = db.collection('homes').doc(homeId);

  // 1. Collect members and remove homeId from users/{uid}.homes
  const membersSnap = await homeRef.collection('members').get();
  await Promise.all(
    membersSnap.docs.map(async (memberDoc) => {
      const userRef = db.collection('users').doc(memberDoc.id);
      try {
        await userRef.update({ homes: FieldValue.arrayRemove(homeId) });
      } catch {
        // User profile may not exist or already cleaned up.
      }
    }),
  );

  // 2. Best-effort cleanup of outstanding pairing codes and Telegram links for this home
  for (const collectionName of ['pairingCodes', 'telegramLinks']) {
    try {
      const refsSnap = await db.collection(collectionName).where('homeId', '==', homeId).get();
      if (!refsSnap.empty) {
        const batch = db.batch();
        for (const doc of refsSnap.docs) {
          batch.delete(doc.ref);
        }
        await batch.commit();
      }
    } catch (err) {
      logger.warn(`Failed cleaning ${collectionName} for home ${homeId}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 3. Recursively delete Firestore home document & all subcollections
  await db.recursiveDelete(homeRef);

  // 4. Delete all Cloud Storage objects under homes/{homeId}/
  try {
    const bucket = getStorage().bucket();
    await bucket.deleteFiles({ prefix: `homes/${homeId}/`, force: true });
  } catch (err) {
    logger.warn(`Storage cleanup warning for home ${homeId}`, {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export const createHome = onCall<CreateHomeInput>(CALLABLE_OPTS, async (request) => {
  try {
    const auth = extractAuthContext(request);
    const input = validateCreateHomeInput(auth, request.data);
    const uid = auth!.uid;

    const db = getFirestore();
    const homeRef = db.collection('homes').doc();
    const homeId = homeRef.id;
    const memberRef = homeRef.collection('members').doc(uid);
    const userRef = db.collection('users').doc(uid);

    await db.runTransaction(async (tx) => {
      const userSnap = await tx.get(userRef);
      const existingHomes = userSnap.exists
        ? ((userSnap.data()?.homes as string[] | undefined) ?? [])
        : [];
      if (existingHomes.length >= MAX_HOMES_PER_USER) {
        throw new AppError(
          'resource-exhausted',
          `You can belong to at most ${MAX_HOMES_PER_USER} homes.`,
        );
      }

      const nowTs = FieldValue.serverTimestamp();
      tx.set(homeRef, {
        name: input.name,
        timezone: input.timezone,
        ownerUid: uid,
        demo: false,
        createdAt: nowTs,
        settings: input.settings,
        privacyUntil: null,
        zones: [],
        consentConfirmedAt: nowTs,
      });

      tx.set(memberRef, {
        role: 'owner',
        displayName: input.displayName,
        fcmTokens: [],
        joinedAt: nowTs,
      });

      if (userSnap.exists) {
        tx.update(userRef, { homes: FieldValue.arrayUnion(homeId) });
      } else {
        tx.set(userRef, {
          displayName: input.displayName,
          homes: [homeId],
          createdAt: nowTs,
        });
      }
    });

    return { homeId };
  } catch (err) {
    throw mapToHttpsError(err);
  }
});

export const createDemoHome = onCall<CreateDemoHomeInput>(CALLABLE_OPTS, async (request) => {
  try {
    const auth = extractAuthContext(request);
    const input = validateDemoHomeInput(auth, request.data);
    const uid = auth!.uid;

    const db = getFirestore();
    const limit = await checkAndConsumeRateLimit(db, `demo_${uid}`, {
      maxAttempts: DEMO_RATE_LIMIT_MAX,
      windowMs: DEMO_RATE_LIMIT_WINDOW_MS,
    });
    if (!limit.allowed) {
      throw new AppError(
        'resource-exhausted',
        'Demo home limit reached (max 5 per hour). Please try again later.',
      );
    }

    const homeRef = db.collection('homes').doc();
    const homeId = homeRef.id;
    const memberRef = homeRef.collection('members').doc(uid);
    const userRef = db.collection('users').doc(uid);

    await db.runTransaction(async (tx) => {
      const userSnap = await tx.get(userRef);
      const existingHomes = userSnap.exists
        ? ((userSnap.data()?.homes as string[] | undefined) ?? [])
        : [];
      // Keep users/{uid}.homes bounded to MAX_HOMES_PER_USER (firestore.rules validUser limit = 10)
      const nextHomes =
        existingHomes.length >= MAX_HOMES_PER_USER
          ? [...existingHomes.slice(-(MAX_HOMES_PER_USER - 1)), homeId]
          : [...existingHomes, homeId];

      const nowTs = FieldValue.serverTimestamp();
      tx.set(homeRef, {
        name: input.name,
        timezone: input.timezone,
        ownerUid: uid,
        demo: true,
        createdAt: nowTs,
        settings: {
          cloudFramesAllowed: true,
          alertImagesEnabled: false,
          strictLocal: false,
        },
        privacyUntil: null,
        zones: input.zones,
      });

      // Demo visitor gets role 'owner' so their Hub can write alerts/notes/answers seamlessly under firestore.rules.
      tx.set(memberRef, {
        role: 'owner',
        displayName: input.displayName,
        fcmTokens: [],
        joinedAt: nowTs,
      });

      if (userSnap.exists) {
        tx.update(userRef, { homes: nextHomes });
      } else {
        tx.set(userRef, {
          displayName: input.displayName,
          homes: [homeId],
          createdAt: nowTs,
        });
      }
    });

    return { homeId };
  } catch (err) {
    throw mapToHttpsError(err);
  }
});

export const applyPrivacyMode = onCall<ApplyPrivacyInput>(CALLABLE_OPTS, async (request) => {
  try {
    const auth = extractAuthContext(request);
    const input = validateApplyPrivacyInput(auth, request.data);
    const uid = auth!.uid;
    const nowMs = Date.now();

    const db = getFirestore();
    const homeRef = db.collection('homes').doc(input.homeId);
    const memberRef = homeRef.collection('members').doc(uid);
    const commandRef = input.commandId
      ? homeRef.collection('commands').doc(input.commandId)
      : null;

    const privacyUntilMs = computePrivacyUntilMs(input.minutes, nowMs);
    const privacyUntil =
      privacyUntilMs === null ? null : Timestamp.fromMillis(privacyUntilMs);

    await db.runTransaction(async (tx) => {
      const [homeSnap, memberSnap, commandSnap] = await Promise.all([
        tx.get(homeRef),
        tx.get(memberRef),
        commandRef ? tx.get(commandRef) : Promise.resolve(null),
      ]);

      if (!homeSnap.exists) {
        throw new AppError('not-found', 'Home not found.');
      }

      const memberRole = memberSnap.exists
        ? ((memberSnap.data() as MemberDoc).role as Role)
        : null;
      if (memberRole !== 'owner' && memberRole !== 'hub') {
        throw new AppError(
          'permission-denied',
          'Only the home owner or Hub can apply privacy mode.',
        );
      }

      tx.update(homeRef, { privacyUntil });

      if (commandRef && commandSnap?.exists) {
        const cmdData = commandSnap.data() as { kind?: string; status?: string };
        if (cmdData.kind === 'privacy' && cmdData.status === 'pending') {
          tx.update(commandRef, { status: 'done' });
        }
      }
    });

    return { homeId: input.homeId, privacyUntilMs };
  } catch (err) {
    throw mapToHttpsError(err);
  }
});

export const removeMember = onCall<RemoveMemberInput>(CALLABLE_OPTS, async (request) => {
  try {
    const auth = extractAuthContext(request);
    const { homeId, targetUid } = validateRemoveMemberInput(auth, request.data);
    const callerUid = auth!.uid;

    const db = getFirestore();
    const homeRef = db.collection('homes').doc(homeId);
    const membersCol = homeRef.collection('members');
    const targetUserRef = db.collection('users').doc(targetUid);

    await db.runTransaction(async (tx) => {
      const [homeSnap, membersSnap, targetUserSnap] = await Promise.all([
        tx.get(homeRef),
        tx.get(membersCol),
        tx.get(targetUserRef),
      ]);

      if (!homeSnap.exists) {
        throw new AppError('not-found', 'Home not found.');
      }

      let callerRole: Role | null = null;
      let targetRole: Role | null = null;
      let ownerCount = 0;

      for (const doc of membersSnap.docs) {
        const role = (doc.data() as MemberDoc).role;
        if (role === 'owner') ownerCount++;
        if (doc.id === callerUid) callerRole = role;
        if (doc.id === targetUid) targetRole = role;
      }

      assertCanRemoveMember({ callerRole, targetRole, ownerCount });

      tx.delete(membersCol.doc(targetUid));
      if (targetUserSnap.exists) {
        tx.update(targetUserRef, { homes: FieldValue.arrayRemove(homeId) });
      }
    });

    return { removed: true, homeId, targetUid };
  } catch (err) {
    throw mapToHttpsError(err);
  }
});

export const deleteHome = onCall<{ homeId?: unknown }>(CALLABLE_OPTS, async (request) => {
  try {
    const auth = extractAuthContext(request);
    if (!auth) {
      throw new AppError('unauthenticated', 'Authentication required.');
    }
    const homeId = assertSafeId(request.data?.homeId, 'homeId');

    const db = getFirestore();
    const homeRef = db.collection('homes').doc(homeId);
    const [homeSnap, memberSnap] = await Promise.all([
      homeRef.get(),
      homeRef.collection('members').doc(auth.uid).get(),
    ]);

    if (!homeSnap.exists) {
      throw new AppError('not-found', 'Home not found.');
    }

    const role = memberSnap.exists ? (memberSnap.data() as MemberDoc).role : null;
    if (role !== 'owner') {
      throw new AppError('permission-denied', 'Only the home owner can delete this home.');
    }

    await deleteHomeCompletely(db, homeId);

    return { deleted: true, homeId };
  } catch (err) {
    throw mapToHttpsError(err);
  }
});
