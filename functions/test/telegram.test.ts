import { describe, expect, it, vi } from 'vitest';
import {
  createTelegramLinkCore,
  handleTelegramWebhookCore,
  sendTestAlertCore,
  TELEGRAM_LINK_TTL_MS,
  verifyTelegramWebhookSecret,
  type CreateTelegramLinkDeps,
  type SendTestAlertDeps,
  type TelegramWebhookDeps,
} from '../src/telegramLogic';

describe('createTelegramLinkCore', () => {
  const NOW = 1_764_400_000_000;

  function makeDeps(overrides: Partial<CreateTelegramLinkDeps> = {}): CreateTelegramLinkDeps {
    return {
      getMemberRole: vi.fn().mockResolvedValue('owner'),
      contactExists: vi.fn().mockResolvedValue(true),
      generateToken: () => 'tok_abc123XYZ789',
      saveTelegramLink: vi.fn().mockResolvedValue(undefined),
      botUsername: '@LookoutSafetyBot',
      now: () => NOW,
      ...overrides,
    };
  }

  it('creates a 15-minute Telegram start link for owners', async () => {
    const deps = makeDeps();
    const res = await createTelegramLinkCore(
      deps,
      { uid: 'owner-1' },
      { homeId: 'home_1', contactId: 'contact_1' },
    );

    expect(res).toEqual({
      url: 'https://t.me/LookoutSafetyBot?start=tok_abc123XYZ789',
      expiresAt: NOW + TELEGRAM_LINK_TTL_MS,
    });
    expect(deps.saveTelegramLink).toHaveBeenCalledWith('tok_abc123XYZ789', {
      homeId: 'home_1',
      contactId: 'contact_1',
      createdBy: 'owner-1',
      expiresAtMs: NOW + TELEGRAM_LINK_TTL_MS,
    });
  });

  it('rejects non-owners and missing contacts', async () => {
    await expect(
      createTelegramLinkCore(
        makeDeps({ getMemberRole: vi.fn().mockResolvedValue('caregiver') }),
        { uid: 'cg-1' },
        { homeId: 'home_1', contactId: 'contact_1' },
      ),
    ).rejects.toMatchObject({ code: 'permission-denied' });

    await expect(
      createTelegramLinkCore(
        makeDeps({ contactExists: vi.fn().mockResolvedValue(false) }),
        { uid: 'owner-1' },
        { homeId: 'home_1', contactId: 'missing' },
      ),
    ).rejects.toMatchObject({ code: 'not-found' });
  });
});

describe('handleTelegramWebhookCore', () => {
  const NOW = 1_764_400_000_000;

  function makeDeps(overrides: Partial<TelegramWebhookDeps> = {}): TelegramWebhookDeps {
    return {
      webhookSecret: 'super-secret-webhook-token',
      claimTelegramLink: vi.fn().mockResolvedValue({ status: 'linked', homeName: "Mum's flat" }),
      sendTelegramMessage: vi.fn().mockResolvedValue(undefined),
      now: () => NOW,
      ...overrides,
    };
  }

  it('verifies X-Telegram-Bot-Api-Secret-Token using timing-safe comparison and returns 401 on mismatch', async () => {
    expect(verifyTelegramWebhookSecret('abc', 'abc')).toBe(true);
    expect(verifyTelegramWebhookSecret('abc', 'abd')).toBe(false);
    expect(verifyTelegramWebhookSecret(undefined, 'abc')).toBe(false);
    expect(verifyTelegramWebhookSecret('abc', '')).toBe(false);

    const deps = makeDeps();
    const res = await handleTelegramWebhookCore(deps, {
      method: 'POST',
      secretHeader: 'wrong-secret',
      body: { message: { chat: { id: 999 }, text: '/start tok_abc123XYZ' } },
    });

    expect(res.status).toBe(401);
    expect(deps.claimTelegramLink).not.toHaveBeenCalled();
    expect(deps.sendTelegramMessage).not.toHaveBeenCalled();
  });

  it('rejects non-POST methods with 405', async () => {
    const res = await handleTelegramWebhookCore(makeDeps(), {
      method: 'GET',
      secretHeader: 'super-secret-webhook-token',
      body: {},
    });
    expect(res.status).toBe(405);
  });

  it('handles /start <token>, binds chatId, replies with confirmation, and responds 200', async () => {
    const deps = makeDeps();
    const res = await handleTelegramWebhookCore(deps, {
      method: 'POST',
      secretHeader: 'super-secret-webhook-token',
      body: {
        message: {
          chat: { id: 55443322 },
          text: '/start tok_abc123XYZ789',
        },
      },
    });

    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(deps.claimTelegramLink).toHaveBeenCalledWith('tok_abc123XYZ789', '55443322', NOW);
    expect(deps.sendTelegramMessage).toHaveBeenCalledWith(
      '55443322',
      "Connected to Mum's flat. You'll receive safety alerts here.",
    );
  });

  it('handles expired/used/invalid tokens and unknown messages gracefully with 200', async () => {
    const expiredDeps = makeDeps({
      claimTelegramLink: vi.fn().mockResolvedValue({ status: 'expired' }),
    });
    const r1 = await handleTelegramWebhookCore(expiredDeps, {
      method: 'POST',
      secretHeader: 'super-secret-webhook-token',
      body: { message: { chat: { id: 123 }, text: '/start expiredToken123' } },
    });
    expect(r1.status).toBe(200);
    expect(expiredDeps.sendTelegramMessage).toHaveBeenCalledWith(
      '123',
      expect.stringContaining('expired'),
    );

    const helpDeps = makeDeps();
    const r2 = await handleTelegramWebhookCore(helpDeps, {
      method: 'POST',
      secretHeader: 'super-secret-webhook-token',
      body: { message: { chat: { id: 123 }, text: 'hello' } },
    });
    expect(r2.status).toBe(200);
    expect(helpDeps.claimTelegramLink).not.toHaveBeenCalled();
    expect(helpDeps.sendTelegramMessage).toHaveBeenCalledWith(
      '123',
      expect.stringContaining('Connect Telegram'),
    );
  });

  it('still returns 200 quickly even if outgoing reply message fails', async () => {
    const deps = makeDeps({
      sendTelegramMessage: vi.fn().mockRejectedValue(new Error('Telegram 503')),
    });
    const res = await handleTelegramWebhookCore(deps, {
      method: 'POST',
      secretHeader: 'super-secret-webhook-token',
      body: { message: { chat: { id: 123 }, text: '/start validToken1234' } },
    });
    expect(res).toEqual({ status: 200, body: { ok: true } });
  });
});

