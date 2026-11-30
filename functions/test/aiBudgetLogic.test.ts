import { describe, expect, it } from 'vitest';
import { reserveDailyUsage } from '../src/aiBudgetLogic';

describe('daily AI reservations', () => {
  const limits = { calls: 200, frames: 30 };
  it('reserves the last available call once and refuses subsequent calls', () => {
    const next = reserveDailyUsage({ cloudCalls: 199, cloudFrames: 29 }, 1, limits);
    expect(next).toEqual({ cloudCalls: 200, cloudFrames: 30 });
    expect(reserveDailyUsage(next!, 0, limits)).toBeNull();
  });
  it('blocks frames at their cap while allowing text, with fresh state for a new day', () => {
    expect(reserveDailyUsage({ cloudCalls: 40, cloudFrames: 30 }, 1, limits)).toBeNull();
    expect(reserveDailyUsage({ cloudCalls: 40, cloudFrames: 30 }, 0, limits))
      .toEqual({ cloudCalls: 41, cloudFrames: 30 });
    expect(reserveDailyUsage({}, 1, limits)).toEqual({ cloudCalls: 1, cloudFrames: 1 });
  });
});

it('reserves all temporal-context images atomically and rejects oversized requests', () => {
  const limits = {calls: 200, frames: 30};
  expect(reserveDailyUsage({cloudCalls: 4, cloudFrames: 24}, 6, limits)).toEqual({cloudCalls: 5, cloudFrames: 30});
  expect(reserveDailyUsage({cloudFrames: 25}, 6, limits)).toBeNull();
  for (const frames of [-1, 1.5, 7]) expect(reserveDailyUsage({}, frames, limits)).toBeNull();
});
