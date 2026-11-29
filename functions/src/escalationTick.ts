import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import * as logger from 'firebase-functions/logger';
import { HUB_OFFLINE_THRESHOLD_MS, REGION, TELEGRAM_BOT_TOKEN } from './config';
import { computeEscalationPlan } from './escalationLogic';
import { dispatchAlertNotification } from './notify';
import { createAdminNotifyDeps, loadHomeNotificationContext } from './notifyAdmin';
import { formatHomeTime, timestampToMillis } from './time';
import type { AlertDoc, HomeDoc, HubStatusDoc } from './types';

export const escalationTick = onSchedule(
  {
    schedule: 'every 1 minutes',
    region: REGION,
    secrets: [TELEGRAM_BOT_TOKEN],
  },
  async () => {
    const db = getFirestore();
    const nowMs = Date.now();
    const nowTs = Timestamp.fromMillis(nowMs);

    const dueSnap = await db
      .collectionGroup('alerts')
      .where('status', '==', 'open')
      .where('nextEscalationAt', '<=', nowTs)
      .limit(100)
      .get();

    if (dueSnap.empty) {
      return;
    }

    const notifyDeps = createAdminNotifyDeps(db);

    for (const alertDocSnap of dueSnap.docs) {
      const alertRef = alertDocSnap.ref;
      const homeId = alertRef.parent.parent?.id;
      if (!homeId) continue;

      try {
        const claimed = await db.runTransaction(async (tx) => {
          const freshSnap = await tx.get(alertRef);
          if (!freshSnap.exists) return null;

          const current = freshSnap.data() as AlertDoc;
          if (current.status !== 'open') return null;

          const nextEscMs = timestampToMillis(current.nextEscalationAt);
          if (nextEscMs === null || nextEscMs > nowMs) return null;

          const plan = computeEscalationPlan(current.detectedAt, nowMs);
          const noticeNumber = (current.notifiedAt?.length ?? 0) + 1;
          const transitionKey =
            plan.transition === 'unanswered'
              ? 'unanswered'
              : `esc_${noticeNumber}_lvl${plan.escalationLevel}`;

          const updateFields: Record<string, unknown> = {
            escalationLevel: plan.escalationLevel,
            nextEscalationAt:
              plan.nextEscalationAtMs === null
                ? null
                : Timestamp.fromMillis(plan.nextEscalationAtMs),
            notifiedAt: FieldValue.arrayUnion(nowMs),
          };
          if (plan.newStatus === 'unanswered') {
            updateFields.status = 'unanswered';
          }

          tx.update(alertRef, updateFields);

          return {
            alert: {
              ...current,
              status: plan.newStatus,
              escalationLevel: plan.escalationLevel,
            },
            plan,
            noticeNumber,
            transitionKey,
          };
        });

        if (!claimed) continue;

        const ctx = await loadHomeNotificationContext(db, homeId);
        if (!ctx) continue;

        const result = await dispatchAlertNotification(notifyDeps, {
          homeId,
          alertId: alertRef.id,
          home: ctx.home,
          alert: claimed.alert,
          members: ctx.members,
          contacts: ctx.contacts,
          transition: claimed.plan.transition,
          transitionKey: claimed.transitionKey,
          noticeNumber: claimed.noticeNumber,
          escalationLevel: claimed.plan.escalationLevel,
          includeBackups: claimed.plan.includeBackups,
        });

        if (result.notifyErrors.length > 0) {
          await alertRef.update({
            notifyErrors: FieldValue.arrayUnion(...result.notifyErrors),
          });
        }
      } catch (err) {
        logger.error('escalationTick item failed', {
          homeId,
          alertId: alertRef.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  },
);

export const hubWatchdog = onSchedule(
  {
    schedule: 'every 1 minutes',
    region: REGION,
  },
  async () => {
    const db = getFirestore();
    const nowMs = Date.now();
    const offlineCutoffMs = nowMs - HUB_OFFLINE_THRESHOLD_MS;

    const homesSnap = await db.collection('homes').where('demo', '==', false).get();
    if (homesSnap.empty) return;

    for (const homeSnap of homesSnap.docs) {
      const homeId = homeSnap.id;
      const home = homeSnap.data() as HomeDoc;

      try {
        const statusSnap = await homeSnap.ref.collection('hubStatus').doc('current').get();
        if (!statusSnap.exists) {
          // Home has never connected a Hub yet.
          continue;
        }

        const hubStatus = statusSnap.data() as HubStatusDoc;
        const lastBeatMs = timestampToMillis(hubStatus.lastBeatAt);
        if (lastBeatMs === null) continue;

        const openAlertsSnap = await homeSnap.ref
          .collection('alerts')
          .where('status', '==', 'open')
          .get();
        const openHubOfflineAlerts = openAlertsSnap.docs.filter(
          (d) => (d.data() as AlertDoc).type === 'hub_offline',
        );

        if (lastBeatMs < offlineCutoffMs) {
          if (openHubOfflineAlerts.length === 0) {
            const offlineSince = formatHomeTime(lastBeatMs, home.timezone);
            await homeSnap.ref.collection('alerts').add({
              type: 'hub_offline',
              severity: 'check_in',
              status: 'open',
              title: 'Home computer offline',
              contextLine: `Home computer offline since ${offlineSince}. Monitoring is paused.`,
              detectedAt: lastBeatMs,
              serverAt: FieldValue.serverTimestamp(),
              decision: 'pose_only',
              route: {
                steps: [
                  {
                    task: 'note',
                    route: 'pose_only',
                    result: 'hub_offline',
                    at: nowMs,
                  },
                ],
              },
              hasImage: false,
              escalationLevel: 0,
            });
          }
        } else if (openHubOfflineAlerts.length > 0) {
          // Hub heartbeats resumed: auto-resolve open hub_offline alert(s) (§10.6 & §11.5).
          const resumedTime = formatHomeTime(nowMs, home.timezone);
          for (const alertDoc of openHubOfflineAlerts) {
            const data = alertDoc.data() as AlertDoc;
            const fromTime = formatHomeTime(data.detectedAt, home.timezone);
            await alertDoc.ref.update({
              status: 'auto_resolved',
              resolvedAt: nowMs,
              resolvedReason: `Monitoring resumed (offline ${fromTime}–${resumedTime})`,
              nextEscalationAt: null,
            });
          }
        }
      } catch (err) {
        logger.error('hubWatchdog home check failed', {
          homeId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  },
);
