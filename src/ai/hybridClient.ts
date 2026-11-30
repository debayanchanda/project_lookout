/**
 * Firebase AI Logic hybrid client ports and resilient task runner (Spec §8.1, §8.4).
 *
 * All inference goes exclusively through `firebase/ai` (`getGenerativeModel`,
 * `InferenceMode`, `InferenceSource`). Never calls Chrome's `LanguageModel` directly.
 */
import {
  getGenerativeModel,
  InferenceMode,
  InferenceSource,
  type AI,
  type GenerativeModel,
  type InlineDataPart,
  type LanguageModelExpected,
  type Part,
  type TextPart,
} from 'firebase/ai';
import type { InferenceRoute } from '@contract/types';
import {
  systemClock,
  type AiTaskName,
  type AppConfig,
  type Clock,
} from '@/types/app';
import { prompts } from './prompts';
import { parseOutput, schemas, type TaskOutputMap } from './schemas';
import { imageBytesFromBase64 } from './telemetry';

export interface ModelGenerateOptions {
  signal: AbortSignal;
  includeImage?: boolean;
}

export interface ModelGenerateResult {
  text: string;
  source: 'on_device' | 'in_cloud';
}

export interface ModelPort {
  generate(
    task: AiTaskName,
    parts: Part[],
    opts: ModelGenerateOptions,
  ): Promise<ModelGenerateResult>;
  /** Optional hint used only to label route if `generate` fails before returning a source. */
  readonly defaultRoute?: 'on_device' | 'in_cloud';
}

export interface ModelPorts {
  onDevice: ModelPort;
  cloud: ModelPort;
  preferOnDevice: ModelPort;
}

export type TaskErrorCode = 'timeout' | 'unavailable' | 'invalid' | 'cancelled';

export interface TaskResult<T extends AiTaskName> {
  ok: boolean;
  value?: TaskOutputMap[T];
  rawText?: string;
  route: InferenceRoute;
  latencyMs: number;
  imageBytes: number;
  error?: TaskErrorCode;
}

export interface RunTaskOptions {
  timeoutMs?: number;
  clock?: Clock;
  includeImage?: boolean;
  fallbackRoute?: InferenceRoute;
  signal?: AbortSignal;
}

const RETRY_INSTRUCTION = 'Return only valid JSON matching the schema.';

export function textPart(text: string): TextPart {
  return { type: 'text', text };
}

export function inlineDataPart(mimeType: string, data: string): InlineDataPart {
  return { type: 'inlineData', inlineData: { mimeType, data } };
}

function hasInlineData(parts: Part[]): boolean {
  return parts.some((p) => 'inlineData' in p && Boolean(p.inlineData?.data));
}

function computeImageBytes(parts: Part[]): number {
  let total = 0;
  for (const part of parts) {
    if ('inlineData' in part && part.inlineData?.data) {
      total += imageBytesFromBase64(part.inlineData.data);
    }
  }
  return total;
}

function buildExpectedInputs(includeImage: boolean): LanguageModelExpected[] {
  return includeImage
    ? [{ type: 'text', languages: ['en'] }, { type: 'image' }]
    : [{ type: 'text', languages: ['en'] }];
}

function createPortForMode(
  aiInstance: AI | null,
  cfg: AppConfig,
  mode: InferenceMode,
): ModelPort {
  const defaultRoute: 'on_device' | 'in_cloud' =
    mode === InferenceMode.ONLY_IN_CLOUD ? 'in_cloud' : 'on_device';

  const modelCache = new Map<string, GenerativeModel>();
  const localRequests = new WeakMap<AbortSignal, Map<string, GenerativeModel>>();

  function getModel(task: AiTaskName, includeImage: boolean, signal: AbortSignal): GenerativeModel {
    if (!aiInstance) {
      throw new Error('Firebase AI instance is not configured');
    }

    const cacheKey = `${task}:${includeImage ? 'img' : 'txt'}`;
    // Firebase forwards request options to cloud only. Local sessions need their
    // own creation signal; never reuse a model tied to an earlier request.
    let cache = modelCache;
    if (mode !== InferenceMode.ONLY_IN_CLOUD) {
      cache = localRequests.get(signal) ?? new Map<string, GenerativeModel>();
      localRequests.set(signal, cache);
    }
    const existing = cache.get(cacheKey);
    if (existing) {
      return existing;
    }

    const systemText = prompts.system(task);
    const taskSchema = schemas[task];

    const onDeviceParams = {
      createOptions: {
        signal,
        expectedInputs: buildExpectedInputs(includeImage),
        expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
        initialPrompts: [
          {
            role: 'system' as const,
            content: [{ type: 'text' as const, value: systemText }],
          },
        ],
      },
      promptOptions: {
        responseConstraint: taskSchema.jsonSchema,
      },
    };

    const inCloudParams = {
      model: cfg.ai.cloudFastModel,
      systemInstruction: systemText,
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: taskSchema.firebase,
      },
    };

    let model: GenerativeModel;
    if (mode === InferenceMode.ONLY_ON_DEVICE) {
      model = getGenerativeModel(aiInstance, {
        mode: InferenceMode.ONLY_ON_DEVICE,
        onDeviceParams,
      });
    } else if (mode === InferenceMode.ONLY_IN_CLOUD) {
      model = getGenerativeModel(aiInstance, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams,
      });
    } else {
      model = getGenerativeModel(aiInstance, {
        mode: InferenceMode.PREFER_ON_DEVICE,
        onDeviceParams,
        inCloudParams,
      });
    }

    cache.set(cacheKey, model);
    return model;
  }

  return {
    defaultRoute,
    async generate(
      task: AiTaskName,
      parts: Part[],
      opts: ModelGenerateOptions,
    ): Promise<ModelGenerateResult> {
      if (opts.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const includeImage = opts.includeImage ?? hasInlineData(parts);
      const model = getModel(task, includeImage, opts.signal);

      const result = await model.generateContent(
        { contents: [{ role: 'user', parts }] },
        { signal: opts.signal },
      );

      const text = result.response.text();
      const rawSource = result.response.inferenceSource;
      const source: 'on_device' | 'in_cloud' =
        rawSource === InferenceSource.ON_DEVICE
          ? 'on_device'
          : rawSource === InferenceSource.IN_CLOUD
            ? 'in_cloud'
            : defaultRoute;

      return { text, source };
    },
  };
}

