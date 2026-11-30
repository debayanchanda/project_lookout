/**
 * On-device serial priority queue and cloud concurrency limiter (Spec §8.3).
 *
 * Priorities:
 *  - P0: Fall confirmation (max wait 4 s → escalate `on_device_busy`)
 *  - P1: Visual rule check (max wait 8 s)
 *  - P2: Caregiver Ask (max wait 6 s → cloud)
 *  - P3: Rule compile (max wait 10 s)
 *  - P4: Activity note (max wait 30 s → drop stale, pose-only note)
 *  - P5: Summary / rollup (no max wait — runs when idle)
 */

export type Priority = 0 | 1 | 2 | 3 | 4 | 5;

export class OnDeviceBusyError extends Error {
  constructor(message = 'On-device AI queue wait limit exceeded') {
    super(message);
    this.name = 'OnDeviceBusyError';
  }
}

interface QueuedJob<T> {
  priority: Priority;
  seq: number;
  job: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
  cancelled: boolean;
}

export class OnDeviceQueue {
  private running = false;
  private seq = 0;
  private waiting: QueuedJob<unknown>[] = [];

  /**
   * Schedules `job` to run exclusively on-device.
   * Higher priority (lower number) runs first; equal priorities run FIFO.
   * If `maxWaitMs !== null` and the job has not started within `maxWaitMs`,
   * it is removed from the queue and rejects with `OnDeviceBusyError`.
   */
  run<T>(
    priority: Priority,
    job: () => Promise<T>,
    maxWaitMs: number | null,
  ): Promise<T> {
    if (!this.running) {
      return this.executeImmediately(job);
    }

    if (maxWaitMs !== null && maxWaitMs <= 0) {
      return Promise.reject(new OnDeviceBusyError());
    }

    return new Promise<T>((resolve, reject) => {
      const entry: QueuedJob<T> = {
        priority,
        seq: ++this.seq,
        job,
        resolve,
        reject,
        timer: null,
        cancelled: false,
      };

      if (maxWaitMs !== null) {
        entry.timer = setTimeout(() => {
          entry.cancelled = true;
          entry.timer = null;
          const idx = this.waiting.indexOf(entry as QueuedJob<unknown>);
          if (idx !== -1) {
            this.waiting.splice(idx, 1);
          }
          entry.reject(new OnDeviceBusyError());
        }, maxWaitMs);
      }

      this.insertSorted(entry as QueuedJob<unknown>);
    });
  }

  /** Number of jobs currently waiting in the queue (not including the running job). */
  size(): number {
    return this.waiting.length;
  }

  /** True while an on-device job is actively executing. */
  isBusy(): boolean {
    return this.running;
  }

  private insertSorted(entry: QueuedJob<unknown>): void {
    let idx = this.waiting.length;
    for (let i = 0; i < this.waiting.length; i++) {
      const curr = this.waiting[i]!;
      if (
        entry.priority < curr.priority ||
        (entry.priority === curr.priority && entry.seq < curr.seq)
      ) {
        idx = i;
        break;
      }
    }
    this.waiting.splice(idx, 0, entry);
  }

  private executeImmediately<T>(job: () => Promise<T>): Promise<T> {
    this.running = true;
    return new Promise<T>((resolve, reject) => {
      Promise.resolve()
        .then(() => job())
        .then(
          (val) => {
            this.finishAndDrain();
            resolve(val);
          },
          (err) => {
            this.finishAndDrain();
            reject(err);
          },
        );
    });
  }

  private finishAndDrain(): void {
    while (this.waiting.length > 0) {
      const next = this.waiting.shift()!;
      if (next.cancelled) {
        continue;
      }
      if (next.timer !== null) {
        clearTimeout(next.timer);
        next.timer = null;
      }
      // Keep this.running = true and launch next job.
      Promise.resolve()
        .then(() => next.job())
        .then(
          (val) => {
            this.finishAndDrain();
            next.resolve(val);
          },
          (err) => {
            this.finishAndDrain();
            next.reject(err);
          },
        );
      return;
    }

    this.running = false;
  }
}

/**
 * Limits parallel cloud AI calls (default max 3 concurrent, Spec §8.3).
 */
export class CloudConcurrencyLimiter {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent = 3) {
    if (maxConcurrent < 1) {
      throw new Error('CloudConcurrencyLimiter maxConcurrent must be >= 1');
    }
  }

  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }

    this.active += 1;
    try {
      return await job();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) {
        next();
      }
    }
  }

  activeCount(): number {
    return this.active;
  }

  waitingCount(): number {
    return this.queue.length;
  }
}

/**
 * Shared browser-tab on-device AI queue so Hub/Sandbox router jobs and
 * interactive zone-suggestion requests never contend for Gemini Nano concurrently.
 */
export const sharedOnDeviceQueue = new OnDeviceQueue();