describe('sendTestAlertCore', () => {
  const NOW = 1_764_400_000_000;

  function makeDeps(overrides: Partial<SendTestAlertDeps> = {}): SendTestAlertDeps {
    return {
      getMemberRole: vi.fn().mockResolvedValue('owner'),
      consumeRateLimit: vi.fn().mockResolvedValue(true),
      getHome: vi.fn().mockResolvedValue({ name: "Mum's flat", demo: false }),
      getContact: vi.fn().mockResolvedValue({
        name: 'Priya',
        role: 'main',
        channels: { email: 'priya@example.com', telegramChatId: '5544', pushUid: 'u1' },
        verified: { email: true, telegram: true },
      }),
      getMemberTokens: vi.fn().mockResolvedValue(['tok-1']),
      sendTelegramMessage: vi.fn().mockResolvedValue(undefined),
      writeMailDoc: vi.fn().mockResolvedValue(undefined),
      sendPushToTokens: vi.fn().mockResolvedValue(1),
      hasTelegramToken: true,
      now: () => NOW,
      ...overrides,
    };
  }

  it('sends test alert across verified Telegram, email, and push channels', async () => {
    const deps = makeDeps();
    const res = await sendTestAlertCore(
      deps,
      { uid: 'owner-1' },
      { homeId: 'home_1', contactId: 'c1' },
    );

    expect(res).toEqual({
      ok: true,
      sentChannels: ['telegram', 'email', 'push'],
      errors: [],
    });
    expect(deps.sendTelegramMessage).toHaveBeenCalledWith(
      '5544',
      "Test alert from Mum's flat: if you see this, alerts reach you.",
    );
    expect(deps.writeMailDoc).toHaveBeenCalledTimes(1);
    expect(deps.sendPushToTokens).toHaveBeenCalledTimes(1);
  });

  it('enforces owner auth, 5/hr rate limit, and blocks demo homes', async () => {
    await expect(
      sendTestAlertCore(
        makeDeps({ getMemberRole: vi.fn().mockResolvedValue('caregiver') }),
        { uid: 'cg-1' },
        { homeId: 'home_1', contactId: 'c1' },
      ),
    ).rejects.toMatchObject({ code: 'permission-denied' });

    await expect(
      sendTestAlertCore(
        makeDeps({ consumeRateLimit: vi.fn().mockResolvedValue(false) }),
        { uid: 'owner-1' },
        { homeId: 'home_1', contactId: 'c1' },
      ),
    ).rejects.toMatchObject({ code: 'resource-exhausted' });

    await expect(
      sendTestAlertCore(
        makeDeps({ getHome: vi.fn().mockResolvedValue({ name: 'Demo', demo: true }) }),
        { uid: 'owner-1' },
        { homeId: 'demo_1', contactId: 'c1' },
      ),
    ).rejects.toMatchObject({ code: 'failed-precondition' });
  });
});
