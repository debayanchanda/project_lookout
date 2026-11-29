import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { onCall } from 'firebase-functions/v2/https';
import { CALLABLE_OPTS, extractAuthContext, mapToHttpsError } from './config';
import {
  uploadAlertImageCore,
  type UploadAlertImageInput,
} from './uploadAlertImageLogic';
import type { HomeDoc, MemberDoc } from './types';

export const uploadAlertImage = onCall<UploadAlertImageInput>(CALLABLE_OPTS, async (request) => {
  try {
    const auth = extractAuthContext(request);
    const db = getFirestore();
    const bucket = getStorage().bucket();

    return await uploadAlertImageCore(
      {
        getHome: async (homeId) => {
          const snap = await db.collection('homes').doc(homeId).get();
          if (!snap.exists) return null;
          const doc = snap.data() as HomeDoc;
          return {
            timezone: doc.timezone,
            settings: doc.settings,
            privacyUntil: doc.privacyUntil ?? null,
          };
        },
        getMemberRole: async (homeId, uid) => {
          const snap = await db
            .collection('homes')
            .doc(homeId)
            .collection('members')
            .doc(uid)
            .get();
          return snap.exists ? (snap.data() as MemberDoc).role : null;
        },
        alertExists: async (homeId, alertId) => {
          const snap = await db
            .collection('homes')
            .doc(homeId)
            .collection('alerts')
            .doc(alertId)
            .get();
          return snap.exists;
        },
        savePrivateJpeg: async (storagePath, buffer) => {
          // Admin SDK GCS upload with NO firebaseStorageDownloadTokens metadata (§29.3).
          const file = bucket.file(storagePath);
          await file.save(buffer, {
            contentType: 'image/jpeg',
            resumable: false,
            metadata: {
              contentType: 'image/jpeg',
              cacheControl: 'private, max-age=3600',
            },
          });
        },
        markAlertHasImageAndRecordUsage: async ({ homeId, alertId, dateKey, bytes }) => {
          const homeRef = db.collection('homes').doc(homeId);
          const batch = db.batch();
          batch.update(homeRef.collection('alerts').doc(alertId), { hasImage: true });
          batch.set(
            homeRef.collection('usage').doc(dateKey),
            {
              date: dateKey,
              cloudImageBytes: FieldValue.increment(bytes),
            },
            { merge: true },
          );
          await batch.commit();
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
