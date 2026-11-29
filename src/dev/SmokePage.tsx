/**
 * Dev-only `/dev/smoke` diagnostics page verifying Firebase AI Logic hybrid
 * inference, multimodal structured outputs, concurrency, WebRTC + canvas
 * capture, and on-device model availability/download (Spec §20, Task 1).
 *
 * All AI inference runs exclusively through `firebase/ai` (`getGenerativeModel`).
 */
import { useEffect, useRef, useState } from 'react';
import {
  getGenerativeModel,
  InferenceMode,
  type Part,
} from 'firebase/ai';
import {
  getDetailedAvailability,
  prepareOnDeviceModel,
  type DetailedAvailability,
} from '@/ai/availability';
import { inlineDataPart, textPart } from '@/ai/hybridClient';
import { prompts } from '@/ai/prompts';
import { parseOutput, schemas } from '@/ai/schemas';
import { imageBytesFromBase64 } from '@/ai/telemetry';
import { CONFIG_DEFAULTS } from '@/data/config';
import { ai, firebaseStatus } from '@/data/firebase';
import { openWebRtcSource } from '@/vision/source';

type DiagnosticKey =
  | 'availability'
  | 'onDeviceText'
  | 'onDeviceImage'
  | 'cloudImage'
  | 'concurrency'
  | 'webrtc';

interface DiagnosticState {
  running: boolean;
  result: unknown;
}

const SAMPLE_IMAGE_URL = '/demos/sample.jpg';
const DEFAULT_WEBRTC_URL = 'http://localhost:1984/api/webrtc?src=living_room';

function formatError(err: unknown): { name: string; message: string } {
  if (err instanceof Error) {
    return { name: err.name, message: err.message };
  }
  return { name: 'Error', message: String(err) };
}

async function fetchSampleJpegBase64(
  url: string = SAMPLE_IMAGE_URL,
): Promise<{ base64: string; bytes: number }> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url} (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to decode sample image blob'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return { base64, bytes: imageBytesFromBase64(base64) };
}

function waitForVideoDimensions(
  video: HTMLVideoElement,
  timeoutMs = 6000,
): Promise<{ width: number; height: number }> {
  if (video.videoWidth > 0 && video.videoHeight > 0) {
    return Promise.resolve({ width: video.videoWidth, height: video.videoHeight });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (ok: boolean, reason?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poller);
      video.removeEventListener('loadeddata', check);
      video.removeEventListener('playing', check);
      if (ok) {
        resolve({ width: video.videoWidth, height: video.videoHeight });
      } else {
        reject(new Error(reason ?? 'Timed out waiting for WebRTC video frames'));
      }
    };
    const check = () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        finish(true);
      }
    };
    video.addEventListener('loadeddata', check);
    video.addEventListener('playing', check);
    const poller = setInterval(check, 150);
    const timer = setTimeout(() => finish(false), timeoutMs);
  });
}

function captureCanvasToBlob(
  video: HTMLVideoElement,
): Promise<{ ok: true; width: number; height: number; bytes: number; mimeType: string } | { ok: false; tainted: boolean; error: string }> {
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  const scale = Math.max(srcW, srcH) > 512 ? 512 / Math.max(srcW, srcH) : 1;
  const width = Math.max(1, Math.round(srcW * scale));
  const height = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return Promise.resolve({
      ok: false,
      tainted: false,
      error: '2D canvas context unavailable',
    });
  }

  try {
    ctx.drawImage(video, 0, 0, width, height);
  } catch (err) {
    const info = formatError(err);
    return Promise.resolve({
      ok: false,
      tainted: info.name === 'SecurityError',
      error: `${info.name}: ${info.message}`,
    });
  }

  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (blob) => {
          canvas.width = 0;
          canvas.height = 0;
          if (!blob) {
            resolve({
              ok: false,
              tainted: false,
              error: 'canvas.toBlob returned null',
            });
            return;
          }
          resolve({
            ok: true,
            width,
            height,
            bytes: blob.size,
            mimeType: blob.type || 'image/jpeg',
          });
        },
        'image/jpeg',
        0.7,
      );
    } catch (err) {
      canvas.width = 0;
      canvas.height = 0;
      const info = formatError(err);
      resolve({
        ok: false,
        tainted:
          info.name === 'SecurityError' ||
          /taint|cross-origin|cors/i.test(info.message),
        error: `${info.name}: ${info.message}`,
      });
    }
  });
}

