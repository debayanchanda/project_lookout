/**
 * On-device AI availability checks and model preparation (Spec §8.2, Review Focus #2).
 *
 * Rules:
 *  - Chrome's `LanguageModel.availability()` is used ONLY for readiness checks.
 *  - Model download / initialization goes through Firebase AI Logic
 *    (`getGenerativeModel` + `initializeDeviceModel`), never direct `LanguageModel.create()`.
 *  - Availability helpers NEVER throw, even if Chrome AI disappears mid-session.
 */
import {
  getGenerativeModel,
  InferenceMode,
  type AI,
  type LanguageModelExpected,
} from 'firebase/ai';
import type { AiReadiness } from '@contract/types';
import type { Availability } from '@/types/app';

export type RawAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable';

export interface DetailedAvailability {
  text: RawAvailability;
  image: RawAvailability;
}

interface GlobalLanguageModel {
  availability?: (options?: {
    expectedInputs?: LanguageModelExpected[];
    expectedOutputs?: LanguageModelExpected[];
  }) => Promise<unknown>;
}

const TEXT_EXPECTED_INPUTS: LanguageModelExpected[] = [
  { type: 'text', languages: ['en'] },
];

const IMAGE_EXPECTED_INPUTS: LanguageModelExpected[] = [
  { type: 'text', languages: ['en'] },
  { type: 'image' },
];

const TEXT_EXPECTED_OUTPUTS: LanguageModelExpected[] = [
  { type: 'text', languages: ['en'] },
];

export function getGlobalLanguageModel(): GlobalLanguageModel | undefined {
  const g = globalThis as unknown as { LanguageModel?: GlobalLanguageModel };
  return g.LanguageModel;
}

function normalizeRawAvailability(value: unknown): RawAvailability {
  if (typeof value !== 'string') return 'unavailable';
  switch (value.toLowerCase()) {
    case 'available':
    case 'readily':
      return 'available';
    case 'downloadable':
    case 'after-download':
      return 'downloadable';
    case 'downloading':
      return 'downloading';
    default:
      return 'unavailable';
  }
}

function toAiReadiness(raw: RawAvailability): AiReadiness {
  switch (raw) {
    case 'available':
      return 'ready';
    case 'downloadable':
    case 'downloading':
      return 'downloading';
    case 'unavailable':
    default:
      return 'unavailable';
  }
}

async function safeCheck(
  lm: GlobalLanguageModel,
  expectedInputs: LanguageModelExpected[],
): Promise<RawAvailability> {
  if (typeof lm.availability !== 'function') {
    return 'unavailable';
  }
  try {
    const raw = await lm.availability({ expectedInputs, expectedOutputs: TEXT_EXPECTED_OUTPUTS });
    return normalizeRawAvailability(raw);
  } catch {
    return 'unavailable';
  }
}

/**
 * Checks Chrome Prompt API availability for English text and multimodal image inputs.
 * Never throws.
 */
export async function getDetailedAvailability(): Promise<DetailedAvailability> {
  const lm = getGlobalLanguageModel();
  if (!lm || typeof lm.availability !== 'function') {
    return { text: 'unavailable', image: 'unavailable' };
  }

  const [text, image] = await Promise.all([
    safeCheck(lm, TEXT_EXPECTED_INPUTS),
    safeCheck(lm, IMAGE_EXPECTED_INPUTS),
  ]);

  return { text, image };
}

/**
 * Returns contract-level `Availability` (`ready | downloading | unavailable`)
 * for text and image on-device capabilities. Never throws.
 */
export async function getAvailability(): Promise<Availability> {
  try {
    const detailed = await getDetailedAvailability();
    return {
      text: toAiReadiness(detailed.text),
      image: toAiReadiness(detailed.image),
    };
  } catch {
    return { text: 'unavailable', image: 'unavailable' };
  }
}

/**
 * Polls on-device availability immediately and every `everyMs` (default 10 min).
 * Safely catches any errors and never throws. Returns a cleanup function.
 */
export function watchAvailability(
  cb: (a: Availability) => void,
  everyMs = 600_000,
): () => void {
  let stopped = false;

  const poll = async () => {
    const avail = await getAvailability();
    if (stopped) return;
    try {
      cb(avail);
    } catch {
      // Never propagate subscriber errors to the polling loop.
    }
  };

  void poll();

  const intervalId = setInterval(() => {
    if (!stopped) {
      void poll();
    }
  }, everyMs);

  return () => {
    stopped = true;
    clearInterval(intervalId);
  };
}

/**
 * Triggers on-device model initialization / download via Firebase AI Logic.
 * Must be called from a user gesture when a download is needed.
 * Tries multimodal (text + image) first and falls back to text-only if unavailable.
 * Returns the updated `Availability`. Never throws.
 */
export async function prepareOnDeviceModel(
  aiInstance: AI | null,
  onProgress?: (p: number) => void,
): Promise<Availability> {
  if (!aiInstance) {
    return getAvailability();
  }

  try {
    const multimodalModel = getGenerativeModel(aiInstance, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: {
        createOptions: {
          expectedInputs: IMAGE_EXPECTED_INPUTS,
          expectedOutputs: TEXT_EXPECTED_OUTPUTS,
        },
      },
    });
    await multimodalModel.initializeDeviceModel(onProgress);
  } catch {
    // Fall back to text-only on-device model if multimodal is not supported.
    try {
      const textOnlyModel = getGenerativeModel(aiInstance, {
        mode: InferenceMode.ONLY_ON_DEVICE,
        onDeviceParams: {
          createOptions: {
            expectedInputs: TEXT_EXPECTED_INPUTS,
            expectedOutputs: TEXT_EXPECTED_OUTPUTS,
          },
        },
      });
      await textOnlyModel.initializeDeviceModel(onProgress);
    } catch {
      // Swallowed intentionally; updated availability below reports true state.
    }
  }

  return getAvailability();
}
