export interface DailyUsage { cloudCalls?: number; cloudFrames?: number }

/** Reserve before inference, including failed attempts; never refund ambiguous calls. */
export function reserveDailyUsage(
  current: DailyUsage, frames: number, limits: { calls: number; frames: number },
): { cloudCalls: number; cloudFrames: number } | null {
  const calls = Math.max(0, current.cloudCalls ?? 0);
  const usedFrames = Math.max(0, current.cloudFrames ?? 0);
  if (!Number.isInteger(frames) || frames < 0 || frames > 6) return null;
  if (calls >= limits.calls || usedFrames + frames > limits.frames) return null;
  return { cloudCalls: calls + 1, cloudFrames: usedFrames + frames };
}
