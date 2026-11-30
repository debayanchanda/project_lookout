import { createHash } from 'node:crypto';
import { formatHomeTime, formatOrdinal, timestampToMillis } from './time';
import type {
  AlertDoc,
  AlertStatus,
  ContactDoc,
  Decision,
  HomeDoc,
  MemberDoc,
  MailDoc,
  NotifyError,
  PushData,
} from './types';

export type NotifyTransition =
  | 'created'
  | 'escalate_repeat'
  | 'escalate_backup'
  | 'unanswered'
  | 'acknowledged'
  | 'resolved'
  | 'auto_resolved'
  | 'image_attached';

export interface FcmMulticastMessage {
  tokens: string[];
  notification?: {
    title: string;
    body: string;
    imageUrl?: string;
  };
  data: Record<string, string>;
  android?: {
    collapseKey?: string;
    priority?: 'high' | 'normal';
    notification?: {
      channelId?: string;
      tag?: string;
      sound?: string;
      imageUrl?: string;
      priority?: 'min' | 'low' | 'default' | 'high' | 'max';
    };
  };
  apns?: {
    headers?: Record<string, string>;
    payload?: {
      aps: {
        alert?: {
          title?: string;
          body?: string;
        };
        sound?: string;
        contentAvailable?: boolean;
        mutableContent?: boolean;
        threadId?: string;
        'interruption-level'?: 'passive' | 'active' | 'time-sensitive' | 'critical';
        [customData: string]: unknown;
      };
    };
    fcmOptions?: {
      imageUrl?: string;
    };
  };
  webpush?: {
    headers?: Record<string, string>;
    notification?: {
      title: string;
      body: string;
      image?: string;
      tag?: string;
      silent?: boolean;
    };
  };
}

export interface FcmBatchResponse {
  responses: Array<{
    success: boolean;
    messageId?: string;
    error?: { code?: string; message?: string };
  }>;
  successCount: number;
  failureCount: number;
}

export interface NotifyDeps {
  sendMulticast: (message: FcmMulticastMessage) => Promise<FcmBatchResponse>;
  removeMemberTokens: (homeId: string, memberUid: string, invalidTokens: string[]) => Promise<void>;
  downloadAlertImage: (homeId: string, alertId: string) => Promise<Buffer | null>;
  getAlertImageUrl?: (homeId: string, alertId: string) => Promise<string | null>;
  writeMailDoc: (mail: MailDoc) => Promise<void>;
  fetchFn: typeof fetch;
  claimDelivery: (
    deliveryId: string,
    meta: { homeId: string; alertId: string; transitionKey: string; nowMs: number },
  ) => Promise<boolean>;
  finishDelivery: (
    deliveryId: string,
    result: { channelsSent: string[]; errors: NotifyError[]; nowMs: number },
  ) => Promise<void>;
  telegramBotToken: string;
  portalBaseUrl: string;
  now: () => number;
}

export interface DispatchParams {
  homeId: string;
  alertId: string;
  home: Pick<HomeDoc, 'name' | 'timezone' | 'demo'>;
  alert: AlertDoc;
  members: Array<{ uid: string; doc: MemberDoc }>;
  contacts: Array<{ id: string; doc: ContactDoc }>;
  transition: NotifyTransition;
  transitionKey: string;
  noticeNumber?: number;
  escalationLevel?: 0 | 1 | 2;
  includeBackups?: boolean;
  fcmOnly?: boolean;
}

export interface DispatchResult {
  skippedDuplicate: boolean;
  notified: boolean;
  fcmSentCount: number;
  invalidTokensRemoved: number;
  telegramSentCount: number;
  emailSentCount: number;
  notifyErrors: NotifyError[];
}

export const DECISION_LABELS: Record<Decision, string> = {
  confirmed_on_device: 'Confirmed by on-device AI',
  confirmed_in_cloud: 'Confirmed by cloud AI (second opinion)',
  unconfirmed: 'AI was unsure. Alert based on movement',
  check_in: 'Possible fall. AI thinks she may be sitting. Please check.',
  backstop_2min: 'Still on the floor after 2 minutes',
  no_movement_60s: 'No movement on the floor for 60 seconds',
  lost_sight_after_drop: 'Lost sight after a sudden drop',
  pose_only: 'Detected by local movement tracking',
};

const INVALID_FCM_ERROR_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

