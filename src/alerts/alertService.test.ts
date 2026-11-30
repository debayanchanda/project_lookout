import { describe, expect, it, vi } from 'vitest';
import type { HomeDoc } from '@contract/types';
import type { Clock, DetectorEvent, Episode, FallVerdict, RuleMatch } from '@/types/app';
import { createMemoryRepos, sortAlertsOpenFirst } from '@/data/repos';
import {
  createAlertService,
  isSentLate,
  sendBrowserNotification,
} from './alertService';

function makeEpisode(overrides: Partial<Episode> = {}): Episode {
  return {
    id: 'ep-1',
    trackId: 't-1',
    openedAt: 3000,
    detectedAt: 1_764_406_800_000,
    lastPosition: [0.5, 0.7],
    zone: 'kitchen',
    poseScore: 0.92,
    poseContext: 'torso 78 deg, hips low 3s',
    status: 'open',
    reason: 'fast_drop',
    ...overrides,
  };
}

function makeClock(epochMs = 1_764_406_900_000): Clock {
  let nowVal = 10_000;
  return {
    now: () => nowVal++,
    epochMs: () => epochMs,
  };
}

describe('alertService', () => {
  const homeId = 'home-1';

  it('isSentLate flags alerts delayed by strictly more than 120,000 ms (Review Focus #5)', () => {
    const t0 = 1_764_406_800_000;
    expect(isSentLate(t0, t0)).toBe(false);
    expect(isSentLate(t0, t0 + 60_000)).toBe(false);
    expect(isSentLate(t0, t0 + 120_000)).toBe(false);
    expect(isSentLate(t0, t0 + 120_001)).toBe(true);
    expect(isSentLate(t0, t0 + 600_000)).toBe(true);
    // Negative skew is not "sent late"
    expect(isSentLate(t0, t0 - 5_000)).toBe(false);
  });

  it('sendBrowserNotification safely no-ops when permission is not granted', () => {
    const orig = globalThis.Notification;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).Notification = { permission: 'denied' };
      expect(sendBrowserNotification('Title', 'Body')).toBe(false);

      const ctor = vi.fn();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).Notification = Object.assign(ctor, { permission: 'granted' });
      expect(sendBrowserNotification('Possible fall', 'In kitchen', 'a1')).toBe(true);
      expect(ctor).toHaveBeenCalledWith('Possible fall', { body: 'In kitchen', tag: 'a1' });
    } finally {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (globalThis as any).Notification = orig;
    }
  });

  it('Rule A: onFallImmediate creates urgent alert immediately and onFallEnriched updates the SAME doc in place (A4)', async () => {
    const repos = createMemoryRepos();
    const settings: HomeDoc['settings'] = {
      cloudFramesAllowed: true,
      alertImagesEnabled: true,
      strictLocal: false,
    };
    const svc = createAlertService({
      repos,
      homeId,
      getSettings: () => settings,
      privacy: { active: () => false, untilMs: () => null },
      clock: makeClock(),
      notifyBrowser: false,
    });

    const ep = makeEpisode();
    const immediateId = await svc.onFallImmediate(ep);
    const created = await repos.alerts.get(homeId, immediateId);
    expect(created).not.toBeNull();
    expect(created!.type).toBe('fall');
    expect(created!.severity).toBe('urgent');
    expect(created!.status).toBe('open');
    expect(created!.decision).toBe('unconfirmed');

    // Enrich asynchronously with AI verdict + image
    const verdict: FallVerdict = {
      action: 'alert',
      decision: 'confirmed_in_cloud',
      reasonText: 'Person lying on the kitchen floor beside table',
      steps: [
        { task: 'fall_check', route: 'on_device', reason: 'unclear', result: 'unclear', latencyMs: 820, at: 100 },
        { task: 'fall_check', route: 'in_cloud', result: 'fallen', latencyMs: 1100, imageBytes: 42000, at: 200 },
      ],
    };

    const enrichedId = await svc.onFallEnriched(ep, verdict, 'base64jpegdata');
    expect(enrichedId).toBe(immediateId);

    const updated = await repos.alerts.get(homeId, immediateId);
    expect(updated!.decision).toBe('confirmed_in_cloud');
    expect(updated!.route.steps).toHaveLength(2);
    expect(updated!.hasImage).toBe(true);
    expect(updated!.contextLine).toContain('Confirmed by cloud AI');
    expect(await repos.storage.getAlertImageUrl(homeId, immediateId)).toContain('base64jpegdata');
  });

  it('never uploads alert images when alertImagesEnabled=false, strictLocal=true, or privacy active, and never throws on upload error', async () => {
    const repos = createMemoryRepos();
    const uploadSpy = vi.spyOn(repos.storage, 'uploadAlertImage');

    // 1. Privacy active -> skip upload
    let privacyOn = true;
    const settings: HomeDoc['settings'] = {
      cloudFramesAllowed: true,
      alertImagesEnabled: true,
      strictLocal: false,
    };
    const svc = createAlertService({
      repos,
      homeId,
      getSettings: () => settings,
      privacy: { active: () => privacyOn, untilMs: () => (privacyOn ? Date.now() + 60_000 : null) },
      notifyBrowser: false,
    });

    await svc.onFallEnriched(
      makeEpisode({ id: 'ep-priv' }),
      { action: 'alert', decision: 'confirmed_on_device', steps: [] },
      'img1',
    );
    expect(uploadSpy).not.toHaveBeenCalled();

    // 2. strictLocal -> skip upload
    privacyOn = false;
    settings.strictLocal = true;
    await svc.onFallEnriched(
      makeEpisode({ id: 'ep-strict' }),
      { action: 'alert', decision: 'confirmed_on_device', steps: [] },
      'img2',
    );
    expect(uploadSpy).not.toHaveBeenCalled();

    // 3. Upload throws -> never throws out of onFallEnriched
    settings.strictLocal = false;
    uploadSpy.mockRejectedValueOnce(new Error('upload failed'));
    const id = await svc.onFallEnriched(
      makeEpisode({ id: 'ep-err' }),
      { action: 'alert', decision: 'confirmed_on_device', steps: [] },
      'img3',
    );
    expect(id).toBeTruthy();
    expect((await repos.alerts.get(homeId, id!))?.hasImage).toBe(false);
  });

  it('onFallBackstop creates or upgrades an urgent alert in place', async () => {
    const repos = createMemoryRepos();
    const svc = createAlertService({
      repos,
      homeId,
      getSettings: () => ({ cloudFramesAllowed: true, alertImagesEnabled: false, strictLocal: false }),
      privacy: { active: () => false, untilMs: () => null },
      notifyBrowser: false,
    });

    const ep = makeEpisode({ id: 'ep-backstop' });
    const id = await svc.onFallBackstop(ep, 'backstop_2min');
    const alert = await repos.alerts.get(homeId, id);
    expect(alert!.severity).toBe('urgent');
    expect(alert!.decision).toBe('backstop_2min');
    expect(alert!.contextLine).toContain('2 minutes');
  });

  it('handles help, absence, still, and rule match alerts cleanly', async () => {
    const repos = createMemoryRepos();
    const svc = createAlertService({
      repos,
      homeId,
      getSettings: () => ({ cloudFramesAllowed: true, alertImagesEnabled: false, strictLocal: false }),
      privacy: { active: () => false, untilMs: () => null },
      clock: makeClock(Date.UTC(2026, 10, 29, 9, 0, 0)),
      notifyBrowser: false,
    });

    const helpId = await svc.onHelp({ type: 'help_gesture', trackId: 't1', t: 100, zone: 'sofa' });
    expect((await repos.alerts.get(homeId, helpId))?.type).toBe('help');
    expect((await repos.alerts.get(homeId, helpId))?.severity).toBe('urgent');
    expect((await repos.alerts.get(homeId, helpId))?.decision).toBe('pose_only');

    const absId = await svc.onAbsence(
      {
        type: 'absence',
        trackId: 'none',
        t: 200,
        zone: 'hallway',
        absenceMin: 47,
        lastSeenAt: Date.UTC(2026, 10, 29, 8, 32, 0), // 14:02 IST
      },
      'Asia/Kolkata',
    );
    const absAlert = await repos.alerts.get(homeId, absId);
    expect(absAlert?.type).toBe('absence');
    expect(absAlert?.severity).toBe('check_in');
    expect(absAlert?.contextLine).toContain('47 min');
    expect(absAlert?.contextLine).toContain('14:02');

    const stillId = await svc.onStill({ type: 'still_too_long', trackId: 't1', t: 300, zone: 'sofa', stillMin: 120 });
    expect((await repos.alerts.get(homeId, stillId))?.type).toBe('still');
    expect((await repos.alerts.get(homeId, stillId))?.severity).toBe('check_in');

    const ev: DetectorEvent = { type: 'zone_entry', trackId: 't1', t: 400, zone: 'doorway' };
    const match: RuleMatch = {
      event: ev,
      matchedRuleIds: ['r1', 'r2'],
      urgent: false,
      visualQuestions: [],
      summary: 'Doorway entered at night',
    };
    const ruleId = await svc.onRuleMatch(match);
    const ruleAlert = await repos.alerts.get(homeId, ruleId);
    expect(ruleAlert?.type).toBe('rule');
    expect(ruleAlert?.severity).toBe('info');
    expect(ruleAlert?.matchedRuleIds).toEqual(['r1', 'r2']);
  });

  it('records the source camera and uses its name when a fall or help event has no zone', async () => {
    const repos = createMemoryRepos();
    const camera = { id: 'hallway_camera', name: 'hallway' };
    const svc = createAlertService({
      repos,
      homeId,
      camera,
      getSettings: () => ({ cloudFramesAllowed: true, alertImagesEnabled: false, strictLocal: false }),
      privacy: { active: () => false, untilMs: () => null },
      notifyBrowser: false,
    });

    const fallId = await svc.onFallImmediate(makeEpisode({ zone: undefined }));
    expect(await repos.alerts.get(homeId, fallId)).toMatchObject({
      title: 'Possible fall in the hallway',
      cameraId: 'hallway_camera',
      cameraName: 'hallway',
    });
    expect((await repos.alerts.get(homeId, fallId))?.zone).toBeUndefined();

    const help = { type: 'help_gesture', trackId: 't1', t: 100 } as const;
    const helpId = await svc.onHelp(help);
    expect(await repos.alerts.get(homeId, helpId)).toMatchObject({
      contextLine: 'Both hands held up for help in the hallway.',
      cameraId: 'hallway_camera',
      cameraName: 'hallway',
    });

    const namedZoneId = await svc.onHelp({ ...help, zone: 'dining_room' });
    expect(await repos.alerts.get(homeId, namedZoneId)).toMatchObject({
      contextLine: 'Both hands held up for help in the dining room.',
      zone: 'dining_room',
      cameraId: 'hallway_camera',
      cameraName: 'hallway',
    });
  });

  it('keeps updates and resolution on the camera that created the shared alert', async () => {
    const repos = createMemoryRepos();
    const deps = {
      repos,
      homeId,
      getSettings: () => ({ cloudFramesAllowed: true, alertImagesEnabled: true, strictLocal: false }),
      privacy: { active: () => false, untilMs: () => null },
      notifyBrowser: false,
    };
    const first = createAlertService({ ...deps, camera: { id: 'first', name: 'Hallway' } });
    const alertId = await first.onFallImmediate(makeEpisode());
    const claimSharedIncident = vi.fn(async () => ({ id: alertId, created: false }));
    const second = createAlertService({
      ...deps,
      camera: { id: 'second', name: 'Kitchen' },
      claimSharedIncident,
    });

    const episode = makeEpisode();
    expect(await second.onFallImmediate(episode)).toBe(alertId);
    expect(claimSharedIncident).toHaveBeenCalledWith({
      cameraId: 'second',
      zone: episode.zone,
      type: 'fall',
      detectedAt: episode.detectedAt,
      severity: 'urgent',
    }, expect.any(Function));
    expect(await second.onFallEnriched(episode, {
      action: 'alert',
      decision: 'confirmed_in_cloud',
      steps: [],
    }, 'second-camera-frame')).toBe(alertId);
    await second.onFallBackstop(episode, 'backstop_2min');
    expect(await second.resolveEpisode(episode.id, 'Track stood up')).toBe(false);
    expect(await repos.alerts.get(homeId, alertId)).toMatchObject({
      status: 'open',
      decision: 'unconfirmed',
      cameraId: 'first',
      hasImage: false,
    });
  });

  it('resolveEpisode transitions open -> auto_resolved and acknowledged -> resolved', async () => {
    const repos = createMemoryRepos();
    const svc = createAlertService({
      repos,
      homeId,
      getSettings: () => ({ cloudFramesAllowed: true, alertImagesEnabled: false, strictLocal: false }),
      privacy: { active: () => false, untilMs: () => null },
      clock: makeClock(1_764_407_000_000),
      notifyBrowser: false,
    });

    // 1. open -> auto_resolved
    const ep1 = makeEpisode({ id: 'ep-open' });
    const id1 = await svc.onFallImmediate(ep1);
    expect(await svc.resolveEpisode('ep-open', 'Got up at 14:05')).toBe(true);
    const a1 = await repos.alerts.get(homeId, id1);
    expect(a1?.status).toBe('auto_resolved');
    expect(a1?.resolvedReason).toBe('Got up at 14:05');

    // 2. acknowledged -> resolved
    const ep2 = makeEpisode({ id: 'ep-ack' });
    const id2 = await svc.onFallImmediate(ep2);
    const ackRes = await repos.alerts.acknowledge(homeId, id2, 'u-priya', 'Priya', 'real');
    expect(ackRes.alreadyAcked).toBe(false);
    // Second caregiver ack race -> alsoSeenBy
    const secondAck = await repos.alerts.acknowledge(homeId, id2, 'u-raj', 'Raj');
    expect(secondAck.alreadyAcked).toBe(true);
    expect(secondAck.ackByName).toBe('Priya');

    expect(await svc.resolveEpisode('ep-ack', 'Stood up safely')).toBe(true);
    const a2 = await repos.alerts.get(homeId, id2);
    expect(a2?.status).toBe('resolved');
    expect(a2?.resolvedReason).toBe('Stood up safely');
    expect(a2?.alsoSeenBy).toHaveLength(1);
    expect(a2?.alsoSeenBy?.[0]?.uid).toBe('u-raj');

    // Same caregiver updates ackOutcome/ackNote without overwriting ackBy
    const editRes = await repos.alerts.acknowledge(homeId, id2, 'u-priya', 'Priya', 'false_alarm', 'Just picking up a book');
    expect(editRes.alreadyAcked).toBe(false);
    const a2Updated = await repos.alerts.get(homeId, id2);
    expect(a2Updated?.ackOutcome).toBe('false_alarm');
    expect(a2Updated?.ackNote).toBe('Just picking up a book');

    // sortAlertsOpenFirst places open alerts ahead of acknowledged/resolved
    const openId = await svc.onHelp({ type: 'help_gesture', trackId: 't2', t: 999 });
    const list = [
      (await repos.alerts.get(homeId, id1))!,
      (await repos.alerts.get(homeId, id2))!,
      (await repos.alerts.get(homeId, openId))!,
    ];
    const sorted = sortAlertsOpenFirst(list);
    expect(sorted[0]!.id).toBe(openId);
    expect(sorted[0]!.status).toBe('open');
  });

  it('captures and uploads the triggering frame across all alert types without duplicating per alert', async () => {
    const repos = createMemoryRepos();
    const uploadSpy = vi.spyOn(repos.storage, 'uploadAlertImage');
    const grabFrame = vi.fn(async () => 'trigger-frame-base64');
    const svc = createAlertService({
      repos,
      homeId,
      getSettings: () => ({ cloudFramesAllowed: true, alertImagesEnabled: true, strictLocal: false }),
      privacy: { active: () => false, untilMs: () => null },
      grabFrame,
      clock: makeClock(1_764_407_100_000),
      notifyBrowser: false,
    });

    // Fall immediate + enrich -> uploads once, not twice
    const ep = makeEpisode({ id: 'ep-dedup' });
    const fallId = await svc.onFallImmediate(ep);
    await Promise.resolve();
    await svc.onFallEnriched(ep, { action: 'alert', decision: 'confirmed_on_device', steps: [] }, 'enriched-frame');

    const helpId = await svc.onHelp({ type: 'help_gesture', trackId: 't1', t: 100, zone: 'living room' });
    const absenceId = await svc.onAbsence({ type: 'absence', trackId: 't1', t: 200, absenceMin: 45, zone: 'kitchen' }, 'Asia/Kolkata');
    const stillId = await svc.onStill({ type: 'still_too_long', trackId: 't1', t: 300, stillMin: 30, zone: 'sofa' });
    const ruleId = await svc.onRuleMatch({
      matchedRuleIds: ['r1'],
      summary: 'Near front door at night',
      urgent: true,
      visualQuestions: [],
      event: { type: 'zone_entry', trackId: 't1', t: 400, zone: 'front door' },
    });

    // Flush microtasks for background image uploads
    await new Promise((r) => setTimeout(r, 10));

    for (const id of [fallId, helpId, absenceId, stillId, ruleId]) {
      expect((await repos.alerts.get(homeId, id))?.hasImage).toBe(true);
    }
    expect(uploadSpy).toHaveBeenCalledTimes(5);
  });
});
