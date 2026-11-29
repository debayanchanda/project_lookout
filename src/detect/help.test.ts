import { describe, expect, it } from 'vitest';
import type { Landmark } from '@/types/app';
import { POSE_LM } from '@/vision/features';
import { Tracker } from '@/vision/tracker';
import { HelpDetector } from './help';
import { FIXTURES } from './__fixtures__';

function makeHandsPose(opts: {
  leftWristY: number;
  rightWristY: number;
  leftWristX?: number;
  rightWristX?: number;
  leftVis?: number;
  rightVis?: number;
}): Landmark[] {
  const pts: Landmark[] = Array.from({ length: 33 }, () => ({
    x: 0.5,
    y: 0.5,
    visibility: 0.95,
  }));
  pts[POSE_LM.NOSE] = { x: 0.5, y: 0.2, visibility: 0.95 };
  pts[POSE_LM.LEFT_SHOULDER] = { x: 0.44, y: 0.28, visibility: 0.95 };
  pts[POSE_LM.RIGHT_SHOULDER] = { x: 0.56, y: 0.28, visibility: 0.95 };
  pts[POSE_LM.LEFT_WRIST] = {
    x: opts.leftWristX ?? 0.42,
    y: opts.leftWristY,
    visibility: opts.leftVis ?? 0.95,
  };
  pts[POSE_LM.RIGHT_WRIST] = {
    x: opts.rightWristX ?? 0.58,
    y: opts.rightWristY,
    visibility: opts.rightVis ?? 0.95,
  };
  return pts;
}

describe('HelpDetector', () => {
  it('both wrists above shoulders and nose for 3 s -> emits help_gesture once, then 60 s cooldown', () => {
    const det = new HelpDetector({ helpHoldSec: 3, cooldownSec: 60 });
    const bothUp = makeHandsPose({ leftWristY: 0.1, rightWristY: 0.1 });

    // Hold for 2.9 s -> none
    expect(det.step('p1', bothUp, 0, 'living room')).toEqual([]);
    expect(det.step('p1', bothUp, 2900, 'living room')).toEqual([]);

    // At 3.0 s -> fires once
    const fired = det.step('p1', bothUp, 3000, 'living room');
    expect(fired).toHaveLength(1);
    expect(fired[0].type).toBe('help_gesture');
    expect(fired[0].trackId).toBe('p1');
    expect(fired[0].zone).toBe('living room');

    // Continuing to hold during 60 s cooldown -> none
    expect(det.step('p1', bothUp, 10_000)).toEqual([]);
    expect(det.step('p1', bothUp, 62_999)).toEqual([]);

    // After 60 s cooldown (t >= 63_000), holding 3 s again fires again
    expect(det.step('p1', bothUp, 63_000)).toEqual([]);
    const second = det.step('p1', bothUp, 66_000);
    expect(second).toHaveLength(1);
    expect(second[0].type).toBe('help_gesture');
  });

  it('one wrist raised steadily -> no help_gesture', () => {
    const det = new HelpDetector({ helpHoldSec: 3 });
    const oneUp = makeHandsPose({ leftWristY: 0.08, rightWristY: 0.55 });

    for (let t = 0; t <= 10_000; t += 200) {
      expect(det.step('p1', oneUp, t)).toEqual([]);
    }
  });

  it('wrists above shoulders but below nose -> no help_gesture', () => {
    const det = new HelpDetector({ helpHoldSec: 3 });
    // Shoulders at y=0.28, nose at y=0.20, wrists at y=0.24 (between shoulder and nose)
    const mid = makeHandsPose({ leftWristY: 0.24, rightWristY: 0.24 });

    for (let t = 0; t <= 6000; t += 200) {
      expect(det.step('p1', mid, t)).toEqual([]);
    }
  });

  it('help_hold fixture -> emits help_gesture exactly once', () => {
    const tracker = new Tracker();
    const det = new HelpDetector({ helpHoldSec: 3 });
    const events = [];

    for (const frame of FIXTURES.help_hold) {
      const tracks = tracker.update(frame);
      for (const tr of tracks) {
        if (tr.lostForMs > 0) continue;
        events.push(...det.step(tr.id, tr.landmarks, frame.t));
      }
    }

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('help_gesture');
    expect(events[0].t).toBeGreaterThanOrEqual(3900);
    expect(events[0].t).toBeLessThanOrEqual(4500);
  });

  it('wave profile: one wrist waving laterally above shoulder >= 3 reversals in 2 s sustained 4 s -> help_gesture', () => {
    const det = new HelpDetector({ helpHoldSec: 3, enableWave: true });
    const events = [];

    // Oscillate left wrist above shoulder every 350 ms across 5.5 s
    for (let t = 0; t <= 5500; t += 100) {
      const waveX = 0.42 + Math.sin((t / 350) * Math.PI) * 0.09;
      const pose = makeHandsPose({
        leftWristX: waveX,
        leftWristY: 0.14,
        rightWristY: 0.55,
      });
      events.push(...det.step('p1', pose, t));
    }

    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('help_gesture');
    expect(events[0].detail).toBe('wave');
  });
});