const FCM_BATCH_SIZE = 500;

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeErrorMessage(err: unknown, secretToRedact: string): string {
  const raw = err instanceof Error ? err.message : String(err);
  const redacted = secretToRedact ? raw.split(secretToRedact).join('[REDACTED]') : raw;
  return redacted.slice(0, 280);
}

export function isSilentUpdateTransition(transition: NotifyTransition): boolean {
  return (
    transition === 'acknowledged' ||
    transition === 'resolved' ||
    transition === 'auto_resolved' ||
    transition === 'image_attached'
  );
}

export function resolvePushKind(
  alert: Pick<AlertDoc, 'type'>,
  transition: NotifyTransition,
): PushData['kind'] {
  if (isSilentUpdateTransition(transition)) {
    return 'alert_update';
  }
  if (alert.type === 'hub_offline') {
    return 'hub_status';
  }
  return 'alert';
}

export function resolveEffectiveStatus(
  alert: Pick<AlertDoc, 'status'>,
  transition: NotifyTransition,
): AlertStatus {
  if (transition === 'unanswered') return 'unanswered';
  if (transition === 'acknowledged') return 'acknowledged';
  if (transition === 'resolved') return 'resolved';
  if (transition === 'auto_resolved') return 'auto_resolved';
  return alert.status;
}

export interface FormattedAlertCopy {
  pushTitle: string;
  pushBody: string;
  subject: string;
  text: string;
  html: string;
}

