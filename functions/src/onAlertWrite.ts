import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import * as logger from 'firebase-functions/logger';
import { ESCALATION_REPEAT_MIN, REGION, TELEGRAM_SECRETS } from './config';
import { dispatchAlertNotification } from './notify';
import { createAdminNotifyDeps, loadHomeNotificationContext } from './notifyAdmin';
import type { AlertDoc } from './types';

export const onAlertWrite = onDocumentWritten(
  {
    document: 'homes/{homeId}/alerts/{alertId}',
    region: REGION,
    secrets: TELEGRAM_SECRETS,
  },
  async (event) => {
    const { homeId, alertId } = event.params;
    const beforeSnap = event.data?.before;
    const afterSnap = event.data?.after;

    const before = beforeSnap?.exists ? (beforeSnap.data() as AlertDoc) : null;
    const after = afterSnap?.exists ? (afterSnap.data() as AlertDoc) : null;

    if (!after) {
      // Document deleted; no notification needed.
      return;
    }

    const db = getFirestore();
    const alertRef = db.collection('homes').doc(homeId).collection('alerts').doc(alertId);

    try {
      // Case 1: New alert created in 'open' status.
      if (!before && after.status === 'open') {
        const ctx = await loadHomeNotificationContext(db, homeId);
        if (!ctx) return;

        const nowMs = Date.now();
        const deps = createAdminNotifyDeps(db);
        const result = await dispatchAlertNotification(deps, {
          homeId,
          alertId,
          home: ctx.home,
          alert: after,
          members: ctx.members,
          contacts: ctx.contacts,
          transition: 'created',
          transitionKey: 'created',
          escalationLevel: 0,
          includeBackups: false,
        });

        logger.info('onAlertWrite created dispatch', {
          homeId,
          alertId,
          hasImage: after.hasImage,
          memberCount: ctx.members.length,
          members: ctx.members.map((m) => ({
            uid: m.uid.slice(0, 6),
            role: m.doc.role,
            tokens: Array.isArray(m.doc.fcmTokens) ? m.doc.fcmTokens.length : 0,
          })),
          fcmSentCount: result.fcmSentCount,
          invalidTokensRemoved: result.invalidTokensRemoved,
          skippedDuplicate: result.skippedDuplicate,
          notifyErrors: result.notifyErrors,
        });

        if (result.skippedDuplicate) {
          return;
        }

        const needsEscalation = after.severity === 'urgent' || after.severity === 'check_in';
        const nextEscalationAt = needsEscalation
          ? Timestamp.fromMillis(nowMs + ESCALATION_REPEAT_MIN * 60_000)
          : null;

        const updatePayload: Record<string, unknown> = {
          escalationLevel: 0,
          nextEscalationAt,
          notifiedAt: FieldValue.arrayUnion(nowMs),
        };
        if (result.notifyErrors.length > 0) {
          updatePayload.notifyErrors = FieldValue.arrayUnion(...result.notifyErrors);
        }

        await alertRef.update(updatePayload);
        return;
      }

      // Case 2: Status transition open -> acknowledged | resolved | auto_resolved.
      if (
        before &&
        before.status === 'open' &&
        (after.status === 'acknowledged' ||
          after.status === 'resolved' ||
          after.status === 'auto_resolved')
      ) {
        const ctx = await loadHomeNotificationContext(db, homeId);
        if (!ctx) return;

        const deps = createAdminNotifyDeps(db);
        const result = await dispatchAlertNotification(deps, {
          homeId,
          alertId,
          home: ctx.home,
          alert: after,
          members: ctx.members,
          contacts: ctx.contacts,
          transition: after.status,
          transitionKey: `status_${after.status}`,
          escalationLevel: after.escalationLevel ?? 0,
          includeBackups: (after.escalationLevel ?? 0) >= 2,
        });

        const updatePayload: Record<string, unknown> = {
          nextEscalationAt: null,
        };
        if (result.notifyErrors.length > 0) {
          updatePayload.notifyErrors = FieldValue.arrayUnion(...result.notifyErrors);
        }

        await alertRef.update(updatePayload);
        return;
      }

      // Case 3: Alert image attached asynchronously after initial open alert (§29.3).
      if (
        before &&
        before.status === 'open' &&
        after.status === 'open' &&
        !before.hasImage &&
        after.hasImage
      ) {
        const ctx = await loadHomeNotificationContext(db, homeId);
        if (!ctx) return;

        const deps = createAdminNotifyDeps(db);
        const result = await dispatchAlertNotification(deps, {
          homeId,
          alertId,
          home: ctx.home,
          alert: after,
          members: ctx.members,
          contacts: [],
          transition: 'image_attached',
          transitionKey: 'image_attached',
          escalationLevel: after.escalationLevel ?? 0,
          fcmOnly: true,
        });
        logger.info('onAlertWrite image_attached dispatch', {
          homeId,
          alertId,
          fcmSentCount: result.fcmSentCount,
          invalidTokensRemoved: result.invalidTokensRemoved,
          skippedDuplicate: result.skippedDuplicate,
          notifyErrors: result.notifyErrors,
        });
        return;
      }

      // All other updates (e.g., ackOutcome, alsoSeenBy, trace updates, notifiedAt): no-op.
    } catch (err) {
      // Never throw unhandled errors that would cause Eventarc to retry and risk duplicate alerts.
      logger.error('onAlertWrite error', {
        homeId,
        alertId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },
);
