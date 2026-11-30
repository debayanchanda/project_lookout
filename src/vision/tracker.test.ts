import { describe, expect, it } from 'vitest';
import type { Landmark } from '@/types/app';
import {
  Tracker,
  assignDetections,
  TRACK_MATCH_RADIUS,
  computeBoundingBox,
  computeHipCenter,
  computeIoU,
} from './tracker';

function makePersonPose(
  hipX: number,
  hipY: number,
  opts?: { width?: number; height?: number; hipVis?: number; shoulderVis?: number },
): Landmark[] {
  const w = opts?.width ?? 0.12;
  const h = opts?.height ?? 0.48;
  const hipVis = opts?.hipVis ?? 0.95;
  const shoulderVis = opts?.shoulderVis ?? 0.95;

  const pts: Landmark[] = Array.from({ length: 33 }, () => ({
    x: hipX,
    y: hipY,
    visibility: 0.9,
  }));
  pts[0] = { x: hipX, y: hipY - h * 0.55, visibility: 0.95 };
  pts[11] = { x: hipX - w / 2, y: hipY - h * 0.4, visibility: shoulderVis };
  pts[12] = { x: hipX + w / 2, y: hipY - h * 0.4, visibility: shoulderVis };
  pts[23] = { x: hipX - w * 0.35, y: hipY, visibility: hipVis };
  pts[24] = { x: hipX + w * 0.35, y: hipY, visibility: hipVis };
  pts[27] = { x: hipX - w * 0.3, y: hipY + h * 0.5, visibility: 0.95 };
  pts[28] = { x: hipX + w * 0.3, y: hipY + h * 0.5, visibility: 0.95 };
  return pts;
}

describe('Tracker', () => {
  it('computes hip-centre from hips 23 & 24 and falls back to shoulders 11 & 12', () => {
    const withHips = makePersonPose(0.4, 0.5);
    const hip = computeHipCenter(withHips)!;
    expect(hip[0]).toBeCloseTo(0.4, 4);
    expect(hip[1]).toBeCloseTo(0.5, 4);

    const hiddenHips = makePersonPose(0.4, 0.5, { hipVis: 0.1, shoulderVis: 0.9 });
    const fallback = computeHipCenter(hiddenHips)!;
    expect(fallback[0]).toBeCloseTo(0.4, 4);
    expect(fallback[1]).toBeLessThan(0.4); // shoulder y
  });

  it('keeps stable track ID when person moves 0.05 within match radius', () => {
    const tracker = new Tracker();
    const f1 = tracker.update({ t: 1000, poses: [makePersonPose(0.4, 0.5)] });
    expect(f1).toHaveLength(1);
    const id = f1[0].id;
    expect(f1[0].lostForMs).toBe(0);

    const f2 = tracker.update({ t: 1067, poses: [makePersonPose(0.45, 0.5)] });
    expect(f2).toHaveLength(1);
    expect(f2[0].id).toBe(id);
    expect(f2[0].lostForMs).toBe(0);
    expect(f2[0].hipCenter[0]).toBeCloseTo(0.45, 3);
  });

  it('assigns a new track ID when detection moves beyond 0.15 * diagonal radius', () => {
    const tracker = new Tracker();
    const f1 = tracker.update({ t: 1000, poses: [makePersonPose(0.2, 0.5)] });
    const firstId = f1[0].id;

    // Move by 0.35 (> TRACK_MATCH_RADIUS ~ 0.2121)
    expect(0.35).toBeGreaterThan(TRACK_MATCH_RADIUS);
    const f2 = tracker.update({ t: 1067, poses: [makePersonPose(0.55, 0.5)] });
    const matched = f2.filter((tr) => tr.lostForMs === 0);
    expect(matched).toHaveLength(1);
    expect(matched[0].id).not.toBe(firstId);

    const oldTrack = f2.find((tr) => tr.id === firstId);
    expect(oldTrack).toBeDefined();
    expect(oldTrack!.lostForMs).toBe(67);
  });

  it('marks unmatched track as lost (>1.5 s) and removes it after >5 s unmatched', () => {
    const tracker = new Tracker();
    const f1 = tracker.update({ t: 0, poses: [makePersonPose(0.5, 0.5)] });
    expect(f1).toHaveLength(1);

    // Unmatched for 2000 ms -> still retained, flagged in lostTracks()
    const f2 = tracker.update({ t: 2000, poses: [] });
    expect(f2).toHaveLength(1);
    expect(f2[0].lostForMs).toBe(2000);
    expect(tracker.lostTracks()).toHaveLength(1);

    // Unmatched for 5000 ms -> boundary still retained
    const f3 = tracker.update({ t: 5000, poses: [] });
    expect(f3).toHaveLength(1);
    expect(f3[0].lostForMs).toBe(5000);

    // Unmatched for 5001 ms -> removed
    const f4 = tracker.update({ t: 5001, poses: [] });
    expect(f4).toHaveLength(0);
  });

  it('uses bounding-box IoU as tie-break when two detections have equal hip distance', () => {
    const tracker = new Tracker();
    // Two tracks equidistant (0.05) from x=0.5, with distinct bounding-box shapes
    const tallPose = makePersonPose(0.45, 0.5, { width: 0.16, height: 0.5 });
    const shortPose = makePersonPose(0.55, 0.5, { width: 0.16, height: 0.1 });
    const init = tracker.update({ t: 0, poses: [tallPose, shortPose] });
    const tallId = init.find((tr) => tr.hipCenter[0] < 0.5)!.id;

    // Next frame: single detection equidistant at x=0.5, tall bbox matching tallPose
    const midTall = makePersonPose(0.5, 0.5, { width: 0.16, height: 0.5 });
    expect(computeIoU(computeBoundingBox(tallPose), computeBoundingBox(midTall))).toBeGreaterThan(
      computeIoU(computeBoundingBox(shortPose), computeBoundingBox(midTall)),
    );

    const next = tracker.update({ t: 100, poses: [midTall] });
    const matched = next.find((tr) => tr.lostForMs === 0)!;
    expect(matched.id).toBe(tallId);
  });
});

