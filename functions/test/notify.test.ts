import { describe, expect, it, vi } from 'vitest';
import {
  buildFcmMessage,
  dispatchAlertNotification,
  type FcmMulticastMessage,
  type NotifyDeps,
} from '../src/notify';
import type { AlertDoc, ContactDoc, MailDoc, MemberDoc } from '../src/types';

function makeTs(ms: number) {
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toMillis: () => ms,
  };
}

function makeAlert(overrides: Partial<AlertDoc> = {}): AlertDoc {
  return {
    type: 'fall',
    severity: 'urgent',
    status: 'open',
    title: 'Possible fall in the kitchen',
    contextLine: 'On the floor beside the table, not moving',
    zone: 'kitchen',
    detectedAt: Date.UTC(2026, 10, 29, 8, 32, 0), // 14:02 Asia/Kolkata
    serverAt: makeTs(Date.UTC(2026, 10, 29, 8, 32, 1)),
    decision: 'confirmed_in_cloud',
    route: { steps: [] },
    hasImage: false,
    escalationLevel: 0,
    ...overrides,
  };
}

describe('buildFcmMessage (CONTRACT §5 & §29.3)', () => {
  it('maps urgent, check_in, and info severities with string-only data payload', () => {
    const urgentMsg = buildFcmMessage({
      tokens: ['tok-1'],
      homeId: 'h1',
      alertId: 'a1',
      alert: makeAlert({ severity: 'urgent', hasImage: true }),
      transition: 'created',
      escalationLevel: 0,
      pushTitle: 'Possible fall in the kitchen',
      pushBody: '14:02 · On the floor beside the table',
    });

    // All data values must be strings
    for (const val of Object.values(urgentMsg.data)) {
      expect(typeof val).toBe('string');
    }
    expect(urgentMsg.data).toEqual({
      kind: 'alert',
      homeId: 'h1',
      alertId: 'a1',
      title: 'Possible fall in the kitchen',
      body: '14:02 · On the floor beside the table',
      type: 'fall',
      severity: 'urgent',
      status: 'open',
      escalationLevel: '0',
      hasImage: 'true',
      transition: 'created',
    });
    expect(urgentMsg.notification).toBeDefined();
    expect(urgentMsg.android?.notification?.channelId).toBe('urgent_alerts');
    expect(urgentMsg.android?.notification?.tag).toBe('a1');
    expect(urgentMsg.apns?.payload?.aps['interruption-level']).toBe('time-sensitive');
    expect(urgentMsg.apns?.payload?.aps.sound).toBe('default');

    const checkInMsg = buildFcmMessage({
      tokens: ['tok-1'],
      homeId: 'h1',
      alertId: 'a2',
      alert: makeAlert({ type: 'absence', severity: 'check_in' }),
      transition: 'created',
      escalationLevel: 0,
      pushTitle: 'Not seen for 45 min',
      pushBody: '14:02 · Last seen near kitchen',
    });
    expect(checkInMsg.android?.notification?.channelId).toBe('check_ins');
    expect(checkInMsg.apns?.payload?.aps['interruption-level']).toBe('active');
    expect(checkInMsg.apns?.payload?.aps.sound).toBe('default');

    const infoMsg = buildFcmMessage({
      tokens: ['tok-1'],
      homeId: 'h1',
      alertId: 'a3',
      alert: makeAlert({ type: 'rule', severity: 'info' }),
      transition: 'created',
      escalationLevel: 0,
      pushTitle: 'Front door activity',
      pushBody: '14:02 · Entered hallway',
    });
    expect(infoMsg.android?.notification?.channelId).toBe('info');
    expect(infoMsg.android?.notification?.sound).toBeUndefined();
    expect(infoMsg.apns?.payload?.aps['interruption-level']).toBe('passive');
    expect(infoMsg.apns?.payload?.aps.sound).toBeUndefined();
  });

  it('sends silent data-only FCM without notification block for alert_update (§29.3)', () => {
    const updateMsg = buildFcmMessage({
      tokens: ['tok-1'],
      homeId: 'h1',
      alertId: 'a1',
      alert: makeAlert({ status: 'acknowledged', ackByName: 'Priya' }),
      transition: 'acknowledged',
      escalationLevel: 0,
      pushTitle: 'Possible fall in the kitchen',
      pushBody: 'Handled by Priya at 14:03',
    });

    expect(updateMsg.data.kind).toBe('alert_update');
    expect(updateMsg.data.status).toBe('acknowledged');
    expect(updateMsg.notification).toBeUndefined();
    expect(updateMsg.android?.notification).toBeUndefined();
    expect(updateMsg.apns?.headers?.['apns-push-type']).toBe('background');
    expect(updateMsg.apns?.payload?.aps.contentAvailable).toBe(true);
    expect(updateMsg.apns?.payload?.aps.sound).toBeUndefined();
    expect(updateMsg.webpush?.notification).toBeUndefined();
  });

  it('sets kind=hub_status for hub_offline alerts', () => {
    const msg = buildFcmMessage({
      tokens: ['tok-1'],
      homeId: 'h1',
      alertId: 'a9',
      alert: makeAlert({ type: 'hub_offline', severity: 'check_in' }),
      transition: 'created',
      escalationLevel: 0,
      pushTitle: 'Home computer offline',
      pushBody: '14:02 · Monitoring is paused.',
    });
    expect(msg.data.kind).toBe('hub_status');
  });

  it('attaches signed imageUrl across Android, iOS mutable-content, and WebPush for visible alerts', () => {
    const signedUrl = 'https://storage.googleapis.com/bucket/homes/h1/alerts/a1.jpg?X-Goog-Signature=abc';
    const msg = buildFcmMessage({
      tokens: ['tok-1'],
      homeId: 'h1',
      alertId: 'a1',
      alert: makeAlert({ severity: 'urgent', hasImage: true }),
      transition: 'created',
      escalationLevel: 0,
      pushTitle: 'Possible fall in the kitchen',
      pushBody: '14:02 · On the floor beside the table',
      imageUrl: signedUrl,
    });

    expect(msg.data.imageUrl).toBe(signedUrl);
    expect(msg.notification?.imageUrl).toBe(signedUrl);
    expect(msg.android?.notification?.imageUrl).toBe(signedUrl);
    expect(msg.apns?.payload?.aps.mutableContent).toBe(true);
    expect(msg.apns?.fcmOptions?.imageUrl).toBe(signedUrl);
    expect(msg.webpush?.notification?.image).toBe(signedUrl);
  });

  it('upgrades open alert silently with image on image_attached (data-only Android, passive mutable APNs)', () => {
    const signedUrl = 'https://storage.googleapis.com/bucket/homes/h1/alerts/a1.jpg?X-Goog-Signature=xyz';
    const msg = buildFcmMessage({
      tokens: ['tok-1'],
      homeId: 'h1',
      alertId: 'a1',
      alert: makeAlert({ severity: 'urgent', status: 'open', hasImage: true }),
      transition: 'image_attached',
      escalationLevel: 0,
      pushTitle: 'Possible fall in the kitchen',
      pushBody: '14:02 · On the floor beside the table',
      imageUrl: signedUrl,
    });

    expect(msg.data.kind).toBe('alert_update');
    expect(msg.data.transition).toBe('image_attached');
    expect(msg.data.hasImage).toBe('true');
    expect(msg.data.imageUrl).toBe(signedUrl);
    expect(msg.data.title).toBe('Possible fall in the kitchen');
    // Android stays data-only so LookoutMessagingService silently updates BigPicture in-place.
    expect(msg.notification).toBeUndefined();
    expect(msg.android?.notification).toBeUndefined();
    // iOS gets a passive, soundless mutable alert with same apns-collapse-id so NSE attaches image.
    expect(msg.apns?.headers?.['apns-push-type']).toBe('alert');
    expect(msg.apns?.headers?.['apns-collapse-id']).toBe('a1');
    expect(msg.apns?.payload?.aps.mutableContent).toBe(true);
    expect(msg.apns?.payload?.aps['interruption-level']).toBe('passive');
    expect(msg.apns?.payload?.aps.sound).toBeUndefined();
    expect(msg.apns?.fcmOptions?.imageUrl).toBe(signedUrl);
  });
});