function normalizeLocation(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function contextWithCamera(alert: AlertDoc): string {
  const cameraName = alert.cameraName?.trim();
  if (!cameraName) return alert.contextLine;

  const location = normalizeLocation(cameraName);
  const namesCamera = (text: string) => ` ${normalizeLocation(text)} `.includes(` ${location} `);
  if (location && (namesCamera(alert.title) || namesCamera(alert.contextLine))) {
    return alert.contextLine;
  }
  return `Camera: ${cameraName} · ${alert.contextLine}`;
}

export function formatAlertMessages(params: {
  homeId: string;
  alertId: string;
  home: Pick<HomeDoc, 'name' | 'timezone'>;
  alert: AlertDoc;
  transition: NotifyTransition;
  noticeNumber?: number;
  portalBaseUrl: string;
  nowMs: number;
}): FormattedAlertCopy {
  const { homeId, alertId, home, alert, transition, noticeNumber, portalBaseUrl, nowMs } = params;
  const homeTime = formatHomeTime(alert.detectedAt, home.timezone);
  const decisionLine = alert.decision ? DECISION_LABELS[alert.decision] : undefined;
  const alertUrl = `${portalBaseUrl.replace(/\/+$/, '')}/home/${encodeURIComponent(homeId)}/alerts/${encodeURIComponent(alertId)}`;
  const lateNote = alert.sentLate ? ' (sent late: Hub was offline)' : '';

  if (transition === 'acknowledged') {
    const ackMs = timestampToMillis(alert.ackAt) ?? nowMs;
    const ackTime = formatHomeTime(ackMs, home.timezone);
    const ackName = alert.ackByName?.trim() || 'a caregiver';
    const summary = `Handled by ${ackName} at ${ackTime}`;
    const subject = `[${home.name}] ${alert.title} — ${summary}`;
    const text = `${home.name}: ${alert.title}\n${summary}.\nView details: ${alertUrl}`;
    const html = [
      `<p><strong>${escapeHtml(home.name)}</strong>: ${escapeHtml(alert.title)}</p>`,
      `<p>${escapeHtml(summary)}.</p>`,
      `<p><a href="${escapeHtml(alertUrl)}">Open alert in Lookout</a></p>`,
    ].join('\n');
    return { pushTitle: alert.title, pushBody: summary, subject, text, html };
  }

  if (transition === 'resolved' || transition === 'auto_resolved') {
    const resolvedTime = formatHomeTime(alert.resolvedAt ?? nowMs, home.timezone);
    const reason = alert.resolvedReason?.trim();
    const summary = reason ? `Resolved: ${reason}` : `Resolved at ${resolvedTime}`;
    const subject = `[${home.name}] ${alert.title} — ${summary}`;
    const text = `${home.name}: ${alert.title}\n${summary}\nView details: ${alertUrl}`;
    const html = [
      `<p><strong>${escapeHtml(home.name)}</strong>: ${escapeHtml(alert.title)}</p>`,
      `<p>${escapeHtml(summary)}</p>`,
      `<p><a href="${escapeHtml(alertUrl)}">Open alert in Lookout</a></p>`,
    ].join('\n');
    return { pushTitle: alert.title, pushBody: summary, subject, text, html };
  }

  let prefix = '';
  if (transition === 'escalate_repeat' || transition === 'escalate_backup') {
    const ord = formatOrdinal(Math.max(2, noticeNumber ?? 2));
    prefix = `Still unacknowledged (${ord} notice)`;
  } else if (transition === 'unanswered') {
    prefix = 'No one has acknowledged after 60 minutes';
  }

  const contextLine = contextWithCamera(alert);
  const pushTitle = prefix ? `${prefix}: ${alert.title}` : alert.title;
  const pushBody = `${homeTime} · ${contextLine}${lateNote}`;
  const subject = prefix
    ? `[${home.name}] ${prefix} — ${alert.title}`
    : `[${home.name}] ${alert.title}`;

  const textLines = [
    `${home.name} · ${homeTime} home time${lateNote}`,
    prefix ? `${prefix}: ${alert.title}` : alert.title,
    contextLine,
  ];
  if (decisionLine) {
    textLines.push(`How it was decided: ${decisionLine}`);
  }
  textLines.push(`Acknowledge in Lookout: ${alertUrl}`);
  const text = textLines.join('\n');

  const htmlLines = [
    `<p style="color:#475569;font-size:14px;">${escapeHtml(home.name)} &middot; ${escapeHtml(homeTime)} home time${escapeHtml(lateNote)}</p>`,
    `<h2 style="margin:8px 0;font-size:18px;">${escapeHtml(prefix ? `${prefix}: ${alert.title}` : alert.title)}</h2>`,
    `<p style="font-size:15px;">${escapeHtml(contextLine)}</p>`,
  ];
  if (decisionLine) {
    htmlLines.push(
      `<p style="color:#475569;font-size:14px;">How it was decided: ${escapeHtml(decisionLine)}</p>`,
    );
  }
  htmlLines.push(
    `<p style="margin-top:16px;"><a href="${escapeHtml(alertUrl)}">Acknowledge in Lookout</a></p>`,
  );

  return {
    pushTitle,
    pushBody,
    subject,
    text,
    html: htmlLines.join('\n'),
  };
}

/**
 * Builds an FCM MulticastMessage strictly following CONTRACT §5 & §29.3:
 *  - Every `data` value is a string.
 *  - `alert_update` is a silent data-only message (NO top-level `notification`,
 *    NO `android.notification`, NO `apns.payload.aps.alert` / `sound`) so OS
 *    does not re-alert loudly when replacing notifications.
 *  - `alert` / `hub_status` map severity -> Android channel & iOS interruption-level.
 */
export function buildFcmMessage(params: {
  tokens: string[];
  homeId: string;
  alertId: string;
  alert: AlertDoc;
  transition: NotifyTransition;
  escalationLevel: 0 | 1 | 2;
  pushTitle: string;
  pushBody: string;
  imageUrl?: string | null;
}): FcmMulticastMessage {
  const {
    tokens,
    homeId,
    alertId,
    alert,
    transition,
    escalationLevel,
    pushTitle,
    pushBody,
    imageUrl,
  } = params;
  const kind = resolvePushKind(alert, transition);
  const effectiveStatus = resolveEffectiveStatus(alert, transition);
  const normalizedImageUrl = imageUrl?.trim() || undefined;

  const pushData: PushData = {
    kind,
    homeId,
    alertId,
    title: pushTitle,
    body: pushBody,
    cameraId: alert.cameraId,
    cameraName: alert.cameraName,
    type: alert.type,
    severity: alert.severity,
    status: effectiveStatus,
    escalationLevel: String(escalationLevel) as '0' | '1' | '2',
    hasImage: alert.hasImage ? 'true' : 'false',
    ...(normalizedImageUrl ? { imageUrl: normalizedImageUrl } : {}),
    transition,
  };

  // Enforce strict Record<string, string> for FCM data payload.
  const data: Record<string, string> = {};
  for (const [key, value] of Object.entries(pushData)) {
    if (value !== undefined) {
      data[key] = String(value);
    }
  }

  // Silent replacement for alert_update (§29.3 & CONTRACT §5).
  if (kind === 'alert_update') {
    const isRichImageAttachment = transition === 'image_attached' && Boolean(normalizedImageUrl);
    return {
      tokens,
      data,
      android: {
        priority: 'high',
        collapseKey: alertId,
      },
      apns: isRichImageAttachment
        ? {
            headers: {
              'apns-push-type': 'alert',
              'apns-priority': '5',
              'apns-collapse-id': alertId,
            },
            payload: {
              aps: {
                alert: {
                  title: pushTitle,
                  body: pushBody,
                },
                mutableContent: true,
                threadId: alertId,
                'interruption-level': 'passive',
              },
            },
            fcmOptions: {
              imageUrl: normalizedImageUrl,
            },
          }
        : {
            headers: {
              'apns-push-type': 'background',
              'apns-priority': '5',
              'apns-collapse-id': alertId,
            },
            payload: {
              aps: {
                contentAvailable: true,
                threadId: alertId,
              },
            },
          },
      webpush: {
        headers: {
          Urgency: 'normal',
        },
      },
    };
  }

  // Visible notification mapped by severity (CONTRACT §5).
  const isUrgent = alert.severity === 'urgent';
  const isCheckIn = alert.severity === 'check_in';
  const androidChannel = isUrgent ? 'urgent_alerts' : isCheckIn ? 'check_ins' : 'info';
  const androidPriority: 'high' | 'normal' = isUrgent || isCheckIn ? 'high' : 'normal';
  const androidNotifPriority: 'max' | 'default' | 'low' = isUrgent
    ? 'max'
    : isCheckIn
      ? 'default'
      : 'low';
  const iosInterruption: 'time-sensitive' | 'active' | 'passive' = isUrgent
    ? 'time-sensitive'
    : isCheckIn
      ? 'active'
      : 'passive';
  const withSound = isUrgent || isCheckIn;

  return {
    tokens,
    notification: {
      title: pushTitle,
      body: pushBody,
      ...(normalizedImageUrl ? { imageUrl: normalizedImageUrl } : {}),
    },
    data,
    android: {
      priority: androidPriority,
      collapseKey: alertId,
      notification: {
        channelId: androidChannel,
        tag: alertId,
        priority: androidNotifPriority,
        ...(withSound ? { sound: 'default' } : {}),
        ...(normalizedImageUrl ? { imageUrl: normalizedImageUrl } : {}),
      },
    },
    apns: {
      headers: {
        'apns-push-type': 'alert',
        'apns-priority': withSound ? '10' : '5',
        'apns-collapse-id': alertId,
      },
      payload: {
        aps: {
          threadId: alertId,
          'interruption-level': iosInterruption,
          ...(withSound ? { sound: 'default' } : {}),
          ...(normalizedImageUrl ? { mutableContent: true } : {}),
        },
      },
      ...(normalizedImageUrl ? { fcmOptions: { imageUrl: normalizedImageUrl } } : {}),
    },
    webpush: {
      headers: {
        Urgency: isUrgent ? 'high' : isCheckIn ? 'normal' : 'low',
      },
      notification: {
        title: pushTitle,
        body: pushBody,
        ...(normalizedImageUrl ? { image: normalizedImageUrl } : {}),
        tag: alertId,
        silent: !withSound,
      },
    },
  };
}

function collectEligibleContacts(
  contacts: Array<{ id: string; doc: ContactDoc }>,
  includeBackups: boolean,
): Array<{ id: string; doc: ContactDoc }> {
  return contacts.filter(({ doc }) => doc.role === 'main' || (includeBackups && doc.role === 'backup'));
}

async function sendTelegramText(
  fetchFn: typeof fetch,
  botToken: string,
  chatId: string,
  text: string,
): Promise<void> {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });
  if (!res.ok) {
    throw new Error(`Telegram sendMessage HTTP ${res.status}`);
  }
  const body = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
  if (body && body.ok === false) {
    throw new Error(`Telegram sendMessage error: ${body.description ?? 'unknown'}`);
  }
}