it('globally assigns both people when greedy nearest matching would lose one', () => {
 const pairs=[{trackId:'A',detIndex:0,dist:.05,iou:1},{trackId:'A',detIndex:1,dist:.08,iou:1},{trackId:'B',detIndex:0,dist:.06,iou:1}];
 const assigned=assignDetections(pairs,['A','B'],2);
 expect(assigned.map(p=>[p.trackId,p.detIndex])).toEqual([['A',1],['B',0]]);
});
it('preserves motion identity through a crossing even when detection order reverses',()=>{
 const tracker=new Tracker();
 const start=tracker.update({t:0,poses:[makePersonPose(.3,.5),makePersonPose(.7,.5)]});
 const rightward=start[0].id,leftward=start[1].id;
 tracker.update({t:200,poses:[makePersonPose(.4,.5),makePersonPose(.6,.5)]});
 const crossed=tracker.update({t:500,poses:[makePersonPose(.45,.5),makePersonPose(.55,.5)]});
 expect(crossed.find(t=>t.id===rightward)?.hipCenter[0]).toBeCloseTo(.55);
 expect(crossed.find(t=>t.id===leftward)?.hipCenter[0]).toBeCloseTo(.45);
});
it('uses aspectRatio for portrait bboxes so an upright person does not trigger horizontal fall bridging', () => {
 const tracker = new Tracker();
 // In 9:16 portrait, normalized w=0.42, h=0.38 has w/h > 1.1 in raw coords, but true pixel aspect is ~0.62 (upright)
 const first = tracker.update({ t: 0, aspectRatio: 9 / 16, poses: [makePersonPose(0.25, 0.35, { width: 0.42, height: 0.38 })] });
 const firstId = first[0]!.id;
 // Jump far vertically (+0.30, beyond normal match radius) with the same upright portrait box -> should NOT bridge as a horizontal fall
 const second = tracker.update({ t: 100, aspectRatio: 9 / 16, poses: [makePersonPose(0.25, 0.65, { width: 0.42, height: 0.38 })] });
 const visible = second.filter((tr) => tr.lostForMs === 0);
 expect(visible).toHaveLength(1);
 expect(visible[0]!.id).not.toBe(firstId);
});
