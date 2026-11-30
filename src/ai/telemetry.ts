/**
 * Honest AI routing telemetry store (Spec §8.10, §1.5).
 *
 * Tracks every AI routing step, keeps the last 200 log entries in memory,
 * reports image bytes sent to the cloud accurately, and guarantees `videoBytes: 0`
 * (Lookout never uploads or stores video).
 */
import type { RouteStep } from '@contract/types';
import type { AiLogEntry } from '@/types/app';

export interface TelemetryCounters {
  onDevice: number;
  cloud: number;
  poseOnly: number;
  blocked: number;
  imageBytes: number;
  videoBytes: 0;
}

export interface RecordMeta {
  inputChars?: number;
  ok?: boolean;
  rawJson?: string;
}

/**
 * Estimates decoded byte length from a base64 string (with or without a `data:...;base64,` prefix).
 */
export function imageBytesFromBase64(b64: string): number {
  if (!b64) return 0;
  const cleaned = b64.replace(/^data:[^,]+,/, '');
  return Math.floor((cleaned.length * 3) / 4);
}

const MAX_LOG_ENTRIES = 200;

export class TelemetryStore {
  private entries: AiLogEntry[] = [];
  private listeners = new Set<() => void>();
  private seq = 0;
  private counts: Omit<TelemetryCounters, 'videoBytes'> = {
    onDevice: 0,
    cloud: 0,
    poseOnly: 0,
    blocked: 0,
    imageBytes: 0,
  };

  record(step: RouteStep, meta?: RecordMeta): AiLogEntry {
    const entry: AiLogEntry = {
      ...step,
      id: `ai_${++this.seq}_${step.at}`,
      inputChars: meta?.inputChars,
      ok: meta?.ok ?? true,
      rawJson: meta?.rawJson,
    };

    this.entries.push(entry);
    if (this.entries.length > MAX_LOG_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_LOG_ENTRIES);
    }

    switch (step.route) {
      case 'on_device':
        this.counts.onDevice += 1;
        break;
      case 'in_cloud':
        this.counts.cloud += 1;
        if (typeof step.imageBytes === 'number' && step.imageBytes > 0) {
          this.counts.imageBytes += step.imageBytes;
        }
        break;
      case 'pose_only':
        this.counts.poseOnly += 1;
        break;
      case 'blocked':
        this.counts.blocked += 1;
        break;
    }

    this.notify();
    return entry;
  }

  getEntries(): AiLogEntry[] {
    return [...this.entries];
  }

  getRecent(n = 5): AiLogEntry[] {
    if (n <= 0) return [];
    return this.entries.slice(-n);
  }

  counters(): TelemetryCounters {
    return {
      ...this.counts,
      videoBytes: 0,
    };
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  reset(): void {
    this.entries = [];
    this.seq = 0;
    this.counts = {
      onDevice: 0,
      cloud: 0,
      poseOnly: 0,
      blocked: 0,
      imageBytes: 0,
    };
    this.notify();
  }

  private notify(): void {
    for (const cb of this.listeners) {
      try {
        cb();
      } catch {
        // Isolate listener failures.
      }
    }
  }
}

export const telemetry = new TelemetryStore();
