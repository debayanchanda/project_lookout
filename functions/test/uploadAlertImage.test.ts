import { describe, expect, it, vi } from 'vitest';
import { MAX_ALERT_IMAGE_BYTES } from '../src/jpeg';
import {
  uploadAlertImageCore,
  type UploadAlertImageDeps,
} from '../src/uploadAlertImageLogic';

function makeTs(ms: number) {
  return {
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1_000_000,
    toMillis: () => ms,
  };
}

/**
 * Builds a minimal valid JPEG with SOI (FF D8), APP0 (FF E0), SOF0 (FF C0) with exact
 * width/height dimensions, and EOI (FF D9).
 */
function buildSyntheticJpeg(width: number, height: number, extraPayloadBytes = 0): Buffer {
  const soiAndApp0 = Buffer.from([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0 len=4
  ]);

  const sof0 = Buffer.alloc(11);
  sof0[0] = 0xff;
  sof0[1] = 0xc0; // SOF0
  sof0.writeUInt16BE(9, 2); // length=9
  sof0[4] = 8; // precision
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 1; // components
  sof0[10] = 0x11;

  const filler = extraPayloadBytes > 0 ? Buffer.alloc(extraPayloadBytes, 0x00) : Buffer.alloc(0);
  const eoi = Buffer.from([0xff, 0xd9]);

  return Buffer.concat([soiAndApp0, sof0, filler, eoi]);
}