function ResultBlock({ state }: { state: DiagnosticState }) {
  if (state.running) {
    return (
      <pre className="mt-3 rounded-lg border border-border-warm bg-surface-muted p-3 font-mono text-xs text-ink-muted">
        Running check…
      </pre>
    );
  }
  if (state.result === null) {
    return (
      <pre className="mt-3 rounded-lg border border-dashed border-border-warm bg-canvas p-3 font-mono text-xs text-ink-muted">
        Not run yet.
      </pre>
    );
  }
  return (
    <pre
      className="mt-3 max-h-72 overflow-auto rounded-lg border border-border-warm bg-stage p-3 font-mono text-xs text-slate-100"
      aria-live="polite"
    >
      {JSON.stringify(state.result, null, 2)}
    </pre>
  );
}

export function SmokePage() {
  const [webrtcUrl, setWebrtcUrl] = useState(DEFAULT_WEBRTC_URL);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [preparingModel, setPreparingModel] = useState(false);
  const [streamActive, setStreamActive] = useState(false);

  const [checks, setChecks] = useState<Record<DiagnosticKey, DiagnosticState>>({
    availability: { running: false, result: null },
    onDeviceText: { running: false, result: null },
    onDeviceImage: { running: false, result: null },
    cloudImage: { running: false, result: null },
    concurrency: { running: false, result: null },
    webrtc: { running: false, result: null },
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const webrtcStopRef = useRef<(() => void) | null>(null);

  const setCheck = (key: DiagnosticKey, next: DiagnosticState) => {
    setChecks((prev) => ({ ...prev, [key]: next }));
  };

  useEffect(() => {
    void runAvailabilityCheck();
    return () => {
      webrtcStopRef.current?.();
      webrtcStopRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // (f) Detailed on-device availability
  async function runAvailabilityCheck() {
    setCheck('availability', { running: true, result: null });
    const start = performance.now();
    try {
      const detailed: DetailedAvailability = await getDetailedAvailability();
      setCheck('availability', {
        running: false,
        result: {
          ok: true,
          detailed,
          firebaseStatus,
          latencyMs: Math.round(performance.now() - start),
          at: new Date().toISOString(),
        },
      });
    } catch (err) {
      setCheck('availability', {
        running: false,
        result: {
          ok: false,
          error: formatError(err),
          latencyMs: Math.round(performance.now() - start),
        },
      });
    }
  }

  // (f) Prepare on-device AI with progress
  async function runPrepareOnDeviceModel() {
    setPreparingModel(true);
    setDownloadProgress(0);
    const start = performance.now();
    try {
      const updated = await prepareOnDeviceModel(ai, (progress) => {
        const pct = progress <= 1 ? Math.round(progress * 100) : Math.round(progress);
        setDownloadProgress(Math.max(0, Math.min(100, pct)));
      });
      const detailed = await getDetailedAvailability();
      setDownloadProgress(100);
      setCheck('availability', {
        running: false,
        result: {
          ok: true,
          prepared: true,
          readiness: updated,
          detailed,
          latencyMs: Math.round(performance.now() - start),
        },
      });
    } catch (err) {
      setCheck('availability', {
        running: false,
        result: {
          ok: false,
          prepared: false,
          error: formatError(err),
          latencyMs: Math.round(performance.now() - start),
        },
      });
    } finally {
      setPreparingModel(false);
    }
  }

  // (a) ONLY_ON_DEVICE text "Say OK" + inferenceSource
  async function runOnDeviceTextCheck() {
    setCheck('onDeviceText', { running: true, result: null });
    const start = performance.now();
    if (!ai) {
      setCheck('onDeviceText', {
        running: false,
        result: { ok: false, error: 'Firebase AI instance is not configured (.env missing).' },
      });
      return;
    }

    try {
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_ON_DEVICE,
        onDeviceParams: {
          createOptions: {
            expectedInputs: [{ type: 'text', languages: ['en'] }],
            expectedOutputs: [{ type: 'text', languages: ['en'] }],
          },
        },
      });

      const res = await model.generateContent('Say OK');
      const text = res.response.text();
      setCheck('onDeviceText', {
        running: false,
        result: {
          ok: true,
          prompt: 'Say OK',
          text,
          inferenceSource: res.response.inferenceSource ?? null,
          latencyMs: Math.round(performance.now() - start),
        },
      });
    } catch (err) {
      setCheck('onDeviceText', {
        running: false,
        result: {
          ok: false,
          error: formatError(err),
          latencyMs: Math.round(performance.now() - start),
        },
      });
    }
  }

  // (b) On-device JPEG (/demos/sample.jpg) + fallCheck structured enum schema
  async function runOnDeviceImageCheck() {
    setCheck('onDeviceImage', { running: true, result: null });
    const start = performance.now();
    if (!ai) {
      setCheck('onDeviceImage', {
        running: false,
        result: { ok: false, error: 'Firebase AI instance is not configured (.env missing).' },
      });
      return;
    }

    try {
      const { base64, bytes } = await fetchSampleJpegBase64(SAMPLE_IMAGE_URL);
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_ON_DEVICE,
        onDeviceParams: {
          createOptions: {
            expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }],
            expectedOutputs: [{ type: 'text', languages: ['en'] }],
            initialPrompts: [
              {
                role: 'system',
                content: [{ type: 'text', value: prompts.system('fallCheck') }],
              },
            ],
          },
          promptOptions: {
            responseConstraint: schemas.fallCheck.jsonSchema,
          },
        },
      });

      const parts: Part[] = [
        textPart(prompts.user.fallCheck('pose: torso 78° from vertical, hips low for 3.5 s, zone: living room')),
        inlineDataPart('image/jpeg', base64),
      ];

      const res = await model.generateContent({ contents: [{ role: 'user', parts }] });
      const rawText = res.response.text();
      const parsed = parseOutput('fallCheck', rawText);

      setCheck('onDeviceImage', {
        running: false,
        result: {
          ok: parsed.ok,
          sampleUrl: SAMPLE_IMAGE_URL,
          imageBytes: bytes,
          inferenceSource: res.response.inferenceSource ?? null,
          latencyMs: Math.round(performance.now() - start),
          rawText,
          parsed,
        },
      });
    } catch (err) {
      setCheck('onDeviceImage', {
        running: false,
        result: {
          ok: false,
          sampleUrl: SAMPLE_IMAGE_URL,
          error: formatError(err),
          latencyMs: Math.round(performance.now() - start),
        },
      });
    }
  }

  // (c) ONLY_IN_CLOUD same JPEG + structured enum schema
  async function runCloudImageCheck() {
    setCheck('cloudImage', { running: true, result: null });
    const start = performance.now();
    if (!ai) {
      setCheck('cloudImage', {
        running: false,
        result: { ok: false, error: 'Firebase AI instance is not configured (.env missing).' },
      });
      return;
    }

    try {
      const { base64, bytes } = await fetchSampleJpegBase64(SAMPLE_IMAGE_URL);
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: {
          model: CONFIG_DEFAULTS.ai.cloudFastModel,
          systemInstruction: prompts.system('fallCheck'),
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema: schemas.fallCheck.firebase,
          },
        },
      });

      const parts: Part[] = [
        textPart(prompts.user.fallCheck('pose: torso 78° from vertical, hips low for 3.5 s, zone: living room')),
        inlineDataPart('image/jpeg', base64),
      ];

      const res = await model.generateContent({ contents: [{ role: 'user', parts }] });
      const rawText = res.response.text();
      const parsed = parseOutput('fallCheck', rawText);

      setCheck('cloudImage', {
        running: false,
        result: {
          ok: parsed.ok,
          model: CONFIG_DEFAULTS.ai.cloudFastModel,
          sampleUrl: SAMPLE_IMAGE_URL,
          imageBytes: bytes,
          inferenceSource: res.response.inferenceSource ?? null,
          latencyMs: Math.round(performance.now() - start),
          rawText,
          parsed,
        },
      });
    } catch (err) {
      setCheck('cloudImage', {
        running: false,
        result: {
          ok: false,
          model: CONFIG_DEFAULTS.ai.cloudFastModel,
          error: formatError(err),
          latencyMs: Math.round(performance.now() - start),
        },
      });
    }
  }

  // (d) Two concurrent on-device calls (records queued vs errored + latencies)
  async function runConcurrencyCheck() {
    setCheck('concurrency', { running: true, result: null });
    if (!ai) {
      setCheck('concurrency', {
        running: false,
        result: { ok: false, error: 'Firebase AI instance is not configured (.env missing).' },
      });
      return;
    }

    const t0 = performance.now();
    const model = getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: {
        createOptions: {
          expectedInputs: [{ type: 'text', languages: ['en'] }],
          expectedOutputs: [{ type: 'text', languages: ['en'] }],
        },
      },
    });

    const invoke = async (label: string, prompt: string) => {
      const startedAt = performance.now();
      try {
        const res = await model.generateContent(prompt);
        const endedAt = performance.now();
        return {
          label,
          ok: true,
          text: res.response.text(),
          inferenceSource: res.response.inferenceSource ?? null,
          startOffsetMs: Math.round(startedAt - t0),
          endOffsetMs: Math.round(endedAt - t0),
          latencyMs: Math.round(endedAt - startedAt),
        };
      } catch (err) {
        const endedAt = performance.now();
        return {
          label,
          ok: false,
          error: formatError(err),
          startOffsetMs: Math.round(startedAt - t0),
          endOffsetMs: Math.round(endedAt - t0),
          latencyMs: Math.round(endedAt - startedAt),
        };
      }
    };

    const [callA, callB] = await Promise.all([
      invoke('call_1', 'Reply with the single word: ONE'),
      invoke('call_2', 'Reply with the single word: TWO'),
    ]);

    const totalMs = Math.round(performance.now() - t0);
    const behavior =
      callA.ok && callB.ok
        ? 'queued_or_concurrent_ok'
        : callA.ok || callB.ok
          ? 'partial_error'
          : 'both_errored';

    setCheck('concurrency', {
      running: false,
      result: {
        ok: callA.ok && callB.ok,
        behavior,
        totalMs,
        calls: [callA, callB],
      },
    });
  }

  // (e) WebRTC from configurable go2rtc URL into <video> + canvas.toBlob
  async function runWebRtcCheck() {
    setCheck('webrtc', { running: true, result: null });
    const videoEl = videoRef.current;
    if (!videoEl) {
      setCheck('webrtc', {
        running: false,
        result: { ok: false, error: 'Video element not mounted' },
      });
      return;
    }

    webrtcStopRef.current?.();
    webrtcStopRef.current = null;
    setStreamActive(false);

    const start = performance.now();
    try {
      const handle = await openWebRtcSource(videoEl, webrtcUrl.trim());
      webrtcStopRef.current = handle.stop;
      setStreamActive(true);

      const dims = await waitForVideoDimensions(videoEl, 6000);
      const capture = await captureCanvasToBlob(videoEl);

      setCheck('webrtc', {
        running: false,
        result: {
          ok: capture.ok,
          url: webrtcUrl.trim(),
          videoDimensions: dims,
          canvasToBlob: capture,
          latencyMs: Math.round(performance.now() - start),
        },
      });
    } catch (err) {
      setStreamActive(false);
      setCheck('webrtc', {
        running: false,
        result: {
          ok: false,
          url: webrtcUrl.trim(),
          error: formatError(err),
          latencyMs: Math.round(performance.now() - start),
        },
      });
    }
  }

  function stopWebRtcStream() {
    webrtcStopRef.current?.();
    webrtcStopRef.current = null;
    setStreamActive(false);
  }

  return (
    <div className="min-h-screen bg-canvas px-4 py-8 text-ink sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="rounded-2xl border border-border-warm bg-surface p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className="inline-flex items-center rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand">
                Dev Diagnostics · /dev/smoke
              </span>
              <h1 className="mt-2 text-2xl font-bold tracking-tight text-ink">
                Lookout Hybrid AI &amp; Media Smoke Tests
              </h1>
              <p className="mt-1 text-sm text-ink-muted">
                Verifies Firebase AI Logic (on-device + cloud), structured JSON schemas,
                concurrency behavior, and local WebRTC canvas capture.
              </p>
            </div>
            <div className="rounded-xl border border-border-warm bg-surface-muted px-4 py-2.5 text-xs">
              <div>
                <span className="font-semibold">Project:</span> {firebaseStatus.projectId}
              </div>
              <div>
                <span className="font-semibold">Firebase:</span>{' '}
                {firebaseStatus.configured ? 'Configured' : 'Not configured'}
              </div>
              <div>
                <span className="font-semibold">App Check:</span>{' '}
                {firebaseStatus.appCheckInitialized
                  ? 'Active'
                  : firebaseStatus.appCheckError
                    ? `Error (${firebaseStatus.appCheckError})`
                    : 'Not initialized'}
              </div>
            </div>
          </div>
        </header>

        {/* (f) On-device availability + Prepare on-device AI */}
        <section className="rounded-2xl border border-border-warm bg-surface p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-ink">
                (f) On-Device AI Availability &amp; Model Preparation
              </h2>
              <p className="text-sm text-ink-muted">
                Checks <code>getDetailedAvailability()</code> and initializes the on-device model via Firebase AI Logic.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void runAvailabilityCheck()}
                disabled={checks.availability.running}
                className="min-h-[44px] rounded-xl border border-border-warm bg-surface-muted px-4 py-2 text-sm font-medium text-ink hover:bg-border-warm disabled:opacity-50"
              >
                Check availability
              </button>
              <button
                type="button"
                onClick={() => void runPrepareOnDeviceModel()}
                disabled={preparingModel}
                className="min-h-[44px] rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {preparingModel ? 'Preparing…' : 'Prepare on-device AI'}
              </button>
            </div>
          </div>

          {downloadProgress !== null && (
            <div className="mt-3">
              <div className="mb-1 flex justify-between text-xs text-ink-muted">
                <span>Model preparation progress</span>
                <span>{downloadProgress}%</span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-surface-muted">
                <div
                  className="h-full rounded-full bg-brand transition-all"
                  style={{ width: `${downloadProgress}%` }}
                />
              </div>
            </div>
          )}

          <ResultBlock state={checks.availability} />
        </section>

        {/* (a) ONLY_ON_DEVICE text */}
        <section className="rounded-2xl border border-border-warm bg-surface p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-ink">
                (a) ONLY_ON_DEVICE Text (&ldquo;Say OK&rdquo;)
              </h2>
              <p className="text-sm text-ink-muted">
                Calls <code>getGenerativeModel(ai, &#123; mode: ONLY_ON_DEVICE &#125;)</code> and reports <code>response.inferenceSource</code>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void runOnDeviceTextCheck()}
              disabled={checks.onDeviceText.running}
              className="min-h-[44px] rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              Run text check
            </button>
          </div>
          <ResultBlock state={checks.onDeviceText} />
        </section>

        {/* (b) On-device JPEG + fallCheck schema */}
        <section className="rounded-2xl border border-border-warm bg-surface p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-ink">
                (b) ONLY_ON_DEVICE JPEG + fallCheck Structured Schema
              </h2>
              <p className="text-sm text-ink-muted">
                Sends <code>{SAMPLE_IMAGE_URL}</code> with <code>responseConstraint</code> enum schema and validates via Zod.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void runOnDeviceImageCheck()}
              disabled={checks.onDeviceImage.running}
              className="min-h-[44px] rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              Run on-device image check
            </button>
          </div>
          <ResultBlock state={checks.onDeviceImage} />
        </section>

        {/* (c) ONLY_IN_CLOUD JPEG + fallCheck schema */}
        <section className="rounded-2xl border border-border-warm bg-surface p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-ink">
                (c) ONLY_IN_CLOUD JPEG + fallCheck Structured Schema
              </h2>
              <p className="text-sm text-ink-muted">
                Sends the same <code>{SAMPLE_IMAGE_URL}</code> to <code>{CONFIG_DEFAULTS.ai.cloudFastModel}</code> via Firebase AI Logic.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void runCloudImageCheck()}
              disabled={checks.cloudImage.running}
              className="min-h-[44px] rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              Run cloud image check
            </button>
          </div>
          <ResultBlock state={checks.cloudImage} />
        </section>

        {/* (d) Two concurrent on-device calls */}
        <section className="rounded-2xl border border-border-warm bg-surface p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-ink">
                (d) Two Concurrent On-Device Calls
              </h2>
              <p className="text-sm text-ink-muted">
                Fires two simultaneous <code>ONLY_ON_DEVICE</code> requests to observe whether Chrome queues or errors, with timings.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void runConcurrencyCheck()}
              disabled={checks.concurrency.running}
              className="min-h-[44px] rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              Run concurrency test
            </button>
          </div>
          <ResultBlock state={checks.concurrency} />
        </section>

        {/* (e) WebRTC into <video> + canvas.toBlob */}
        <section className="rounded-2xl border border-border-warm bg-surface p-5 shadow-sm">
          <div className="space-y-3">
            <div>
              <h2 className="text-lg font-semibold text-ink">
                (e) Local WebRTC Stream + canvas.toBlob Capture
              </h2>
              <p className="text-sm text-ink-muted">
                Tests local camera WebRTC handshake (CORS / Private Network Access) and verifies canvas is untainted for JPEG frame capture.
              </p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <label className="sr-only" htmlFor="smoke-webrtc-url">
                WebRTC endpoint URL
              </label>
              <input
                id="smoke-webrtc-url"
                type="url"
                value={webrtcUrl}
                onChange={(e) => setWebrtcUrl(e.target.value)}
                placeholder={DEFAULT_WEBRTC_URL}
                className="min-h-[44px] flex-1 rounded-xl border border-border-warm bg-canvas px-3 py-2 font-mono text-sm text-ink"
              />
              <button
                type="button"
                onClick={() => void runWebRtcCheck()}
                disabled={checks.webrtc.running}
                className="min-h-[44px] rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                Test WebRTC + canvas.toBlob
              </button>
              {streamActive && (
                <button
                  type="button"
                  onClick={stopWebRtcStream}
                  className="min-h-[44px] rounded-xl border border-border-warm bg-surface-muted px-4 py-2 text-sm font-medium text-ink hover:bg-border-warm"
                >
                  Stop stream
                </button>
              )}
            </div>

            <div className="overflow-hidden rounded-xl border border-border-warm bg-stage">
              <video
                ref={videoRef}
                muted
                playsInline
                autoPlay
                className="aspect-video w-full max-h-64 object-contain"
              />
            </div>

            <ResultBlock state={checks.webrtc} />
          </div>
        </section>
      </div>
    </div>
  );
}

export default SmokePage;
