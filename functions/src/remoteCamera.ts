import { createHash } from 'node:crypto';
import {
  getFirestore,
  Timestamp,
  type DocumentReference,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { onCall } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import {
  CALLABLE_OPTS,
  extractAuthContext,
  HUB_OFFLINE_THRESHOLD_MS,
  mapToHttpsError,
  readSecretSafely,
  type AuthContext,
} from './config';
import { AppError, assertSafeId, SAFE_ID_PATTERN } from './errors';
import { checkAndConsumeRateLimit } from './rateLimit';
import {
  authorizeCameraHub,
  authorizeCameraViewer,
  CAMERA_VIEW_SESSION_MS,
  fetchCloudflareIceServers,
  makeCameraIceServers,
  type CameraViewAccess,
  type CameraViewSession,
} from './remoteCameraLogic';
import type { HomeDoc, MemberDoc } from './types';

const turnEnabled = process.env.ENABLE_REMOTE_CAMERA_TURN === 'true';
const cloudflareTurnKeyId = process.env.CLOUDFLARE_TURN_KEY_ID?.trim() ?? '';
const useCloudflareTurn = turnEnabled && cloudflareTurnKeyId.length > 0;
const turnSecret = turnEnabled && !useCloudflareTurn ? defineSecret('REMOTE_CAMERA_TURN_SECRET') : undefined;
const cloudflareTurnApiToken = useCloudflareTurn ? defineSecret('CLOUDFLARE_TURN_API_TOKEN') : undefined;
const callableOptions = {
  ...CALLABLE_OPTS,
  secrets: [turnSecret, cloudflareTurnApiToken].filter(
    (s): s is ReturnType<typeof defineSecret> => Boolean(s),
  ),
};

function requireUid(auth: AuthContext | null): string {
  if (!auth) throw new AppError('unauthenticated', 'Sign in to view a camera.');
  return auth.uid;
}

async function reserveRequest(
  db: Firestore,
  uid: string,
  endpoint: 'viewer' | 'hub',
): Promise<void> {
  const uidHash = createHash('sha256').update(uid).digest('hex');
  const limit = await checkAndConsumeRateLimit(db, `cameraView_${endpoint}_${uidHash}`, {
    maxAttempts: endpoint === 'viewer' ? 12 : 30,
    windowMs: 60_000,
  });
  if (!limit.allowed) throw new AppError('resource-exhausted', 'Too many camera requests. Try again in a minute.');
}

async function loadCameraAccess(
  tx: Transaction,
  home: DocumentReference,
  viewerUid: string,
  cameraId: string,
): Promise<CameraViewAccess> {
  const [homeSnap, settings, camera, viewer, hubSnap] = await Promise.all([
    tx.get(home),
    tx.get(home.collection('cameraAccess').doc('settings')),
    tx.get(home.collection('cameras').doc(cameraId)),
    tx.get(home.collection('members').doc(viewerUid)),
    tx.get(home.collection('hubStatus').doc('current')),
  ]);
  const hub = hubSnap.data() as CameraViewAccess['hub'];
  const hubMember = typeof hub?.hubUid === 'string' && SAFE_ID_PATTERN.test(hub.hubUid)
    ? await tx.get(home.collection('members').doc(hub.hubUid))
    : undefined;

  return {
    home: (homeSnap.data() as HomeDoc | undefined) ?? null,
    remoteEnabled: settings.get('remoteEnabled') === true,
    cameraExists: camera.exists,
    viewerRole: (viewer.data() as MemberDoc | undefined)?.role,
    hub,
    hubRole: (hubMember?.data() as MemberDoc | undefined)?.role,
  };
}

async function resolveIceServers(sessionId: string, endpoint: 'viewer' | 'hub', expiresAt: number) {
  if (useCloudflareTurn) {
    return fetchCloudflareIceServers(
      {
        keyId: cloudflareTurnKeyId,
        apiToken: readSecretSafely(cloudflareTurnApiToken, 'CLOUDFLARE_TURN_API_TOKEN'),
      },
      (expiresAt - Date.now()) / 1000,
    );
  }
  return makeCameraIceServers({
    turnEnabled,
    turnUrls: process.env.REMOTE_CAMERA_TURN_URLS,
    turnSecret: readSecretSafely(turnSecret, 'REMOTE_CAMERA_TURN_SECRET'),
  }, sessionId, endpoint, expiresAt);
}

export const openRemoteCameraView = onCall<{ homeId?: unknown; cameraId?: unknown }>(
  callableOptions,
  async (request) => {
    try {
      const viewerUid = requireUid(extractAuthContext(request));
      const homeId = assertSafeId(request.data?.homeId, 'homeId');
      const cameraId = assertSafeId(request.data?.cameraId, 'cameraId');
      if (cameraId.length > 64) throw new AppError('invalid-argument', 'Invalid cameraId.');

      const db = getFirestore();
      await reserveRequest(db, viewerUid, 'viewer');
      const home = db.collection('homes').doc(homeId);
      const session = home.collection('cameraViews').doc();

      const { expiresAt } = await db.runTransaction(async (tx) => {
        const access = await loadCameraAccess(tx, home, viewerUid, cameraId);
        const now = Date.now();
        const hub = authorizeCameraViewer(access, now, HUB_OFFLINE_THRESHOLD_MS);
        const expiresAtMs = now + CAMERA_VIEW_SESSION_MS;
        tx.create(session, {
          viewerUid,
          cameraId,
          ...hub,
          expiresAt: Timestamp.fromMillis(expiresAtMs),
          closed: false,
        });
        return { expiresAt: expiresAtMs };
      });

      try {
        const servers = await resolveIceServers(session.id, 'viewer', expiresAt);
        return { sessionId: session.id, expiresAt, iceServers: servers };
      } catch (error) {
        await session.update({ closed: true }).catch(() => {});
        throw error;
      }
    } catch (error) {
      throw mapToHttpsError(error);
    }
  },
);

export const getRemoteCameraIce = onCall<{ homeId?: unknown; sessionId?: unknown }>(
  callableOptions,
  async (request) => {
    try {
      const hubUid = requireUid(extractAuthContext(request));
      const homeId = assertSafeId(request.data?.homeId, 'homeId');
      const sessionId = assertSafeId(request.data?.sessionId, 'sessionId');

      const db = getFirestore();
      await reserveRequest(db, hubUid, 'hub');
      const home = db.collection('homes').doc(homeId);
      const ref = home.collection('cameraViews').doc(sessionId);

      const expiresAt = await db.runTransaction(async (tx) => {
        const view = (await tx.get(ref)).data() as CameraViewSession | undefined;
        if (!view || view.hubUid !== hubUid) {
          throw new AppError('permission-denied', 'This Hub cannot serve the requested view.');
        }
        const access = await loadCameraAccess(tx, home, view.viewerUid, view.cameraId);
        return authorizeCameraHub(access, view, hubUid, Date.now(), HUB_OFFLINE_THRESHOLD_MS);
      });

      return { expiresAt, iceServers: await resolveIceServers(sessionId, 'hub', expiresAt) };
    } catch (error) {
      throw mapToHttpsError(error);
    }
  },
);
