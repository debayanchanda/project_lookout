import crypto from 'node:crypto';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { onCall, onRequest } from 'firebase-functions/v2/https';
import * as logger from 'firebase-functions/logger';
import {
  CALLABLE_OPTS,
  REGION,
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_SECRETS,
  TELEGRAM_WEBHOOK_SECRET,
  extractAuthContext,
  getTelegramBotUsername,
  mapToHttpsError,
  readSecretSafely,
} from './config';
import { checkAndConsumeRateLimit } from './rateLimit';
import {
  TEST_ALERT_MAX_PER_HOUR,
  TEST_ALERT_WINDOW_MS,
  createTelegramLinkCore,
  handleTelegramWebhookCore,
  sendTestAlertCore,
  type CreateTelegramLinkInput,
  type SendTestAlertInput,
} from './telegramLogic';
import { timestampToMillis } from './time';
import type { ContactDoc, HomeDoc, MemberDoc, TelegramLinkDoc } from './types';

async function sendTelegramBotMessage(botToken: string, chatId: string, text: string): Promise<void> {
  if (!botToken) {
    throw new Error('Telegram bot token is not configured.');
  }
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });
  if (!res.ok) {
    throw new Error(`Telegram API HTTP ${res.status}`);
  }
}

export const createTelegramLink = onCall<CreateTelegramLinkInput>(
  CALLABLE_OPTS,
  async (request) => {
    try {
      const auth = extractAuthContext(request);
      const db = getFirestore();

      return await createTelegramLinkCore(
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
          contactExists: async (homeId, contactId) => {
            const snap = await db
              .collection('homes')
              .doc(homeId)
              .collection('contacts')
              .doc(contactId)
              .get();
            return snap.exists;
          },
          generateToken: () => crypto.randomBytes(18).toString('base64url'),
          saveTelegramLink: async (token, payload) => {
            await db.collection('telegramLinks').doc(token).set({
              homeId: payload.homeId,
              contactId: payload.contactId,
              createdBy: payload.createdBy,
              expiresAt: Timestamp.fromMillis(payload.expiresAtMs),
            });
          },
          botUsername: getTelegramBotUsername(),
          now: () => Date.now(),
        },
        auth,
        request.data,
      );
    } catch (err) {
      throw mapToHttpsError(err);
    }
  },
);

