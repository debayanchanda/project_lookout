import { Timestamp, getFirestore } from 'firebase-admin/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as logger from 'firebase-functions/logger';
import { DEMO_HOME_TTL_MS, REGION } from './config';
import { deleteHomeCompletely } from './homes';

export const cleanupDemoHomes = onSchedule(
  {
    schedule: 'every 6 hours',
    region: REGION,
  },
  async () => {
    const db = getFirestore();
    const cutoffTs = Timestamp.fromMillis(Date.now() - DEMO_HOME_TTL_MS);

    const expiredSnap = await db
      .collection('homes')
      .where('demo', '==', true)
      .where('createdAt', '<', cutoffTs)
      .limit(100)
      .get();

    if (expiredSnap.empty) {
      return;
    }

    let deletedCount = 0;
    for (const doc of expiredSnap.docs) {
      try {
        await deleteHomeCompletely(db, doc.id);
        deletedCount++;
      } catch (err) {
        logger.error('cleanupDemoHomes failed for home', {
          homeId: doc.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    logger.info('cleanupDemoHomes completed', { deletedCount, scanned: expiredSnap.size });
  },
);
