import crypto from 'node:crypto';
import { AppError, assertSafeId } from './errors';
import { escapeHtml } from './notify';
import type { ContactDoc, HomeDoc, MailDoc, MemberDoc, NotifyError } from './types';

export const TELEGRAM_LINK_TTL_MS = 15 * 60 * 1000;
export const TEST_ALERT_MAX_PER_HOUR = 5;
export const TEST_ALERT_WINDOW_MS = 60 * 60 * 1000;

const START_COMMAND_RE = /^\/start(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9_-]{8,64})$/;

export function verifyTelegramWebhookSecret(
  receivedHeader: string | undefined,
  expectedSecret: string,
): boolean {
  if (!receivedHeader || !expectedSecret) {
    return false;
  }
  const a = Buffer.from(receivedHeader, 'utf8');
  const b = Buffer.from(expectedSecret, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

export function parseStartToken(text: string): string | null {
  const match = START_COMMAND_RE.exec(text.trim());
  return match ? match[1] : null;
}

// ---------- createTelegramLink ----------

export interface CreateTelegramLinkInput {
  homeId?: unknown;
  contactId?: unknown;
}

export interface CreateTelegramLinkResult {
  url: string;
  expiresAt: number;
}

export interface CreateTelegramLinkDeps {
  getMemberRole: (homeId: string, uid: string) => Promise<MemberDoc['role'] | null>;
  contactExists: (homeId: string, contactId: string) => Promise<boolean>;
  generateToken: () => string;
  saveTelegramLink: (
    token: string,
    payload: { homeId: string; contactId: string; createdBy: string; expiresAtMs: number },
  ) => Promise<void>;
  botUsername: string;
  now: () => number;
}

export async function createTelegramLinkCore(
  deps: CreateTelegramLinkDeps,
  auth: { uid: string } | null,
  raw: CreateTelegramLinkInput | undefined,
): Promise<CreateTelegramLinkResult> {
  if (!auth) {
    throw new AppError('unauthenticated', 'Authentication required.');
  }

  const data = raw ?? {};
  const homeId = assertSafeId(data.homeId, 'homeId');
  const contactId = assertSafeId(data.contactId, 'contactId');

  const [role, hasContact] = await Promise.all([
    deps.getMemberRole(homeId, auth.uid),
    deps.contactExists(homeId, contactId),
  ]);

  if (role !== 'owner') {
    throw new AppError('permission-denied', 'Only the home owner can link Telegram contacts.');
  }
  if (!hasContact) {
    throw new AppError('not-found', 'Contact not found.');
  }

  const nowMs = deps.now();
  const expiresAt = nowMs + TELEGRAM_LINK_TTL_MS;
  const token = deps.generateToken();

  await deps.saveTelegramLink(token, {
    homeId,
    contactId,
    createdBy: auth.uid,
    expiresAtMs: expiresAt,
  });

  const cleanBot = deps.botUsername.replace(/^@/, '');
  return {
    url: `https://t.me/${cleanBot}?start=${token}`,
    expiresAt,
  };
}

// ---------- telegramWebhook ----------

export interface TelegramUpdate {
  message?: {
    chat?: { id?: number | string };
    text?: string;
  };
}

export type ClaimTelegramLinkOutcome =
  | { status: 'linked'; homeName: string }
  | { status: 'invalid' | 'used' | 'expired' | 'not_found' };

export interface TelegramWebhookDeps {
  webhookSecret: string;
  claimTelegramLink: (
    token: string,
    chatId: string,
    nowMs: number,
  ) => Promise<ClaimTelegramLinkOutcome>;
  sendTelegramMessage: (chatId: string, text: string) => Promise<void>;
  now: () => number;
}

export interface WebhookRequestLike {
  method: string;
  secretHeader: string | undefined;
  body: unknown;
}

export interface WebhookResponseResult {
  status: number;
  body: { ok: boolean; error?: string };
}

export async function handleTelegramWebhookCore(
  deps: TelegramWebhookDeps,
  req: WebhookRequestLike,
): Promise<WebhookResponseResult> {
  if (req.method !== 'POST') {
    return { status: 405, body: { ok: false, error: 'Method not allowed' } };
  }

  if (!verifyTelegramWebhookSecret(req.secretHeader, deps.webhookSecret)) {
    return { status: 401, body: { ok: false, error: 'Unauthorized' } };
  }

  const update = (req.body ?? {}) as TelegramUpdate;
  const rawChatId = update.message?.chat?.id;
  if (rawChatId === undefined || rawChatId === null || String(rawChatId).trim() === '') {
    return { status: 200, body: { ok: true } };
  }

  const chatId = String(rawChatId);
  const text = typeof update.message?.text === 'string' ? update.message.text.trim() : '';
  const token = parseStartToken(text);

  let replyText: string;
  if (token) {
    const outcome = await deps.claimTelegramLink(token, chatId, deps.now());
    switch (outcome.status) {
      case 'linked':
        replyText = `Connected to ${outcome.homeName}. You'll receive safety alerts here.`;
        break;
      case 'expired':
        replyText = 'This link code has expired. Please create a new link in Lookout Contacts.';
        break;
      case 'used':
        replyText = 'This link code has already been used. Please create a new link in Lookout Contacts.';
        break;
      case 'not_found':
        replyText = 'The home or contact for this link could not be found.';
        break;
      case 'invalid':
      default:
        replyText = 'This link code is invalid. Please create a new link in Lookout Contacts.';
        break;
    }
  } else {
    replyText =
      'To receive Lookout safety alerts here, open Contacts in your Lookout portal and tap Connect Telegram.';
  }

  try {
    await deps.sendTelegramMessage(chatId, replyText);
  } catch {
    // Always return 200 promptly so Telegram does not repeatedly retry the webhook.
  }

  return { status: 200, body: { ok: true } };
}

// ---------- sendTestAlert ----------

export interface SendTestAlertInput {
  homeId?: unknown;
  contactId?: unknown;
}

export interface SendTestAlertResult {
  ok: boolean;
  sentChannels: string[];
  errors: NotifyError[];
}

export interface SendTestAlertDeps {
  getMemberRole: (homeId: string, uid: string) => Promise<MemberDoc['role'] | null>;
  consumeRateLimit: (homeId: string, nowMs: number) => Promise<boolean>;
  getHome: (homeId: string) => Promise<Pick<HomeDoc, 'name' | 'demo'> | null>;
  getContact: (homeId: string, contactId: string) => Promise<ContactDoc | null>;
  getMemberTokens: (homeId: string, uid: string) => Promise<string[]>;
  sendTelegramMessage: (chatId: string, text: string) => Promise<void>;
  writeMailDoc: (mail: MailDoc) => Promise<void>;
  sendPushToTokens: (tokens: string[], title: string, body: string, homeId: string) => Promise<number>;
  hasTelegramToken: boolean;
  now: () => number;
}

export async function sendTestAlertCore(
  deps: SendTestAlertDeps,
  auth: { uid: string } | null,
  raw: SendTestAlertInput | undefined,
): Promise<SendTestAlertResult> {
  if (!auth) {
    throw new AppError('unauthenticated', 'Authentication required.');
  }

  const data = raw ?? {};
  const homeId = assertSafeId(data.homeId, 'homeId');
  const contactId = assertSafeId(data.contactId, 'contactId');

  const role = await deps.getMemberRole(homeId, auth.uid);
  if (role !== 'owner') {
    throw new AppError('permission-denied', 'Only the home owner can send test alerts.');
  }

  const nowMs = deps.now();
  const allowed = await deps.consumeRateLimit(homeId, nowMs);
  if (!allowed) {
    throw new AppError(
      'resource-exhausted',
      'Test alert limit reached (max 5 per hour per home).',
    );
  }

  const [home, contact] = await Promise.all([
    deps.getHome(homeId),
    deps.getContact(homeId, contactId),
  ]);

  if (!home) {
    throw new AppError('not-found', 'Home not found.');
  }
  if (home.demo) {
    throw new AppError(
      'failed-precondition',
      'External test alerts are disabled for demo homes.',
    );
  }
  if (!contact) {
    throw new AppError('not-found', 'Contact not found.');
  }

  const messageText = `Test alert from ${home.name}: if you see this, alerts reach you.`;
  const sentChannels: string[] = [];
  const errors: NotifyError[] = [];

  if (contact.verified?.telegram && contact.channels?.telegramChatId?.trim() && deps.hasTelegramToken) {
    try {
      await deps.sendTelegramMessage(contact.channels.telegramChatId.trim(), messageText);
      sentChannels.push('telegram');
    } catch (err) {
      errors.push({
        channel: 'telegram',
        error: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        at: deps.now(),
      });
    }
  }

  if (contact.channels?.email?.trim()) {
    try {
      await deps.writeMailDoc({
        to: contact.channels.email.trim(),
        message: {
          subject: `[${home.name}] Lookout test alert`,
          text: messageText,
          html: `<p>${escapeHtml(messageText)}</p>`,
        },
      });
      sentChannels.push('email');
    } catch (err) {
      errors.push({
        channel: 'email',
        error: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        at: deps.now(),
      });
    }
  }

  if (contact.channels?.pushUid?.trim()) {
    try {
      const tokens = await deps.getMemberTokens(homeId, contact.channels.pushUid.trim());
      if (tokens.length > 0) {
        const count = await deps.sendPushToTokens(
          tokens,
          `Test alert · ${home.name}`,
          messageText,
          homeId,
        );
        if (count > 0) {
          sentChannels.push('push');
        }
      }
    } catch (err) {
      errors.push({
        channel: 'push',
        error: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        at: deps.now(),
      });
    }
  }

  return {
    ok: sentChannels.length > 0,
    sentChannels,
    errors,
  };
}
