import { describe, expect, it } from 'vitest';
import { bboxToRect, cropGeometry, focusForTarget, focusRect, rectContains, unionRects } from './crop';
import { sampleHistory } from '@/hub/pipeline';

describe('focus crops', () => {
  it('pads a box and keeps it inside the image', () => {
    const r = focusRect([{ x: 0.45, y: 0.3, w: 0.1, h: 0.4 }])!;
    expect(rectContains(r, { x: 0.45, y: 0.3, w: 0.1, h: 0.4 })).toBe(true);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.w).toBeLessThanOrEqual(1 + 1e-9);
    expect(r.y + r.h).toBeLessThanOrEqual(1 + 1e-9);
    // A small person is magnified, not left as the whole frame.
    expect(r.w * r.h).toBeLessThan(0.5);
  });

  it('shifts rather than clips at image edges', () => {
    const box = { x: 0.9, y: 0.7, w: 0.1, h: 0.3 };
    const r = focusRect([box])!;
    expect(rectContains(r, box)).toBe(true);
    expect(r.x + r.w).toBeCloseTo(1, 6);
  });

  it('enforces a minimum crop size for tiny boxes', () => {
    const r = focusRect([{ x: 0.5, y: 0.5, w: 0.01, h: 0.02 }], { minSide: 0.3 })!;
    expect(r.w).toBeGreaterThanOrEqual(0.3 - 1e-9);
    expect(r.h).toBeGreaterThanOrEqual(0.3 - 1e-9);
  });

  it('unions boxes over time so a fall stays in view', () => {
    const standing = { minX: 0.45, minY: 0.2, maxX: 0.55, maxY: 0.9 };
    const lying = { minX: 0.3, minY: 0.75, maxX: 0.7, maxY: 0.9 };
    const focus = focusForTarget([standing, lying], { trackId: 'T1' })!;
    expect(rectContains(focus.rect, bboxToRect(standing))).toBe(true);
    expect(rectContains(focus.rect, bboxToRect(lying))).toBe(true);
    expect(focus.outline).toEqual(bboxToRect(lying));
    expect(focus.trackId).toBe('T1');
  });

  it('returns null / undefined without usable boxes', () => {
    expect(unionRects([])).toBeNull();
    expect(focusForTarget([])).toBeUndefined();
    expect(focusForTarget([{ minX: 0.5, minY: 0.5, maxX: 0.5, maxY: 0.5 }])).toBeUndefined();
  });

  it('maps a focus to source pixels and keeps the outline inside the output', () => {
    const geo = cropGeometry(1920, 1080, {
      rect: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
      outline: { x: 0.4, y: 0.3, w: 0.2, h: 0.4 },
    }, 512);
    expect(geo).toMatchObject({ sx: 480, sy: 270, sw: 960, sh: 540, width: 512, height: 288 });
    expect(geo.outline!.x).toBeGreaterThan(0);
    expect(geo.outline!.x + geo.outline!.w).toBeLessThanOrEqual(512);
    expect(geo.outline!.y + geo.outline!.h).toBeLessThanOrEqual(288);
  });

  it('samples history evenly and keeps the newest frames', () => {
    const items = Array.from({ length: 61 }, (_, i) => i);
    const picked = sampleHistory(items, 12);
    expect(picked).toHaveLength(12);
    expect(picked.slice(-3)).toEqual([58, 59, 60]);
    expect(picked[0]).toBe(0);
    expect(new Set(picked).size).toBe(12);
    expect(sampleHistory([1, 2], 12)).toEqual([1, 2]);
  });
});