async function sendTelegramPhoto(
  fetchFn: typeof fetch,
  botToken: string,
  chatId: string,
  caption: string,
  jpegBuffer: Buffer,
): Promise<void> {
  const url = `https://api.telegram.org/bot${botToken}/sendPhoto`;
  const form = new FormData();
  form.append('chat_id', chatId);
  form.append('caption', caption.slice(0, 1024));
  form.append('photo', new Blob([new Uint8Array(jpegBuffer)], { type: 'image/jpeg' }), 'alert.jpg');

  const res = await fetchFn(url, {
    method: 'POST',
    body: form,
  });
  if (!res.ok) {
    throw new Error(`Telegram sendPhoto HTTP ${res.status}`);
  }
  const body = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
  if (body && body.ok === false) {
    throw new Error(`Telegram sendPhoto error: ${body.description ?? 'unknown'}`);
  }
}

/**
 * Pure, testable multi-channel notification dispatcher.
 *  - Deduplicates retries by home, alert and transition.
 *  - Sends FCM multicast to all member tokens and removes unregistered tokens.
 *  - Sends Telegram (`sendPhoto` when `hasImage && !demo`, else `sendMessage`) to verified contacts.
 *  - Enqueues email documents in the `mail` collection (Trigger Email extension) when `!demo`.
 *  - Skips Telegram & Email completely for `demo === true` homes (FCM still allowed).
 *  - Never throws on per-channel errors; records them into `notifyErrors`.
 */
