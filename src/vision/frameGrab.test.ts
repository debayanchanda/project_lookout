import { describe, expect, it, vi } from 'vitest';
import type { PrivacyController } from '@/types/app';
import { FrameRingBuffer, grabFrame, PrivacyModeError } from './frameGrab';

function makeMockVideo(width = 1280, height = 720): HTMLVideoElement {
  return {
    videoWidth: width,
    videoHeight: height,
  } as unknown as HTMLVideoElement;
}

describe('frameGrab and FrameRingBuffer', () => {
  it('throws PrivacyModeError immediately when privacy mode is active', async () => {
    const privacy: PrivacyController = {
      active: () => true,
      untilMs: () => Date.now() + 60_000,
    };

    await expect(grabFrame(makeMockVideo(), { privacy })).rejects.toThrow(PrivacyModeError);
  });

  it('scales video to 512 px long side and computes base64 bytes accurately', async () => {
    const fakeBase64 = 'A'.repeat(4000); // 4000 * 3 / 4 = 3000 bytes
    const drawImage = vi.fn();

    const origCreateElement = document.createElement.bind(document);
    const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      if (tag === 'canvas') {
        const fakeCanvas = {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage }),
          toBlob: undefined,
          toDataURL: vi.fn(() => `data:image/jpeg;base64,${fakeBase64}`),
        };
        return fakeCanvas as unknown as HTMLCanvasElement;
      }
      return origCreateElement(tag);
    });

    try {
      const result = await grabFrame(makeMockVideo(1280, 720), { longSide: 512, quality: 0.7 });
      expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 512, 288);
      expect(result.base64).toBe(fakeBase64);
      expect(result.bytes).toBe(3000);
    } finally {
      spy.mockRestore();
    }
  });

  it('FrameRingBuffer keeps at most 3 frames spaced >= 1800 ms and clears on privacy mode', () => {
    let privacyOn = false;
    const privacy: PrivacyController = {
      active: () => privacyOn,
      untilMs: () => (privacyOn ? Date.now() + 60_000 : null),
    };

    const ring = new FrameRingBuffer({ maxFrames: 3, minIntervalMs: 1800, privacy });

    expect(ring.push({ base64: 'f1', bytes: 100, t: 0 })).toBe(true);
    expect(ring.push({ base64: 'f1b', bytes: 100, t: 900 })).toBe(false); // too soon
    expect(ring.push({ base64: 'f2', bytes: 100, t: 2000 })).toBe(true);
    expect(ring.push({ base64: 'f3', bytes: 100, t: 4000 })).toBe(true);
    expect(ring.push({ base64: 'f4', bytes: 100, t: 6000 })).toBe(true);

    expect(ring.getBase64Frames()).toEqual(['f2', 'f3', 'f4']);

    // Turning on privacy mode wipes buffer immediately on access
    privacyOn = true;
    expect(ring.getFrames()).toEqual([]);
    expect(ring.size()).toBe(0);

    // Even after privacy ends, previously captured frames stay cleared
    privacyOn = false;
    expect(ring.getFrames()).toEqual([]);
  });
});
