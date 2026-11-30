import type { PoseFrame } from '@/types/app';
import fallData from './fall.json';
import bendData from './bend.json';
import sitFloorData from './sit_floor.json';
import helpHoldData from './help_hold.json';
import twoPeopleData from './two_people.json';

export type FixtureKey = 'fall' | 'bend' | 'sit_floor' | 'help_hold' | 'two_people';

export const FIXTURES: Record<FixtureKey, PoseFrame[]> = {
  fall: fallData as PoseFrame[],
  bend: bendData as PoseFrame[],
  sit_floor: sitFloorData as PoseFrame[],
  help_hold: helpHoldData as PoseFrame[],
  two_people: twoPeopleData as PoseFrame[],
};

export function getFixture(key: FixtureKey): PoseFrame[] {
  return FIXTURES[key];
}

/**
 * Yields PoseFrame items from a fixture as an AsyncIterable (useful for pipeline tests & replay).
 * Pass `realtime: false` (default) for instant deterministic replay in unit tests.
 */
export async function* replayFixture(
  key: FixtureKey,
  opts?: { realtime?: boolean; timeOffsetMs?: number },
): AsyncGenerator<PoseFrame, void, void> {
  const frames = FIXTURES[key];
  const offset = opts?.timeOffsetMs ?? 0;
  let prevT: number | null = null;

  for (const frame of frames) {
    if (opts?.realtime && prevT !== null) {
      const waitMs = Math.max(0, frame.t - prevT);
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
    prevT = frame.t;
    yield {
      t: frame.t + offset,
      poses: frame.poses,
      meanLuma: frame.meanLuma,
    };
  }
}
