import { describe, expect, it } from 'vitest';
import { computeCoverageHealth, CoverageMonitor } from './coverage';

describe('coverage health', () => {
  it('returns privacy when privacyActive is true', () => {
    const res = computeCoverageHealth({
      fps: 0,
      lastFrameAt: 0,
      now: 20_000,
      meanLuma: 10,
      visibility: 0.1,
      privacyActive: true,
    });
    expect(res.state).toBe('privacy');
  });

  it('returns offline when frame age >= 5000 ms', () => {
    const res = computeCoverageHealth({
      fps: 15,
      lastFrameAt: 1000,
      now: 6000,
      meanLuma: 120,
      visibility: 0.9,
      privacyActive: false,
    });
    expect(res.state).toBe('offline');
    expect(res.frameAgeMs).toBe(5000);
  });

  it('returns monitoring under healthy fps, luma, visibility, and fresh frames', () => {
    const res = computeCoverageHealth({
      fps: 15,
      lastFrameAt: 9900,
      now: 10_000,
      meanLuma: 120,
      visibility: 0.85,
      privacyActive: false,
    });
    expect(res.state).toBe('monitoring');
  });

  it('CoverageMonitor requires > 10 s sustained degradation before flipping to limited', () => {
    const monitor = new CoverageMonitor();

    // At t=0: low light starts -> still monitoring
    const h0 = monitor.evaluate({
      fps: 15,
      lastFrameAt: 0,
      now: 0,
      meanLuma: 25,
      visibility: 0.9,
      privacyActive: false,
    });
    expect(h0.state).toBe('monitoring');

    // At t=9500: still <= 10 s -> monitoring
    const h9 = monitor.evaluate({
      fps: 15,
      lastFrameAt: 9400,
      now: 9500,
      meanLuma: 25,
      visibility: 0.9,
      privacyActive: false,
    });
    expect(h9.state).toBe('monitoring');

    // At t=10500: > 10 s sustained -> limited
    const h11 = monitor.evaluate({
      fps: 15,
      lastFrameAt: 10_400,
      now: 10_500,
      meanLuma: 25,
      visibility: 0.9,
      privacyActive: false,
    });
    expect(h11.state).toBe('limited');
    expect(h11.reason).toContain('Low light');

    // Recovers when light returns
    const hOk = monitor.evaluate({
      fps: 15,
      lastFrameAt: 11_000,
      now: 11_100,
      meanLuma: 110,
      visibility: 0.9,
      privacyActive: false,
    });
    expect(hOk.state).toBe('monitoring');
  });
});
