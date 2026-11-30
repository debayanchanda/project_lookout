import { describe, expect, it, vi } from 'vitest';
import {
  authorizeCameraViewer,
  authorizeCameraHub,
  fetchCloudflareIceServers,
  makeCameraIceServers,
  type CameraViewAccess,
  type CameraViewSession,
} from '../src/remoteCameraLogic';

const now = 1_800_000_000_000;
const maxHubAge = 120_000;
const ts = (ms: number) => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1_000_000 });
const hubUid = 'hub-uid';
const hubId = 'hub-1';

function access(overrides: Partial<CameraViewAccess> = {}): CameraViewAccess {
  return {
    home: {
      privacyUntil: null,
      settings: { strictLocal: false, cloudFramesAllowed: false, alertImagesEnabled: false },
    },
    remoteEnabled: true,
    cameraExists: true,
    viewerRole: 'caregiver',
    hubRole: 'hub',
    hub: { hubUid, hubId, state: 'monitoring', camera: 'ok', lastBeatAt: ts(now - 10_000) },
    ...overrides,
  };
}

function session(overrides: Partial<CameraViewSession> = {}): CameraViewSession {
  return {
    viewerUid: 'viewer-1',
    cameraId: 'hallway',
    hubUid,
    hubId,
    expiresAt: ts(now + 60_000),
    closed: false,
    ...overrides,
  };
}

describe('remote camera authorization', () => {
  it('admits caregivers and owners with current home and Hub memberships', () => {
    expect(authorizeCameraViewer(access(), now, maxHubAge)).toEqual({ hubUid, hubId });
    expect(authorizeCameraViewer(access({ viewerRole: 'owner', hubRole: 'owner' }), now, maxHubAge))
      .toEqual({ hubUid, hubId });
  });

  it.each([undefined, 'hub'] as const)('rejects viewer role %s', (viewerRole) => {
    expect(() => authorizeCameraViewer(access({ viewerRole }), now, maxHubAge))
      .toThrow(expect.objectContaining({ code: 'permission-denied' }));
  });

  it('requires the home and selected camera to still exist', () => {
    expect(() => authorizeCameraViewer(access({ home: null }), now, maxHubAge))
      .toThrow(expect.objectContaining({ code: 'permission-denied' }));
    expect(() => authorizeCameraViewer(access({ cameraExists: false }), now, maxHubAge))
      .toThrow(expect.objectContaining({ code: 'not-found' }));
  });

  it('honors remote viewing opt-in, privacy, and strict local mode', () => {
    const home = access().home!;
    expect(() => authorizeCameraViewer(access({ remoteEnabled: false }), now, maxHubAge))
      .toThrow(expect.objectContaining({ code: 'failed-precondition' }));
    expect(() => authorizeCameraViewer(access({
      home: { ...home, privacyUntil: ts(now + 10_000) },
    }), now, maxHubAge)).toThrow(expect.objectContaining({ code: 'failed-precondition' }));
    expect(() => authorizeCameraViewer(access({
      home: { ...home, settings: { ...home.settings, strictLocal: true } },
    }), now, maxHubAge)).toThrow(expect.objectContaining({ code: 'failed-precondition' }));
  });

  it('requires a fresh heartbeat from an active Hub member', () => {
    const hub = access().hub!;
    for (const entry of [
      { hub: null },
      { hubRole: undefined },
      { hub: { ...hub, hubUid: undefined } },
      { hub: { ...hub, lastBeatAt: ts(now - maxHubAge - 1) } },
      { hub: { ...hub, state: 'offline' as const } },
      { hub: { ...hub, camera: 'paused' as const } },
    ]) {
      expect(() => authorizeCameraViewer(access(entry), now, maxHubAge))
        .toThrow(expect.objectContaining({ code: 'failed-precondition' }));
    }
  });

  it('issues ICE only to the original active Hub and rechecks the viewer and consent', () => {
    expect(authorizeCameraHub(access(), session(), hubUid, now, maxHubAge)).toBe(now + 60_000);
    for (const [caller, context] of [
      ['different-hub', access()],
      [hubUid, access({ hub: { ...access().hub!, hubId: 'other-lease' } })],
      [hubUid, access({ viewerRole: undefined })],
    ] as const) {
      expect(() => authorizeCameraHub(context, session(), caller, now, maxHubAge))
        .toThrow(expect.objectContaining({ code: 'permission-denied' }));
    }
    expect(() => authorizeCameraHub(access({ remoteEnabled: false }), session(), hubUid, now, maxHubAge))
      .toThrow(expect.objectContaining({ code: 'failed-precondition' }));
  });

  it('rejects closed and expired sessions', () => {
    expect(() => authorizeCameraHub(access(), session({ closed: true }), hubUid, now, maxHubAge))
      .toThrow(expect.objectContaining({ code: 'failed-precondition' }));
    expect(() => authorizeCameraHub(access(), session({ expiresAt: ts(now) }), hubUid, now, maxHubAge))
      .toThrow(expect.objectContaining({ code: 'deadline-exceeded' }));
  });
});