export const telegramWebhook = onRequest(
  {
    region: REGION,
    secrets: TELEGRAM_WEBHOOK_SECRET ? [...TELEGRAM_SECRETS, TELEGRAM_WEBHOOK_SECRET] : [],
  },
  async (req, res) => {
    const db = getFirestore();
    const botToken = readSecretSafely(TELEGRAM_BOT_TOKEN, 'TELEGRAM_BOT_TOKEN');
    const webhookSecret = readSecretSafely(TELEGRAM_WEBHOOK_SECRET, 'TELEGRAM_WEBHOOK_SECRET');

    try {
      const result = await handleTelegramWebhookCore(
        {
          webhookSecret,
          claimTelegramLink: async (token, chatId, nowMs) => {
            const linkRef = db.collection('telegramLinks').doc(token);
            return db.runTransaction(async (tx) => {
              const linkSnap = await tx.get(linkRef);
              if (!linkSnap.exists) {
                return { status: 'invalid' };
              }
              const linkData = linkSnap.data() as TelegramLinkDoc;
              if (linkData.usedAt) {
                return { status: 'used' };
              }
              const expiresMs = timestampToMillis(linkData.expiresAt);
              if (expiresMs === null || expiresMs <= nowMs) {
                return { status: 'expired' };
              }

              const homeRef = db.collection('homes').doc(linkData.homeId);
              const contactRef = homeRef.collection('contacts').doc(linkData.contactId);
              const [homeSnap, contactSnap] = await Promise.all([
                tx.get(homeRef),
                tx.get(contactRef),
              ]);
              if (!homeSnap.exists || !contactSnap.exists) {
                return { status: 'not_found' };
              }

              const home = homeSnap.data() as HomeDoc;
              tx.update(contactRef, {
                'channels.telegramChatId': chatId,
                'verified.telegram': true,
              });
              tx.update(linkRef, {
                usedAt: Timestamp.fromMillis(nowMs),
                usedByChatId: chatId,
              });
              return { status: 'linked', homeName: home.name };
            });
          },
          sendTelegramMessage: (chatId, text) => sendTelegramBotMessage(botToken, chatId, text),
          now: () => Date.now(),
        },
        {
          method: req.method,
          secretHeader: req.get('X-Telegram-Bot-Api-Secret-Token') ?? undefined,
          body: req.body,
        },
      );

      res.status(result.status).json(result.body);
    } catch (err) {
      logger.error('telegramWebhook error', {
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(200).json({ ok: true });
    }
  },
);

export const sendTestAlert = onCall<SendTestAlertInput>(
  {
    ...CALLABLE_OPTS,
    secrets: TELEGRAM_SECRETS,
  },
  async (request) => {
    try {
      const auth = extractAuthContext(request);
      const db = getFirestore();
      const messaging = getMessaging();
      const botToken = process.env.ENABLE_TELEGRAM === 'true'
        ? readSecretSafely(TELEGRAM_BOT_TOKEN, 'TELEGRAM_BOT_TOKEN') : '';

      return await sendTestAlertCore(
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
          consumeRateLimit: async (homeId, nowMs) => {
            const res = await checkAndConsumeRateLimit(db, `test_alert_${homeId}`, {
              maxAttempts: TEST_ALERT_MAX_PER_HOUR,
              windowMs: TEST_ALERT_WINDOW_MS,
              nowMs,
            });
            return res.allowed;
          },
          getHome: async (homeId) => {
            const snap = await db.collection('homes').doc(homeId).get();
            if (!snap.exists) return null;
            const doc = snap.data() as HomeDoc;
            return { name: doc.name, demo: Boolean(doc.demo) };
          },
          getContact: async (homeId, contactId) => {
            const snap = await db
              .collection('homes')
              .doc(homeId)
              .collection('contacts')
              .doc(contactId)
              .get();
            return snap.exists ? (snap.data() as ContactDoc) : null;
          },
          getMemberTokens: async (homeId, uid) => {
            const snap = await db
              .collection('homes')
              .doc(homeId)
              .collection('members')
              .doc(uid)
              .get();
            if (!snap.exists) return [];
            const data = snap.data() as MemberDoc;
            return Array.isArray(data.fcmTokens) ? data.fcmTokens : [];
          },
          sendTelegramMessage: (chatId, text) => sendTelegramBotMessage(botToken, chatId, text),
          writeMailDoc: async (mail) => {
            if (process.env.ENABLE_EMAIL !== 'true') throw new Error('Email delivery is not configured.');
            await db.collection('mail').add({
              ...mail,
              createdAt: FieldValue.serverTimestamp(),
            });
          },
          sendPushToTokens: async (tokens, title, body, homeId) => {
            const res = await messaging.sendEachForMulticast({
              tokens,
              notification: { title, body },
              data: {
                kind: 'alert',
                homeId,
                severity: 'info',
              },
              android: {
                priority: 'high',
                notification: {
                  channelId: 'urgent_alerts',
                  sound: 'default',
                },
              },
              apns: {
                headers: { 'apns-push-type': 'alert', 'apns-priority': '10' },
                payload: {
                  aps: {
                    'interruption-level': 'active',
                    sound: 'default',
                  },
                },
              },
            });
            return res.successCount;
          },
          hasTelegramToken: botToken.length > 0,
          now: () => Date.now(),
        },
        auth,
        request.data,
      );
    } catch (err) {
      throw mapToHttpsError(err);
    }
  },
);