describe('dispatchAlertNotification', () => {
  const NOW = Date.UTC(2026, 10, 29, 8, 33, 0);

  function makeHarness(overrides: Partial<NotifyDeps> = {}) {
    const deliveries = new Set<string>();
    const sentFcm: FcmMulticastMessage[] = [];
    const removedTokens: Array<{ homeId: string; uid: string; tokens: string[] }> = [];
    const sentMails: MailDoc[] = [];
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

    const deps: NotifyDeps = {
      sendMulticast: vi.fn(async (msg) => {
        sentFcm.push(msg);
        return {
          successCount: msg.tokens.length,
          failureCount: 0,
          responses: msg.tokens.map((_, i) => ({ success: true, messageId: `m-${i}` })),
        };
      }),
      removeMemberTokens: vi.fn(async (homeId, uid, tokens) => {
        removedTokens.push({ homeId, uid, tokens });
      }),
      downloadAlertImage: vi.fn(async () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9])),
      writeMailDoc: vi.fn(async (mail) => {
        sentMails.push(mail);
      }),
      fetchFn: vi.fn(async (url, init) => {
        fetchCalls.push({ url: String(url), init });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as unknown as typeof fetch,
      claimDelivery: vi.fn(async (deliveryId) => {
        if (deliveries.has(deliveryId)) return false;
        deliveries.add(deliveryId);
        return true;
      }),
      finishDelivery: vi.fn(async () => {}),
      telegramBotToken: 'TEST_SECRET_BOT_TOKEN',
      portalBaseUrl: 'https://project-lookout-11c52.web.app',
      now: () => NOW,
      ...overrides,
    };

    const members: Array<{ uid: string; doc: MemberDoc }> = [
      {
        uid: 'u1',
        doc: { role: 'owner', displayName: 'Priya', fcmTokens: ['tok-valid', 'tok-stale'], joinedAt: makeTs(NOW) },
      },
    ];

    const contacts: Array<{ id: string; doc: ContactDoc }> = [
      {
        id: 'c-main',
        doc: {
          name: 'Priya',
          role: 'main',
          channels: { email: 'priya@example.com', telegramChatId: '1001', pushUid: 'u1' },
          verified: { email: true, telegram: true },
        },
      },
      {
        id: 'c-unverified-tg',
        doc: {
          name: 'Arjun',
          role: 'main',
          channels: { telegramChatId: '1002' },
          verified: { email: false, telegram: false },
        },
      },
      {
        id: 'c-backup',
        doc: {
          name: 'Meera',
          role: 'backup',
          channels: { email: 'meera@example.com', telegramChatId: '2002', pushUid: 'backup' },
          verified: { email: true, telegram: true },
        },
      },
    ];

    return { deps, members, contacts, sentFcm, removedTokens, sentMails, fetchCalls, deliveries };
  }

  it('dispatches FCM, Telegram (verified main only), and Email, and removes unregistered FCM tokens', async () => {
    const h = makeHarness({
      sendMulticast: vi.fn(async (msg) => {
        h.sentFcm.push(msg);
        return {
          successCount: 1,
          failureCount: 1,
          responses: [
            { success: true, messageId: 'm-1' },
            {
              success: false,
              error: {
                code: 'messaging/registration-token-not-registered',
                message: 'Token expired',
              },
            },
          ],
        };
      }),
    });

    const result = await dispatchAlertNotification(h.deps, {
      homeId: 'home_1',
      alertId: 'alert_1',
      home: { name: "Mum's flat", timezone: 'Asia/Kolkata', demo: false },
      alert: makeAlert({ hasImage: false }),
      members: h.members,
      contacts: h.contacts,
      transition: 'created',
      transitionKey: 'created',
      includeBackups: false,
    });

    expect(result.skippedDuplicate).toBe(false);
    expect(result.fcmSentCount).toBe(1);
    expect(result.invalidTokensRemoved).toBe(1);
    expect(result.telegramSentCount).toBe(1);
    expect(result.emailSentCount).toBe(1);
    expect(result.notifyErrors).toEqual([]);

    expect(h.removedTokens).toEqual([
      { homeId: 'home_1', uid: 'u1', tokens: ['tok-stale'] },
    ]);
    // Only main verified Telegram contact (1001) sent, NOT unverified (1002) or backup (2002)
    expect(h.fetchCalls).toHaveLength(1);
    expect(h.fetchCalls[0]!.url).toContain('/sendMessage');
    expect(String(h.fetchCalls[0]!.init?.body)).toContain('"chat_id":"1001"');

    // Trigger Email `mail` doc written for main contact only with escaped HTML
    expect(h.sentMails).toHaveLength(1);
    expect(h.sentMails[0]!.to).toBe('priya@example.com');
    expect(h.sentMails[0]!.message.subject).toContain("Mum's flat");
    expect(h.sentMails[0]!.message.text).toContain('14:02 home time');
    expect(h.sentMails[0]!.message.html).toContain('Mum&#39;s flat');
  });

  it('uses Telegram sendPhoto when alert hasImage=true on a real home', async () => {
    const h = makeHarness();

    const result = await dispatchAlertNotification(h.deps, {
      homeId: 'home_1',
      alertId: 'alert_img',
      home: { name: "Mum's flat", timezone: 'Asia/Kolkata', demo: false },
      alert: makeAlert({ hasImage: true }),
      members: h.members,
      contacts: h.contacts,
      transition: 'created',
      transitionKey: 'created',
      includeBackups: false,
    });

    expect(result.telegramSentCount).toBe(1);
    expect(h.deps.downloadAlertImage).toHaveBeenCalledWith('home_1', 'alert_img');
    expect(h.fetchCalls[0]!.url).toContain('/sendPhoto');
    expect(h.fetchCalls[0]!.init?.body).toBeInstanceOf(FormData);
  });

  it('skips Telegram and Email completely on demo homes while still allowing FCM', async () => {
    const h = makeHarness();

    const result = await dispatchAlertNotification(h.deps, {
      homeId: 'demo_home',
      alertId: 'alert_demo',
      home: { name: 'Demo Home', timezone: 'UTC', demo: true },
      alert: makeAlert({ hasImage: true }),
      members: h.members,
      contacts: h.contacts,
      transition: 'created',
      transitionKey: 'created',
      includeBackups: true,
    });

    expect(result.fcmSentCount).toBe(2);
    expect(result.telegramSentCount).toBe(0);
    expect(result.emailSentCount).toBe(0);
    expect(h.fetchCalls).toHaveLength(0);
    expect(h.sentMails).toHaveLength(0);
    expect(h.deps.downloadAlertImage).not.toHaveBeenCalled();
  });

  it('includes backup contacts when includeBackups=true', async () => {
    const h = makeHarness();

    const result = await dispatchAlertNotification(h.deps, {
      homeId: 'home_1',
      alertId: 'alert_esc',
      home: { name: "Mum's flat", timezone: 'Asia/Kolkata', demo: false },
      alert: makeAlert({ escalationLevel: 2 }),
      members: h.members,
      contacts: h.contacts,
      transition: 'escalate_backup',
      transitionKey: 'esc_3_lvl2',
      noticeNumber: 3,
      escalationLevel: 2,
      includeBackups: true,
    });

    expect(result.telegramSentCount).toBe(2);
    expect(result.emailSentCount).toBe(2);
    expect(h.sentMails.map((m) => m.to).sort()).toEqual([
      'meera@example.com',
      'priya@example.com',
    ]);
    expect(h.sentMails[0]!.message.subject).toContain('3rd notice');
  });

  it('sends the exact alert copy to main devices first and includes backup devices on escalation', async () => {
    const h = makeHarness();
    const params = {
      homeId: 'home_1',
      alertId: 'alert_1',
      home: { name: "Mum's flat", timezone: 'Asia/Kolkata', demo: true },
      alert: makeAlert(),
      members: [
        ...h.members,
        {
          uid: 'backup',
          doc: { ...h.members[0]!.doc, role: 'caregiver' as const, fcmTokens: ['tok-backup'] },
        },
        {
          uid: 'hub',
          doc: { ...h.members[0]!.doc, role: 'hub' as const, fcmTokens: ['tok-hub'] },
        },
      ],
      contacts: h.contacts,
    };

    await dispatchAlertNotification(h.deps, {
      ...params,
      transition: 'created',
      transitionKey: 'created',
      includeBackups: false,
    });
    await dispatchAlertNotification(h.deps, {
      ...params,
      transition: 'escalate_backup',
      transitionKey: 'esc_3_lvl2',
      noticeNumber: 3,
      escalationLevel: 2,
      includeBackups: true,
    });

    const body = '14:02 · On the floor beside the table, not moving';
    const alertRoute = { homeId: 'home_1', alertId: 'alert_1', type: 'fall', severity: 'urgent' };
    expect(h.sentFcm).toMatchObject([
      {
        tokens: ['tok-valid', 'tok-stale'],
        notification: { title: 'Possible fall in the kitchen', body },
        data: { ...alertRoute, escalationLevel: '0' },
      },
      {
        tokens: ['tok-valid', 'tok-stale', 'tok-backup'],
        notification: { title: 'Still unacknowledged (3rd notice): Possible fall in the kitchen', body },
        data: { ...alertRoute, escalationLevel: '2' },
      },
    ]);
  });

  it.each([
    ['Possible fall by the sofa', '14:02 · Camera: Hallway · On the floor beside the table, not moving'],
    ['Possible fall in the hallway', '14:02 · On the floor beside the table, not moving'],
  ])('includes the camera ID and identifies the camera in a push titled "%s"', async (title, body) => {
    const h = makeHarness();
    await dispatchAlertNotification(h.deps, {
      homeId: 'home_1',
      alertId: 'alert_1',
      home: { name: "Mum's flat", timezone: 'Asia/Kolkata', demo: true },
      alert: makeAlert({ title, zone: 'sofa', cameraId: 'hallway_camera', cameraName: 'Hallway' }),
      members: h.members,
      contacts: [],
      transition: 'created',
      transitionKey: 'created',
    });

    expect(h.sentFcm).toMatchObject([{
      notification: { title, body },
      data: {
        homeId: 'home_1',
        alertId: 'alert_1',
        cameraId: 'hallway_camera',
        cameraName: 'Hallway',
      },
    }]);
  });

  it('deduplicates retries within a home without suppressing alerts in other homes', async () => {
    const h = makeHarness();

    const first = await dispatchAlertNotification(h.deps, {
      homeId: 'home_1',
      alertId: 'alert_dup',
      home: { name: "Mum's flat", timezone: 'UTC', demo: false },
      alert: makeAlert(),
      members: h.members,
      contacts: h.contacts,
      transition: 'created',
      transitionKey: 'created',
    });
    expect(first.skippedDuplicate).toBe(false);

    const retry = await dispatchAlertNotification(h.deps, {
      homeId: 'home_1',
      alertId: 'alert_dup',
      home: { name: "Mum's flat", timezone: 'UTC', demo: false },
      alert: makeAlert(),
      members: h.members,
      contacts: h.contacts,
      transition: 'created',
      transitionKey: 'created',
    });
    expect(retry.skippedDuplicate).toBe(true);
    expect(retry.fcmSentCount).toBe(0);
    expect(h.sentFcm).toHaveLength(1);
    expect(h.sentMails).toHaveLength(1);

    const otherHome = await dispatchAlertNotification(h.deps, {
      homeId: 'home_2',
      alertId: 'alert_dup',
      home: { name: 'Another home', timezone: 'UTC', demo: false },
      alert: makeAlert(),
      members: h.members,
      contacts: h.contacts,
      transition: 'created',
      transitionKey: 'created',
    });
    expect(otherHome.skippedDuplicate).toBe(false);
    expect(h.sentFcm).toHaveLength(2);
  });

  it('never throws on channel failures, records notifyErrors, and redacts Telegram bot token', async () => {
    const h = makeHarness({
      fetchFn: vi.fn(async () => {
        throw new Error('Network failed for https://api.telegram.org/botTEST_SECRET_BOT_TOKEN/sendMessage');
      }) as unknown as typeof fetch,
      writeMailDoc: vi.fn(async () => {
        throw new Error('SMTP queue unavailable');
      }),
    });

    const result = await dispatchAlertNotification(h.deps, {
      homeId: 'home_1',
      alertId: 'alert_err',
      home: { name: "Mum's flat", timezone: 'UTC', demo: false },
      alert: makeAlert(),
      members: h.members,
      contacts: h.contacts,
      transition: 'created',
      transitionKey: 'created',
    });

    expect(result.fcmSentCount).toBe(2); // FCM still succeeded
    expect(result.notifyErrors).toHaveLength(2);
    const tgErr = result.notifyErrors.find((e) => e.channel === 'telegram');
    expect(tgErr).toBeDefined();
    expect(tgErr!.error).not.toContain('TEST_SECRET_BOT_TOKEN');
    expect(tgErr!.error).toContain('[REDACTED]');
    expect(result.notifyErrors.some((e) => e.channel === 'email')).toBe(true);
  });

  it('fetches signed imageUrl on image_attached and delivers silent rich push without failing if signing fails', async () => {
    const signedUrl = 'https://storage.googleapis.com/bucket/homes/home_1/alerts/alert_img.jpg?X-Goog-Signature=test';
    const h = makeHarness({
      getAlertImageUrl: vi.fn(async () => signedUrl),
    });

    const result = await dispatchAlertNotification(h.deps, {
      homeId: 'home_1',
      alertId: 'alert_img',
      home: { name: "Mum's flat", timezone: 'Asia/Kolkata', demo: false },
      alert: makeAlert({ status: 'open', hasImage: true }),
      members: h.members,
      contacts: [],
      transition: 'image_attached',
      transitionKey: 'image_attached',
      fcmOnly: true,
    });

    expect(result.skippedDuplicate).toBe(false);
    expect(result.fcmSentCount).toBe(2);
    expect(h.deps.getAlertImageUrl).toHaveBeenCalledWith('home_1', 'alert_img');
    expect(h.sentFcm).toHaveLength(1);
    const msg = h.sentFcm[0]!;
    expect(msg.data.kind).toBe('alert_update');
    expect(msg.data.transition).toBe('image_attached');
    expect(msg.data.imageUrl).toBe(signedUrl);
    expect(msg.notification).toBeUndefined();
    expect(msg.apns?.payload?.aps.mutableContent).toBe(true);
    expect(msg.apns?.fcmOptions?.imageUrl).toBe(signedUrl);

    // Graceful degradation when signed URL generation throws (e.g. missing signBlob IAM role)
    const hFallback = makeHarness({
      getAlertImageUrl: vi.fn(async () => {
        throw new Error('iam.serviceAccounts.signBlob permission denied');
      }),
    });
    const fallbackRes = await dispatchAlertNotification(hFallback.deps, {
      homeId: 'home_1',
      alertId: 'alert_img_fallback',
      home: { name: "Mum's flat", timezone: 'Asia/Kolkata', demo: false },
      alert: makeAlert({ status: 'open', hasImage: true }),
      members: hFallback.members,
      contacts: [],
      transition: 'image_attached',
      transitionKey: 'image_attached',
      fcmOnly: true,
    });
    expect(fallbackRes.fcmSentCount).toBe(2);
    expect(fallbackRes.notifyErrors).toHaveLength(0);
    expect(hFallback.sentFcm[0]!.data.imageUrl).toBeUndefined();
    expect(hFallback.sentFcm[0]!.data.hasImage).toBe('true');
  });
});
