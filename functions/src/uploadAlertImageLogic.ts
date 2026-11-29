import { AppError, assertSafeId } from './errors';
import { decodeAndValidateAlertJpeg } from './jpeg';
import { formatHomeDateKey, timestampToMillis } from './time';
import type { HomeDoc, MemberDoc } from './types';

export interface UploadAlertImageAuth {
  uid: string;
}

export interface UploadAlertImageInput {
  homeId?: unknown;
  alertId?: unknown;
  imageBase64?: unknown;
}

export interface UploadAlertImageResult {
  path: string;
  bytes: number;
  hasImage: true;
}

export interface UploadAlertImageDeps {
  getHome: (
    homeId: string,
  ) => Promise<Pick<HomeDoc, 'timezone' | 'settings' | 'privacyUntil'> | null>;
  getMemberRole: (homeId: string, uid: string) => Promise<MemberDoc['role'] | null>;
  alertExists: (homeId: string, alertId: string) => Promise<boolean>;
  savePrivateJpeg: (storagePath: string, buffer: Buffer) => Promise<void>;
  markAlertHasImageAndRecordUsage: (params: {
    homeId: string;
    alertId: string;
    dateKey: string;
    bytes: number;
  }) => Promise<void>;
  now: () => number;
}

/**
 * Trusted token-free alert image upload handler (§29.3):
 *  - Verifies caller is a hub or owner member of homeId.
 *  - Verifies alertImagesEnabled === true, !strictLocal, and privacy mode is NOT active.
 *  - Verifies alert exists under homes/{homeId}/alerts/{alertId}.
 *  - Validates actual JPEG magic bytes (FF D8 FF ... FF D9), size <= 100 KiB, dims <= 512 px.
 *  - Saves to Storage without any firebaseStorageDownloadTokens metadata.
 *  - Sets alerts/{alertId}.hasImage = true and increments usage/{yyyy-mm-dd}.cloudImageBytes.
 */
export async function uploadAlertImageCore(
  deps: UploadAlertImageDeps,
  auth: UploadAlertImageAuth | null,
  raw: UploadAlertImageInput | undefined,
): Promise<UploadAlertImageResult> {
  if (!auth) {
    throw new AppError('unauthenticated', 'Authentication required.');
  }

  const data = raw ?? {};
  const homeId = assertSafeId(data.homeId, 'homeId');
  const alertId = assertSafeId(data.alertId, 'alertId');

  const [home, role, hasAlert] = await Promise.all([
    deps.getHome(homeId),
    deps.getMemberRole(homeId, auth.uid),
    deps.alertExists(homeId, alertId),
  ]);

  if (!home) {
    throw new AppError('not-found', 'Home not found.');
  }

  if (role !== 'hub' && role !== 'owner') {
    throw new AppError(
      'permission-denied',
      'Only the Home Hub or home owner can upload alert images.',
    );
  }

  if (home.settings?.strictLocal) {
    throw new AppError('failed-precondition', 'Alert images are disabled in strict local mode.');
  }

  if (home.settings?.alertImagesEnabled !== true) {
    throw new AppError('failed-precondition', 'Alert images are disabled for this home.');
  }

  const nowMs = deps.now();
  const privacyUntilMs = timestampToMillis(home.privacyUntil);
  if (privacyUntilMs !== null && privacyUntilMs > nowMs) {
    throw new AppError(
      'failed-precondition',
      'Alert image upload is blocked while privacy mode is active.',
    );
  }

  if (!hasAlert) {
    throw new AppError('not-found', 'Alert not found.');
  }

  const validated = decodeAndValidateAlertJpeg(data.imageBase64);
  const storagePath = `homes/${homeId}/alerts/${alertId}.jpg`;

  await deps.savePrivateJpeg(storagePath, validated.buffer);

  const dateKey = formatHomeDateKey(nowMs, home.timezone);
  await deps.markAlertHasImageAndRecordUsage({
    homeId,
    alertId,
    dateKey,
    bytes: validated.bytes,
  });

  return {
    path: storagePath,
    bytes: validated.bytes,
    hasImage: true,
  };
}