describe('remote camera ICE credentials', () => {
  it('provides STUN only when TURN is disabled', () => {
    expect(makeCameraIceServers({}, 'session-1', 'viewer', now + 60_000)).toEqual([
      { urls: ['stun:stun.l.google.com:19302'] },
    ]);
  });

  it('issues distinct coturn credentials for viewer and Hub that expire with the session', () => {
    const turn = { turnEnabled: true, turnUrls: 'turns:relay.example.com:5349?transport=tcp', turnSecret: 'fixture-secret' };
    const result = makeCameraIceServers(turn, 'session-1', 'viewer', now + 60_000);
    expect(result[1]).toEqual({
      urls: [turn.turnUrls],
      username: '1800000060:session-1:viewer',
      credential: 'OlW+me+JNaH3rxdHc65NHH4iyiI=',
    });
    expect(makeCameraIceServers(turn, 'session-1', 'hub', now + 60_000)[1]?.credential)
      .not.toEqual(result[1]?.credential);
  });

  it('fails closed when explicitly enabled TURN lacks a valid relay URL or secret', () => {
    for (const turn of [
      { turnEnabled: true, turnUrls: 'https://relay.example.com', turnSecret: 'fixture-secret' },
      { turnEnabled: true, turnUrls: 'turn:relay.example.com' },
    ]) {
      expect(() => makeCameraIceServers(turn, 'session-1', 'viewer', now + 60_000))
        .toThrow(expect.objectContaining({ code: 'failed-precondition' }));
    }
  });

  it('fetches short-lived Cloudflare TURN credentials with clamped TTL', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      iceServers: [
        { urls: 'stun:stun.cloudflare.com:3478' },
        {
          urls: [
            'turn:turn.cloudflare.com:3478?transport=udp',
            'turns:turn.cloudflare.com:443?transport=tcp',
          ],
          username: 'cf-user',
          credential: 'cf-pass',
        },
      ],
    }), { status: 201 }));

    const result = await fetchCloudflareIceServers(
      { keyId: 'abcdef123456', apiToken: 'cf-secret-token' },
      300,
      fetchMock,
    );

    expect(fetchMock).toHaveBeenCalledWith(
      'https://rtc.live.cloudflare.com/v1/turn/keys/abcdef123456/credentials/generate-ice-servers',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer cf-secret-token' }),
        body: JSON.stringify({ ttl: 300 }),
      }),
    );
    expect(result).toEqual([
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turns:turn.cloudflare.com:443?transport=tcp',
        ],
        username: 'cf-user',
        credential: 'cf-pass',
      },
    ]);
  });

  it('fails closed when Cloudflare TURN is misconfigured or returns an invalid response', async () => {
    await expect(fetchCloudflareIceServers({ keyId: 'bad', apiToken: 'tok' }, 300))
      .rejects.toMatchObject({ code: 'failed-precondition' });

    const errorFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('Unauthorized', { status: 401 }));
    await expect(fetchCloudflareIceServers({ keyId: 'abcdef123456', apiToken: 'tok' }, 300, errorFetch))
      .rejects.toMatchObject({ code: 'failed-precondition' });

    const stunOnlyFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }],
    }), { status: 201 }));
    await expect(fetchCloudflareIceServers({ keyId: 'abcdef123456', apiToken: 'tok' }, 300, stunOnlyFetch))
      .rejects.toMatchObject({ code: 'failed-precondition' });
  });
});
