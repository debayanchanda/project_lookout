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

interface CameraIceConfig {
  turnEnabled?: boolean;
  turnUrls?: string;
  turnSecret?: string;
}

interface CameraIceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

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
      urls.some((url) => !/^turns?:(?:[a-z\d.-]+|\[[a-f\d:]+\])(?::\d{1,5})?(?:\?transport=(?:udp|tcp))?$/i.test(url))) {
    throw new AppError('failed-precondition', 'The remote camera relay is unavailable.');
  }
  const username = `${Math.floor(expiresAt / 1000)}:${sessionId}:${endpoint}`;
  const credential = createHmac('sha1', config.turnSecret).update(username).digest('base64');
  servers.push({ urls, username, credential });
  return servers;
}
