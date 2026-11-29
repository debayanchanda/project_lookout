import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CloudConcurrencyLimiter,
  OnDeviceBusyError,
  OnDeviceQueue,
} from './queue';

function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('OnDeviceQueue', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs only one job at a time and updates isBusy/size', async () => {
    const queue = new OnDeviceQueue();
    let active = 0;
    let maxActive = 0;
    const d1 = deferred<string>();
    const d2 = deferred<string>();

    expect(queue.isBusy()).toBe(false);
    expect(queue.size()).toBe(0);

    const p1 = queue.run(
      2,
      async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        const v = await d1.promise;
        active--;
        return v;
      },
      null,
    );

    const p2 = queue.run(
      2,
      async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        const v = await d2.promise;
        active--;
        return v;
      },
      null,
    );

    expect(queue.isBusy()).toBe(true);
    expect(queue.size()).toBe(1);

    d1.resolve('first');
    expect(await p1).toBe('first');
    expect(queue.size()).toBe(0);

    d2.resolve('second');
    expect(await p2).toBe('second');
    expect(queue.isBusy()).toBe(false);
    expect(maxActive).toBe(1);
  });

  it('runs P0 enqueued after P4 before P4 when both wait behind a running P5', async () => {
    const queue = new OnDeviceQueue();
    const order: string[] = [];
    const blocker = deferred<void>();

    const p5 = queue.run(
      5,
      async () => {
        order.push('P5-start');
        await blocker.promise;
        order.push('P5-end');
      },
      null,
    );

    const p4a = queue.run(
      4,
      async () => {
        order.push('P4-a');
      },
      null,
    );

    const p4b = queue.run(
      4,
      async () => {
        order.push('P4-b');
      },
      null,
    );

    const p0 = queue.run(
      0,
      async () => {
        order.push('P0');
      },
      null,
    );

    blocker.resolve();
    await Promise.all([p5, p4a, p4b, p0]);

    expect(order).toEqual(['P5-start', 'P5-end', 'P0', 'P4-a', 'P4-b']);
  });

  it('rejects P0 waiting > 4000 ms with OnDeviceBusyError and never runs the job', async () => {
    vi.useFakeTimers();

    const queue = new OnDeviceQueue();
    const blocker = deferred<void>();
    const p0Job = vi.fn(async () => 'should not run');

    const p5 = queue.run(5, () => blocker.promise, null);
    const p0 = queue.run(0, p0Job, 4_000);
    // Attach rejection handler immediately to avoid unhandled rejection notice.
    const p0Caught = p0.catch((err) => err);

    expect(queue.size()).toBe(1);
    await vi.advanceTimersByTimeAsync(4_000);

    const err = await p0Caught;
    expect(err).toBeInstanceOf(OnDeviceBusyError);
    expect(queue.size()).toBe(0);

    blocker.resolve();
    await p5;
    expect(p0Job).not.toHaveBeenCalled();
  });

  it('never rejects a job with null maxWaitMs even after long waits', async () => {
    vi.useFakeTimers();

    const queue = new OnDeviceQueue();
    const blocker = deferred<void>();

    const p1 = queue.run(0, () => blocker.promise, null);
    const p5 = queue.run(5, async () => 'summary-done', null);

    await vi.advanceTimersByTimeAsync(300_000);
    expect(queue.size()).toBe(1);

    blocker.resolve();
    await p1;
    expect(await p5).toBe('summary-done');
  });

  it('continues draining remaining jobs if a job throws', async () => {
    const queue = new OnDeviceQueue();
    const d1 = deferred<void>();

    const p1 = queue
      .run(
        1,
        async () => {
          await d1.promise;
          throw new Error('boom');
        },
        null,
      )
      .catch((e) => e);

    const p2 = queue.run(2, async () => 'recovered', null);

    d1.resolve();
    expect(await p1).toBeInstanceOf(Error);
    expect(await p2).toBe('recovered');
    expect(queue.isBusy()).toBe(false);
  });
});

describe('CloudConcurrencyLimiter', () => {
  it('caps parallel cloud calls at 3 concurrent', async () => {
    const limiter = new CloudConcurrencyLimiter(3);
    let active = 0;
    let maxActive = 0;
    const gates = [deferred(), deferred(), deferred(), deferred(), deferred()];

    const promises = gates.map((g, idx) =>
      limiter.run(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await g.promise;
        active--;
        return idx;
      }),
    );

    // Wait microtask tick so first 3 start
    await Promise.resolve();
    expect(limiter.activeCount()).toBe(3);
    expect(limiter.waitingCount()).toBe(2);

    gates[0]!.resolve();
    await promises[0];
    expect(limiter.activeCount()).toBe(3);
    expect(limiter.waitingCount()).toBe(1);

    for (const g of gates.slice(1)) g.resolve();
    expect(await Promise.all(promises)).toEqual([0, 1, 2, 3, 4]);
    expect(maxActive).toBe(3);
    expect(limiter.activeCount()).toBe(0);
  });
});