/**
 * Creates explicit Firebase AI Logic model ports for on-device, cloud,
 * and prefer-on-device routes.
 */
export function createModelPorts(
  aiInstance: AI | null,
  cfg: AppConfig,
): ModelPorts {
  return {
    onDevice: createPortForMode(aiInstance, cfg, InferenceMode.ONLY_ON_DEVICE),
    cloud: createPortForMode(aiInstance, cfg, InferenceMode.ONLY_IN_CLOUD),
    preferOnDevice: createPortForMode(
      aiInstance,
      cfg,
      InferenceMode.PREFER_ON_DEVICE,
    ),
  };
}

class TaskTimeoutError extends Error {
  constructor() {
    super('AI task timed out');
    this.name = 'TaskTimeoutError';
  }
}

/**
 * Executes a structured-output AI task on a `ModelPort` with:
 *  - `AbortController` + hard timeout (default 15,000 ms)
 *  - Base64 image byte accounting
 *  - Zod schema validation + exactly ONE retry on invalid JSON/schema
 *
 * Never throws; always returns a structured `TaskResult<T>`.
 */
export async function runTask<T extends AiTaskName>(
  port: ModelPort,
  task: T,
  parts: Part[],
  opts?: RunTaskOptions,
): Promise<TaskResult<T>> {
  const clock = opts?.clock ?? systemClock;
  const timeoutMs = opts?.timeoutMs ?? 15_000;
  const includeImage = opts?.includeImage ?? hasInlineData(parts);
  const imageBytes = computeImageBytes(parts);
  const start = clock.now();

  let lastRoute: InferenceRoute =
    opts?.fallbackRoute ?? port.defaultRoute ?? 'on_device';
  let lastRawText: string | undefined;

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (opts?.signal) {
    if (opts.signal.aborted) {
      return {
        ok: false,
        route: lastRoute,
        latencyMs: Math.max(0, Math.round(clock.now() - start)),
        imageBytes,
        error: 'cancelled',
      };
    }
    opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  let rejectAborted: () => void = () => {};
  const abortPromise = new Promise<never>((_, reject) => {
    rejectAborted = () => reject(timedOut
      ? new TaskTimeoutError()
      : new DOMException('Cancelled', 'AbortError'));
    controller.signal.addEventListener('abort', rejectAborted, { once: true });
  });
  const timerId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  abortPromise.catch(() => {});

  const callPort = (callParts: Part[]): Promise<ModelGenerateResult> => {
    if (controller.signal.aborted) return abortPromise;
    const p = port.generate(task, callParts, {
      signal: controller.signal,
      includeImage,
    });
    // Avoid unhandled rejection if the timeout wins the race and the port rejects later.
    p.catch(() => {});
    return Promise.race([p, abortPromise]);
  };

  try {
    // Attempt 1
    const first = await callPort(parts);
    lastRoute = first.source;
    lastRawText = first.text;

    const parsedFirst = parseOutput(task, first.text);
    if (parsedFirst.ok) {
      return {
        ok: true,
        value: parsedFirst.value,
        rawText: first.text,
        route: first.source,
        latencyMs: Math.max(0, Math.round(clock.now() - start)),
        imageBytes,
      };
    }

    // Attempt 2 (single retry with explicit JSON reminder)
    const retryParts: Part[] = [...parts, textPart(RETRY_INSTRUCTION)];
    const second = await callPort(retryParts);
    lastRoute = second.source;
    lastRawText = second.text;

    const parsedSecond = parseOutput(task, second.text);
    if (parsedSecond.ok) {
      return {
        ok: true,
        value: parsedSecond.value,
        rawText: second.text,
        route: second.source,
        latencyMs: Math.max(0, Math.round(clock.now() - start)),
        imageBytes,
      };
    }

    return {
      ok: false,
      rawText: second.text,
      route: second.source,
      latencyMs: Math.max(0, Math.round(clock.now() - start)),
      imageBytes,
      error: 'invalid',
    };
  } catch (err) {
    const isTimeout =
      timedOut ||
      err instanceof TaskTimeoutError ||
      (err instanceof Error && err.name === 'AbortError');

    return {
      ok: false,
      rawText: lastRawText,
      route: lastRoute,
      latencyMs: Math.max(0, Math.round(clock.now() - start)),
      imageBytes,
      error: timedOut ? 'timeout' : opts?.signal?.aborted ? 'cancelled' : isTimeout ? 'timeout' : 'unavailable',
    };
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    if (opts?.signal) {
      opts.signal.removeEventListener('abort', onExternalAbort);
    }
    controller.signal.removeEventListener('abort', rejectAborted);
    // Releases Chrome's request-scoped session, including on success.
    controller.abort();
  }
}