describe('uploadAlertImageCore (§29.3 private token-free JPEG uploader)', () => {
  const NOW = Date.UTC(2026, 10, 29, 10, 0, 0); // 2026-11-29 in UTC & Asia/Kolkata

  function makeDeps(overrides: Partial<UploadAlertImageDeps> = {}): UploadAlertImageDeps {
    return {
      getHome: vi.fn().mockResolvedValue({
        timezone: 'Asia/Kolkata',
        settings: {
          cloudFramesAllowed: true,
          alertImagesEnabled: true,
          strictLocal: false,
        },
        privacyUntil: null,
      }),
      getMemberRole: vi.fn().mockResolvedValue('hub'),
      alertExists: vi.fn().mockResolvedValue(true),
      savePrivateJpeg: vi.fn().mockResolvedValue(undefined),
      markAlertHasImageAndRecordUsage: vi.fn().mockResolvedValue(undefined),
      now: () => NOW,
      ...overrides,
    };
  }

  it('uploads a valid <= 100 KiB JPEG (<= 512px), marks hasImage=true, and increments daily usage', async () => {
    const deps = makeDeps();
    const jpeg = buildSyntheticJpeg(512, 288, 64);
    const dataUrl = `data:image/jpeg;base64,${jpeg.toString('base64')}`;

    const res = await uploadAlertImageCore(
      deps,
      { uid: 'hub-uid' },
      { homeId: 'home_1', alertId: 'alert_1', imageBase64: dataUrl },
    );

    expect(res).toEqual({
      path: 'homes/home_1/alerts/alert_1.jpg',
      bytes: jpeg.length,
      hasImage: true,
    });
    expect(deps.savePrivateJpeg).toHaveBeenCalledWith('homes/home_1/alerts/alert_1.jpg', jpeg);
    expect(deps.markAlertHasImageAndRecordUsage).toHaveBeenCalledWith({
      homeId: 'home_1',
      alertId: 'alert_1',
      dateKey: '2026-11-29',
      bytes: jpeg.length,
    });
  });

  it('allows owner role, rejects caregiver role and unauthenticated callers', async () => {
    const jpegB64 = buildSyntheticJpeg(320, 240).toString('base64');

    const ownerDeps = makeDeps({ getMemberRole: vi.fn().mockResolvedValue('owner') });
    await expect(
      uploadAlertImageCore(
        ownerDeps,
        { uid: 'owner-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: jpegB64 },
      ),
    ).resolves.toMatchObject({ hasImage: true });

    const cgDeps = makeDeps({ getMemberRole: vi.fn().mockResolvedValue('caregiver') });
    await expect(
      uploadAlertImageCore(
        cgDeps,
        { uid: 'cg-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: jpegB64 },
      ),
    ).rejects.toMatchObject({ code: 'permission-denied' });

    await expect(
      uploadAlertImageCore(
        ownerDeps,
        null,
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: jpegB64 },
      ),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('blocks upload when alertImagesEnabled is false, strictLocal is true, or privacy mode is active', async () => {
    const jpegB64 = buildSyntheticJpeg(320, 240).toString('base64');

    const disabledDeps = makeDeps({
      getHome: vi.fn().mockResolvedValue({
        timezone: 'UTC',
        settings: { cloudFramesAllowed: true, alertImagesEnabled: false, strictLocal: false },
        privacyUntil: null,
      }),
    });
    await expect(
      uploadAlertImageCore(
        disabledDeps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: jpegB64 },
      ),
    ).rejects.toMatchObject({ code: 'failed-precondition' });

    const strictDeps = makeDeps({
      getHome: vi.fn().mockResolvedValue({
        timezone: 'UTC',
        settings: { cloudFramesAllowed: false, alertImagesEnabled: true, strictLocal: true },
        privacyUntil: null,
      }),
    });
    await expect(
      uploadAlertImageCore(
        strictDeps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: jpegB64 },
      ),
    ).rejects.toMatchObject({ code: 'failed-precondition' });

    const privacyActiveDeps = makeDeps({
      getHome: vi.fn().mockResolvedValue({
        timezone: 'UTC',
        settings: { cloudFramesAllowed: true, alertImagesEnabled: true, strictLocal: false },
        privacyUntil: makeTs(NOW + 10 * 60_000),
      }),
    });
    await expect(
      uploadAlertImageCore(
        privacyActiveDeps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: jpegB64 },
      ),
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(privacyActiveDeps.savePrivateJpeg).not.toHaveBeenCalled();

    // Expired privacy mode must allow upload again
    const privacyExpiredDeps = makeDeps({
      getHome: vi.fn().mockResolvedValue({
        timezone: 'UTC',
        settings: { cloudFramesAllowed: true, alertImagesEnabled: true, strictLocal: false },
        privacyUntil: makeTs(NOW - 1000),
      }),
    });
    await expect(
      uploadAlertImageCore(
        privacyExpiredDeps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: jpegB64 },
      ),
    ).resolves.toMatchObject({ hasImage: true });
  });

  it('rejects missing alerts, non-JPEG payloads, oversized (>100 KiB) JPEGs, >512px JPEGs, and path traversal IDs', async () => {
    const validB64 = buildSyntheticJpeg(256, 256).toString('base64');

    const missingAlertDeps = makeDeps({ alertExists: vi.fn().mockResolvedValue(false) });
    await expect(
      uploadAlertImageCore(
        missingAlertDeps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: 'missing', imageBase64: validB64 },
      ),
    ).rejects.toMatchObject({ code: 'not-found' });

    const deps = makeDeps();

    // PNG header instead of JPEG
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await expect(
      uploadAlertImageCore(
        deps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: pngBytes.toString('base64') },
      ),
    ).rejects.toMatchObject({ code: 'invalid-argument' });

    // Truncated JPEG missing EOI FF D9
    const truncated = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x12, 0x34]);
    await expect(
      uploadAlertImageCore(
        deps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: truncated.toString('base64') },
      ),
    ).rejects.toMatchObject({ code: 'invalid-argument' });

    // Oversized > 100 KiB
    const oversized = buildSyntheticJpeg(320, 240, MAX_ALERT_IMAGE_BYTES);
    await expect(
      uploadAlertImageCore(
        deps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: oversized.toString('base64') },
      ),
    ).rejects.toMatchObject({ code: 'invalid-argument' });

    // Dimensions > 512px
    const tooWide = buildSyntheticJpeg(1024, 512);
    await expect(
      uploadAlertImageCore(
        deps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: 'alert_1', imageBase64: tooWide.toString('base64') },
      ),
    ).rejects.toMatchObject({ code: 'invalid-argument' });

    // Path traversal ID
    await expect(
      uploadAlertImageCore(
        deps,
        { uid: 'hub-1' },
        { homeId: 'home_1', alertId: '../other', imageBase64: validB64 },
      ),
    ).rejects.toMatchObject({ code: 'invalid-argument' });

    expect(deps.savePrivateJpeg).not.toHaveBeenCalled();
  });
});