export async function dispatchAlertNotification(
  deps: NotifyDeps,
  params: DispatchParams,
): Promise<DispatchResult> {
  const nowMs = deps.now();
  const { homeId, alertId, home, alert, members, contacts, transition, transitionKey } = params;
  const escalationLevel = params.escalationLevel ?? alert.escalationLevel ?? 0;
  const deliveryId = createHash('sha256')
    .update(JSON.stringify([homeId, alertId, transitionKey]))
    .digest('hex');

  // 1. Durable idempotency guard so Cloud Function retries never duplicate sends.
  let claimed = true;
  try {
    claimed = await deps.claimDelivery(deliveryId, {
      homeId,
      alertId,
      transitionKey,
      nowMs,
    });
  } catch {
    // Rule A: Never silently drop a safety alert if dedupe tracking has a transient error.
    claimed = true;
  }

  if (!claimed) {
    return {
      skippedDuplicate: true,
      notified: false,
      fcmSentCount: 0,
      invalidTokensRemoved: 0,
      telegramSentCount: 0,
      emailSentCount: 0,
      notifyErrors: [],
    };
  }

  const notifyErrors: NotifyError[] = [];
  const channelsSent: string[] = [];
  let fcmSentCount = 0;
  let invalidTokensRemoved = 0;
  let telegramSentCount = 0;
  let emailSentCount = 0;

  const formatted = formatAlertMessages({
    homeId,
    alertId,
    home,
    alert,
    transition,
    noticeNumber: params.noticeNumber,
    portalBaseUrl: deps.portalBaseUrl,
    nowMs,
  });

  // 2. FCM multicast to all unique member tokens (allowed for both real and demo homes).
  const tokenOwners = new Map<string, Set<string>>();
  const mainPushUids = new Set(contacts.filter((c) => c.doc.role === 'main').map((c) => c.doc.channels?.pushUid));
  const backupPushUids = new Set(contacts.filter((c) => c.doc.role === 'backup').map((c) => c.doc.channels?.pushUid));
  for (const { uid, doc } of members) {
    if (doc.role === 'hub') continue;
    if (!params.includeBackups && backupPushUids.has(uid) && !mainPushUids.has(uid)
      && (transition === 'created' || transition === 'escalate_repeat')) continue;
    if (!Array.isArray(doc.fcmTokens)) continue;
    for (const rawToken of doc.fcmTokens) {
      const token = typeof rawToken === 'string' ? rawToken.trim() : '';
      if (!token) continue;
      let owners = tokenOwners.get(token);
      if (!owners) {
        owners = new Set<string>();
        tokenOwners.set(token, owners);
      }
      owners.add(uid);
    }
  }

  const allTokens = Array.from(tokenOwners.keys());
  if (allTokens.length > 0) {
    const invalidByMember = new Map<string, Set<string>>();
    const shouldIncludePushImage =
      alert.hasImage &&
      (transition === 'image_attached' || !isSilentUpdateTransition(transition));
    let pushImageUrl: string | null = null;
    if (shouldIncludePushImage && deps.getAlertImageUrl) {
      try {
        pushImageUrl = await deps.getAlertImageUrl(homeId, alertId);
      } catch {
        pushImageUrl = null;
      }
    }

    for (let i = 0; i < allTokens.length; i += FCM_BATCH_SIZE) {
      const batchTokens = allTokens.slice(i, i + FCM_BATCH_SIZE);
      const message = buildFcmMessage({
        tokens: batchTokens,
        homeId,
        alertId,
        alert,
        transition,
        escalationLevel,
        pushTitle: formatted.pushTitle,
        pushBody: formatted.pushBody,
        imageUrl: pushImageUrl,
      });

      try {
        const response = await deps.sendMulticast(message);
        fcmSentCount += response.successCount;
        if (response.successCount > 0 && !channelsSent.includes('fcm')) {
          channelsSent.push('fcm');
        }

        response.responses.forEach((item, idx) => {
          if (item.success) return;
          const errCode = item.error?.code ?? '';
          const badToken = batchTokens[idx];
          if (badToken && INVALID_FCM_ERROR_CODES.has(errCode)) {
            const owners = tokenOwners.get(badToken);
            if (owners) {
              for (const ownerUid of owners) {
                let set = invalidByMember.get(ownerUid);
                if (!set) {
                  set = new Set<string>();
                  invalidByMember.set(ownerUid, set);
                }
                set.add(badToken);
              }
            }
          } else {
            notifyErrors.push({
              channel: 'fcm',
              error: sanitizeErrorMessage(item.error?.message || errCode || 'FCM send failed', ''),
              at: deps.now(),
            });
          }
        });
      } catch (err) {
        notifyErrors.push({
          channel: 'fcm',
          error: sanitizeErrorMessage(err, ''),
          at: deps.now(),
        });
      }
    }

    for (const [memberUid, tokenSet] of invalidByMember.entries()) {
      const tokensToRemove = Array.from(tokenSet);
      try {
        await deps.removeMemberTokens(homeId, memberUid, tokensToRemove);
        invalidTokensRemoved += tokensToRemove.length;
      } catch (err) {
        notifyErrors.push({
          channel: 'fcm_cleanup',
          error: sanitizeErrorMessage(err, ''),
          at: deps.now(),
        });
      }
    }
  }

  // 3. External channels (Telegram & Email): skipped completely for demo homes or FCM-only updates.
  if (!home.demo && !params.fcmOnly) {
    const includeBackups =
      Boolean(params.includeBackups) ||
      (isSilentUpdateTransition(transition) && escalationLevel >= 2);
    const eligibleContacts = collectEligibleContacts(contacts, includeBackups);

    // 3a. Telegram
    const shouldAttachPhoto =
      alert.hasImage &&
      !isSilentUpdateTransition(transition) &&
      deps.telegramBotToken.length > 0;
    let cachedPhoto: Buffer | null | undefined = undefined;

    for (const { doc: contact } of eligibleContacts) {
      const chatId = contact.channels?.telegramChatId?.trim();
      if (!contact.verified?.telegram || !chatId || deps.telegramBotToken.length === 0) {
        continue;
      }

      try {
        if (shouldAttachPhoto) {
          if (cachedPhoto === undefined) {
            try {
              cachedPhoto = await deps.downloadAlertImage(homeId, alertId);
            } catch {
              cachedPhoto = null;
            }
          }
          if (cachedPhoto && cachedPhoto.length > 0) {
            await sendTelegramPhoto(
              deps.fetchFn,
              deps.telegramBotToken,
              chatId,
              formatted.text,
              cachedPhoto,
            );
          } else {
            await sendTelegramText(deps.fetchFn, deps.telegramBotToken, chatId, formatted.text);
          }
        } else {
          await sendTelegramText(deps.fetchFn, deps.telegramBotToken, chatId, formatted.text);
        }

        telegramSentCount++;
        if (!channelsSent.includes('telegram')) {
          channelsSent.push('telegram');
        }
      } catch (err) {
        notifyErrors.push({
          channel: 'telegram',
          error: sanitizeErrorMessage(err, deps.telegramBotToken),
          at: deps.now(),
        });
      }
    }

    // 3b. Email (Trigger Email extension `mail` collection)
    for (const { doc: contact } of eligibleContacts) {
      const email = contact.channels?.email?.trim();
      if (!email) continue;

      try {
        await deps.writeMailDoc({
          to: email,
          message: {
            subject: formatted.subject,
            text: formatted.text,
            html: formatted.html,
          },
        });
        emailSentCount++;
        if (!channelsSent.includes('email')) {
          channelsSent.push('email');
        }
      } catch (err) {
        notifyErrors.push({
          channel: 'email',
          error: sanitizeErrorMessage(err, ''),
          at: deps.now(),
        });
      }
    }
  }

  // 4. Finalize durable delivery record (best-effort, never throw).
  try {
    await deps.finishDelivery(deliveryId, {
      channelsSent,
      errors: notifyErrors,
      nowMs: deps.now(),
    });
  } catch {
    // Non-fatal: notifications already dispatched.
  }

  return {
    skippedDuplicate: false,
    notified: fcmSentCount > 0 || telegramSentCount > 0 || emailSentCount > 0,
    fcmSentCount,
    invalidTokensRemoved,
    telegramSentCount,
    emailSentCount,
    notifyErrors,
  };
}
