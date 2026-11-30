import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AI } from 'firebase/ai';

const { getGenerativeModelMock } = vi.hoisted(() => ({
  getGenerativeModelMock: vi.fn(),
}));

vi.mock('firebase/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/ai')>();
  return {
    ...actual,
    getGenerativeModel: getGenerativeModelMock,
  };
});

import {
  getAvailability,
  getDetailedAvailability,
  prepareOnDeviceModel,
  watchAvailability,
} from './availability';

type GlobalWithLM = typeof globalThis & {
  LanguageModel?: {
    availability?: (opts?: { expectedInputs?: Array<{ type: string; languages?: string[] }> }) => Promise<unknown>;
  };
};

describe('availability (Review Focus #2)', () => {
  const g = globalThis as GlobalWithLM;
  let originalLM: GlobalWithLM['LanguageModel'];

  beforeEach(() => {
    originalLM = g.LanguageModel;
    delete g.LanguageModel;
    getGenerativeModelMock.mockReset();
  });

  afterEach(() => {
    if (originalLM === undefined) {
      delete g.LanguageModel;
    } else {
      g.LanguageModel = originalLM;
    }
    vi.useRealTimers();
  });

  it('returns unavailable when LanguageModel is missing without throwing', async () => {
    expect(await getAvailability()).toEqual({
      text: 'unavailable',
      image: 'unavailable',
    });
    expect(await getDetailedAvailability()).toEqual({
      text: 'unavailable',
      image: 'unavailable',
    });
  });

  it('maps available/readily -> ready and downloadable/downloading/after-download -> downloading', async () => {
    type AvailOpts = { expectedInputs?: Array<{ type: string; languages?: string[] }> };
    g.LanguageModel = {
      availability: vi.fn(async (opts?: AvailOpts) => {
        const hasImage = opts?.expectedInputs?.some((i) => i.type === 'image');
        return hasImage ? 'downloadable' : 'available';
      }),
    };

    expect(await getDetailedAvailability()).toEqual({
      text: 'available',
      image: 'downloadable',
    });
    expect(await getAvailability()).toEqual({
      text: 'ready',
      image: 'downloading',
    });

    // Legacy Chrome strings: readily / after-download
    g.LanguageModel = {
      availability: vi.fn(async (opts?: AvailOpts) => {
        const hasImage = opts?.expectedInputs?.some((i) => i.type === 'image');
        return hasImage ? 'after-download' : 'readily';
      }),
    };
    expect(await getAvailability()).toEqual({
      text: 'ready',
      image: 'downloading',
    });

    // Downloading state
    g.LanguageModel = {
      availability: vi.fn(async () => 'downloading'),
    };
    expect(await getAvailability()).toEqual({
      text: 'downloading',
      image: 'downloading',
    });
  });

  it('returns unavailable if LanguageModel.availability rejects or throws', async () => {
    g.LanguageModel = {
      availability: vi.fn(async () => {
        throw new Error('Model evicted due to low disk');
      }),
    };
    expect(await getAvailability()).toEqual({
      text: 'unavailable',
      image: 'unavailable',
    });
  });

  it('watchAvailability flips ready -> unavailable mid-session without throwing', async () => {
    vi.useFakeTimers();

    let state: string = 'available';
    g.LanguageModel = {
      availability: vi.fn(async () => state),
    };

    const seen: Array<{ text: string; image: string }> = [];
    const stop = watchAvailability((a) => {
      seen.push(a);
    }, 600_000);

    // Flush initial async check
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([{ text: 'ready', image: 'ready' }]);

    // Model disappears mid-session (e.g., evicted / API gone)
    delete g.LanguageModel;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(seen).toEqual([
      { text: 'ready', image: 'ready' },
      { text: 'unavailable', image: 'unavailable' },
    ]);

    // Model becomes downloading, then ready again
    state = 'downloading';
    g.LanguageModel = { availability: vi.fn(async () => state) };
    await vi.advanceTimersByTimeAsync(600_000);
    expect(seen[2]).toEqual({ text: 'downloading', image: 'downloading' });

    stop();
    await vi.advanceTimersByTimeAsync(1_200_000);
    expect(seen).toHaveLength(3);
  });

  it('prepareOnDeviceModel initializes multimodal via Firebase AI Logic and falls back to text-only', async () => {
    const fakeAi = {} as AI;
    const onProgress = vi.fn();

    // Case 1: multimodal succeeds
    const initMultimodal = vi.fn(async (cb?: (p: number) => void) => {
      cb?.(0.5);
      cb?.(1);
    });
    getGenerativeModelMock.mockReturnValueOnce({
      initializeDeviceModel: initMultimodal,
    });
    g.LanguageModel = { availability: vi.fn(async () => 'available') };

    const res1 = await prepareOnDeviceModel(fakeAi, onProgress);
    expect(getGenerativeModelMock).toHaveBeenCalledTimes(1);
    expect(initMultimodal).toHaveBeenCalledWith(onProgress);
    expect(onProgress).toHaveBeenCalledWith(0.5);
    expect(onProgress).toHaveBeenCalledWith(1);
    expect(res1).toEqual({ text: 'ready', image: 'ready' });

    // Case 2: multimodal throws, falls back to text-only
    getGenerativeModelMock.mockReset();
    const initFail = vi.fn(async () => {
      throw new Error('Image input unsupported');
    });
    const initText = vi.fn(async () => undefined);
    getGenerativeModelMock
      .mockReturnValueOnce({ initializeDeviceModel: initFail })
      .mockReturnValueOnce({ initializeDeviceModel: initText });

    g.LanguageModel = {
      availability: vi.fn(
        async (opts?: { expectedInputs?: Array<{ type: string; languages?: string[] }> }) => {
          const hasImage = opts?.expectedInputs?.some((i) => i.type === 'image');
          return hasImage ? 'unavailable' : 'available';
        },
      ),
    };

    const res2 = await prepareOnDeviceModel(fakeAi, onProgress);
    expect(getGenerativeModelMock).toHaveBeenCalledTimes(2);
    expect(initText).toHaveBeenCalledWith(onProgress);
    expect(res2).toEqual({ text: 'ready', image: 'unavailable' });

    // Case 3: null AI instance returns availability without throwing
    const res3 = await prepareOnDeviceModel(null);
    expect(res3).toEqual({ text: 'ready', image: 'unavailable' });
  });
});
