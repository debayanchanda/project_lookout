import { createHmac } from 'node:crypto';
import { AppError, SAFE_ID_PATTERN } from './errors';
import { timestampToMillis } from './time';
import type { HomeDoc, HubStatusDoc, Role, TimestampLike } from './types';

export const CAMERA_VIEW_SESSION_MS = 5 * 60_000;

export interface CameraViewSession {
  viewerUid: string;
  hubUid: string;
  hubId: string;
  cameraId: string;
  expiresAt: TimestampLike;
  closed?: boolean;
}

export interface CameraViewAccess {
  home: Pick<HomeDoc, 'privacyUntil' | 'settings'> | null;
  remoteEnabled: boolean;
  cameraExists: boolean;
  viewerRole?: Role;
  hub?: (Pick<HubStatusDoc, 'hubId' | 'state' | 'camera' | 'lastBeatAt'> & { hubUid?: string }) | null;
  hubRole?: Role;
}

export function authorizeCameraViewer(
  access: CameraViewAccess,
  nowMs: number,
  maxHubAgeMs: number,
): { hubUid: string; hubId: string } {
  const { home, viewerRole, hub, hubRole } = access;
  if (!home || (viewerRole !== 'owner' && viewerRole !== 'caregiver')) {
    throw new AppError('permission-denied', 'Caregiver or owner access is required.');
  }
  if (!access.remoteEnabled || home.settings?.strictLocal !== false) {
    throw new AppError('failed-precondition', 'Remote viewing is disabled for this home.');
  }
  const privacyUntil = timestampToMillis(home.privacyUntil);
  if (privacyUntil !== null && (!Number.isFinite(privacyUntil) || privacyUntil > nowMs)) {
    throw new AppError('failed-precondition', 'Live viewing is unavailable during privacy mode.');
  }
  if (!access.cameraExists) {
    throw new AppError('not-found', 'This camera was removed.');
  }

  const lastBeatAt = timestampToMillis(hub?.lastBeatAt);
  if (typeof hub?.hubUid !== 'string' || typeof hub.hubId !== 'string' ||
      !SAFE_ID_PATTERN.test(hub.hubUid) || !SAFE_ID_PATTERN.test(hub.hubId) ||
      (hubRole !== 'owner' && hubRole !== 'hub') ||
      (hub.state !== 'monitoring' && hub.state !== 'limited') || hub.camera === 'paused' ||
      lastBeatAt === null || !Number.isFinite(lastBeatAt) || lastBeatAt > nowMs ||
      nowMs - lastBeatAt > maxHubAgeMs) {
    throw new AppError('failed-precondition', 'An active Hub is required for remote viewing.');
  }
  return { hubUid: hub.hubUid, hubId: hub.hubId };
}

export function authorizeCameraHub(
  access: CameraViewAccess,
  session: CameraViewSession,
  callerUid: string,
  nowMs: number,
  maxHubAgeMs: number,
): number {
  if (session.hubUid !== callerUid) {
    throw new AppError('permission-denied', 'This view belongs to another Hub.');
  }
  if (session.closed !== false) {
    throw new AppError('failed-precondition', 'This camera view is closed.');
  }
  const expiresAt = timestampToMillis(session.expiresAt);
  if (expiresAt === null || !Number.isFinite(expiresAt) || expiresAt <= nowMs ||
      expiresAt - nowMs > CAMERA_VIEW_SESSION_MS) {
    throw new AppError('deadline-exceeded', 'This camera view has expired.');
  }
  const hub = authorizeCameraViewer(access, nowMs, maxHubAgeMs);
  if (hub.hubUid !== session.hubUid || hub.hubId !== session.hubId) {
    throw new AppError('permission-denied', 'This view belongs to another Hub session.');
  }
  return expiresAt;
}

export interface CameraIceConfig {
  turnEnabled?: boolean;
  turnUrls?: string;
  turnSecret?: string;
}

export interface CloudflareTurnConfig {
  keyId?: string;
  apiToken?: string;
}

export interface CameraIceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

const ICE_URL_PATTERN = /^(?:stun|turns?):(?:[a-z\d.-]+|\[[a-f\d:]+\])(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i;
const TURN_URL_PATTERN = /^turns?:(?:[a-z\d.-]+|\[[a-f\d:]+\])(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i;
const CLOUDFLARE_KEY_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export function makeCameraIceServers(
  config: CameraIceConfig,
  sessionId: string,
  endpoint: 'viewer' | 'hub',
  expiresAt: number,
): CameraIceServer[] {
  const servers: CameraIceServer[] = [{ urls: ['stun:stun.l.google.com:19302'] }];
  if (!config.turnEnabled) return servers;

  const urls = config.turnUrls?.split(',').map((url) => url.trim()).filter(Boolean);
  if (!config.turnSecret || !urls?.length ||
      urls.some((url) => !TURN_URL_PATTERN.test(url))) {
    throw new AppError('failed-precondition', 'The remote camera relay is unavailable.');
  }
  const username = `${Math.floor(expiresAt / 1000)}:${sessionId}:${endpoint}`;
  const credential = createHmac('sha1', config.turnSecret).update(username).digest('base64');
  servers.push({ urls, username, credential });
  return servers;
}

export async function fetchCloudflareIceServers(
  config: CloudflareTurnConfig,
  ttlSeconds: number,
  fetchFn: typeof fetch = fetch,
): Promise<CameraIceServer[]> {
  const keyId = config.keyId?.trim() ?? '';
  const apiToken = config.apiToken?.trim() ?? '';
  if (!CLOUDFLARE_KEY_ID_PATTERN.test(keyId) || !apiToken) {
    throw new AppError('failed-precondition', 'The remote camera relay is unavailable.');
  }
  const ttl = Math.max(60, Math.min(86_400, Math.ceil(Number.isFinite(ttlSeconds) ? ttlSeconds : 300)));
  const url = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;

  let payload: unknown;
  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ttl }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      throw new Error(`Cloudflare TURN HTTP ${response.status}`);
    }
    payload = await response.json();
  } catch {
    throw new AppError('failed-precondition', 'The remote camera relay is unavailable.');
  }

  const rawServers = (payload as { iceServers?: unknown } | null)?.iceServers;
  if (!Array.isArray(rawServers)) {
    throw new AppError('failed-precondition', 'The remote camera relay is unavailable.');
  }

  const servers: CameraIceServer[] = [];
  let hasTurnCredentials = false;
  for (const item of rawServers) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as { urls?: unknown; username?: unknown; credential?: unknown };
    const rawUrls = typeof entry.urls === 'string'
      ? [entry.urls]
      : Array.isArray(entry.urls)
        ? entry.urls.filter((u): u is string => typeof u === 'string')
        : [];
    const urls = rawUrls.map((u) => u.trim()).filter((u) => ICE_URL_PATTERN.test(u));
    if (urls.length === 0) continue;

    const server: CameraIceServer = { urls };
    if (typeof entry.username === 'string' && entry.username.trim()) {
      server.username = entry.username.trim();
    }
    if (typeof entry.credential === 'string' && entry.credential.trim()) {
      server.credential = entry.credential.trim();
    }
    if (server.username && server.credential && urls.some((u) => TURN_URL_PATTERN.test(u))) {
      hasTurnCredentials = true;
    }
    servers.push(server);
  }

  if (!hasTurnCredentials) {
    throw new AppError('failed-precondition', 'The remote camera relay is unavailable.');
  }
  return servers;
}
