import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { getMessaging, type MulticastMessage } from 'firebase-admin/messaging';
import { getStorage } from 'firebase-admin/storage';
import * as logger from 'firebase-functions/logger';
import { getPortalBaseUrl, readSecretSafely, TELEGRAM_BOT_TOKEN } from './config';
import type { NotifyDeps } from './notify';
import type { ContactDoc, HomeDoc, MemberDoc } from './types';

const DELIVERIES_COLLECTION = '_deliveries';

export function createAdminNotifyDeps(db: Firestore): NotifyDeps {
  const messaging = getMessaging();
  const bucket = getStorage().bucket();
  const telegramBotToken = process.env.ENABLE_TELEGRAM === 'true'
    ? readSecretSafely(TELEGRAM_BOT_TOKEN, 'TELEGRAM_BOT_TOKEN') : '';

  return {
    sendMulticast: async (message) => {
      const response = await messaging.sendEachForMulticast(
        message as unknown as MulticastMessage,
      );
      return {
        successCount: response.successCount,
        failureCount: response.failureCount,
        responses: response.responses.map((r) => ({
          success: r.success,
          messageId: r.messageId,
          error: r.error ? { code: r.error.code, message: r.error.message } : undefined,
        })),
      };
    },
    removeMemberTokens: async (homeId, memberUid, invalidTokens) => {
      if (invalidTokens.length === 0) return;
      await db
        .collection('homes')
        .doc(homeId)
        .collection('members')
        .doc(memberUid)
        .update({
          fcmTokens: FieldValue.arrayRemove(...invalidTokens),
        });
    },
    downloadAlertImage: async (homeId, alertId) => {
      const file = bucket.file(`homes/${homeId}/alerts/${alertId}.jpg`);
      const [exists] = await file.exists();
      if (!exists) return null;
      const [buffer] = await file.download();
      return buffer;
    },
    getAlertImageUrl: async (homeId, alertId) => {
      try {
        const file = bucket.file(`homes/${homeId}/alerts/${alertId}.jpg`);
        const [exists] = await file.exists();
        if (!exists) return null;
        const [url] = await file.getSignedUrl({
          version: 'v4',
          action: 'read',
          expires: Date.now() + 15 * 60 * 1000,
        });
        return url;
      } catch (err) {
        logger.warn('getAlertImageUrl failed; falling back to storage-only image', {
          homeId,
          alertId,
          error: err instanceof Error ? err.message : String(err),
        });
        return null;
      }
    },
    writeMailDoc: async (mail) => {
      if (process.env.ENABLE_EMAIL !== 'true') throw new Error('Email delivery is not configured.');
      await db.collection('mail').add({
        ...mail,
        createdAt: FieldValue.serverTimestamp(),
      });
    },
    fetchFn: fetch,
    claimDelivery: async (deliveryId, meta) => {
      const deliveries = db.collection(DELIVERIES_COLLECTION);
      const ref = deliveries.doc(deliveryId);
      const legacyRef = deliveries.doc(`${meta.alertId}_${meta.transitionKey}`);
      return db.runTransaction(async (tx) => {
        const [current, legacy] = await tx.getAll(ref, legacyRef);
        if (current.exists || legacy.data()?.homeId === meta.homeId) {
          return false;
        }
        tx.set(ref, {
          homeId: meta.homeId,
          alertId: meta.alertId,
          transitionKey: meta.transitionKey,
          startedAt: Timestamp.fromMillis(meta.nowMs),
          completedAt: null,
          channelsSent: [],
          errors: [],
        });
        return true;
      });
    },
    finishDelivery: async (deliveryId, result) => {
      await db
        .collection(DELIVERIES_COLLECTION)
        .doc(deliveryId)
        .set(
          {
            completedAt: Timestamp.fromMillis(result.nowMs),
            channelsSent: result.channelsSent,
            errors: result.errors,
          },
          { merge: true },
        );
    },
    telegramBotToken,
    portalBaseUrl: getPortalBaseUrl(),
    now: () => Date.now(),
  };
}

export async function loadHomeNotificationContext(
  db: Firestore,
  homeId: string,
): Promise<{
  home: HomeDoc;
  members: Array<{ uid: string; doc: MemberDoc }>;
  contacts: Array<{ id: string; doc: ContactDoc }>;
} | null> {
  const homeRef = db.collection('homes').doc(homeId);
  const [homeSnap, membersSnap, contactsSnap] = await Promise.all([
    homeRef.get(),
    homeRef.collection('members').get(),
    homeRef.collection('contacts').get(),
  ]);

  if (!homeSnap.exists) {
    return null;
  }

  return {
    home: homeSnap.data() as HomeDoc,
    members: membersSnap.docs.map((d) => ({ uid: d.id, doc: d.data() as MemberDoc })),
    contacts: contactsSnap.docs.map((d) => ({ id: d.id, doc: d.data() as ContactDoc })),
  };
}
