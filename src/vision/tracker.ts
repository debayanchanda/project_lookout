/**
 * Multi-person tracker assigning stable IDs across MediaPipe PoseLandmarker frames.
 * Per spec §5.2: greedy nearest hip-centre within 0.15 × frame diagonal,
 * bbox IoU as tie-break, lost > 1.5 s, removed > 5 s.
 */
import type { BoundingBox, Landmark, PoseFrame, Track } from '@/types/app';

export const TRACK_VISIBILITY_MIN = 0.3;
export const TRACK_MATCH_RADIUS = 0.15 * Math.SQRT2; // 0.15 × normalized frame diagonal
export const TRACK_LOST_MS = 1500;
export const TRACK_REMOVE_MS = 5000;

const LEFT_SHOULDER = 11;
const RIGHT_SHOULDER = 12;
const LEFT_HIP = 23;
const RIGHT_HIP = 24;

export function computeHipCenter(landmarks: Landmark[]): [number, number] | null {
  if (!landmarks || landmarks.length === 0) return null;

  const lh = landmarks[LEFT_HIP];
  const rh = landmarks[RIGHT_HIP];
  const lhVis = lh && lh.visibility >= TRACK_VISIBILITY_MIN;
  const rhVis = rh && rh.visibility >= TRACK_VISIBILITY_MIN;

  if (lhVis && rhVis) {
    return [(lh.x + rh.x) / 2, (lh.y + rh.y) / 2];
  }
  if (lhVis) {
    return [lh.x, lh.y];
  }
  if (rhVis) {
    return [rh.x, rh.y];
  }

  // Fallback to shoulders (11 & 12)
  const ls = landmarks[LEFT_SHOULDER];
  const rs = landmarks[RIGHT_SHOULDER];
  const lsVis = ls && ls.visibility >= TRACK_VISIBILITY_MIN;
  const rsVis = rs && rs.visibility >= TRACK_VISIBILITY_MIN;

  if (lsVis && rsVis) {
    return [(ls.x + rs.x) / 2, (ls.y + rs.y) / 2];
  }
  if (lsVis) {
    return [ls.x, ls.y];
  }
  if (rsVis) {
    return [rs.x, rs.y];
  }

  // Final fallback: centroid of visible landmarks (or all landmarks)
  const visible = landmarks.filter((lm) => lm.visibility >= TRACK_VISIBILITY_MIN);
  const pool = visible.length > 0 ? visible : landmarks;
  let sx = 0;
  let sy = 0;
  for (const lm of pool) {
    sx += lm.x;
    sy += lm.y;
  }
  return [sx / pool.length, sy / pool.length];
}

export function computeBoundingBox(landmarks: Landmark[]): BoundingBox {
  if (!landmarks || landmarks.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }

  const visible = landmarks.filter((lm) => lm.visibility >= TRACK_VISIBILITY_MIN);
  const pool = visible.length > 0 ? visible : landmarks;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const lm of pool) {
    if (lm.x < minX) minX = lm.x;
    if (lm.y < minY) minY = lm.y;
    if (lm.x > maxX) maxX = lm.x;
    if (lm.y > maxY) maxY = lm.y;
  }

  return { minX, minY, maxX, maxY };
}

export function computeIoU(a: BoundingBox, b: BoundingBox): number {
  const interMinX = Math.max(a.minX, b.minX);
  const interMinY = Math.max(a.minY, b.minY);
  const interMaxX = Math.min(a.maxX, b.maxX);
  const interMaxY = Math.min(a.maxY, b.maxY);

  const interW = Math.max(0, interMaxX - interMinX);
  const interH = Math.max(0, interMaxY - interMinY);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;

  const areaA = Math.max(0, a.maxX - a.minX) * Math.max(0, a.maxY - a.minY);
  const areaB = Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
  const union = areaA + areaB - interArea;
  return union > 0 ? interArea / union : 0;
}

interface CandidateDetection {
  landmarks: Landmark[];
  hipCenter: [number, number];
  bbox: BoundingBox;
}

interface MatchPair {
  trackId: string;
  detIndex: number;
  dist: number;
  iou: number;
}

export function assignDetections(pairs:MatchPair[],trackIds:string[],count:number):MatchPair[] {
  if(count>8) return pairs; // MediaPipe is configured for four; guard pathological custom inputs.
  let states=new Map<number,{cost:number;pairs:MatchPair[]}>([[0,{cost:0,pairs:[]}]]);
  for(const id of trackIds){const next=new Map(states);for(const [mask,state] of states){
    for(const pair of pairs.filter(p=>p.trackId===id)){
      if(mask & (1<<pair.detIndex))continue;
      const key=mask|(1<<pair.detIndex),cost=state.cost+pair.dist+(1-pair.iou)*.002;
      if(!next.has(key)||cost<next.get(key)!.cost)next.set(key,{cost,pairs:[...state.pairs,pair]});
    }
  }states=next;}
  return [...states.values()].sort((a,b)=>b.pairs.length-a.pairs.length||a.cost-b.cost)[0]?.pairs??[];
}

export class Tracker {
  private readonly tracks = new Map<string, Track>();
  private nextId = 1;
  private velocity = new Map<string,[number,number]>();
  private readonly matchRadius: number;
  private readonly removeAfterMs: number;

  constructor(opts?: { matchRadius?: number; removeAfterMs?: number }) {
    this.matchRadius = opts?.matchRadius ?? TRACK_MATCH_RADIUS;
    this.removeAfterMs = opts?.removeAfterMs ?? TRACK_REMOVE_MS;
  }

  /**
   * Updates tracks with a new PoseFrame and returns all non-removed tracks
   * (lostForMs <= 5000). Currently matched tracks have lostForMs === 0.
   */
  update(frame: PoseFrame): Track[] {
    const ar =
      frame.aspectRatio && Number.isFinite(frame.aspectRatio) && frame.aspectRatio > 0
        ? frame.aspectRatio
        : 1;
    // Normalize pixel-space distance to the 1:1 diagonal scale so matchRadius stays 0.15 × frame diagonal.
    const diagNorm = Math.SQRT2 / Math.hypot(ar, 1);
    const scaledDist = (dx: number, dy: number) => Math.hypot(dx * ar, dy) * diagNorm;
    const updateVelocity = (trackId: string, prevHip: [number, number], nextHip: [number, number], dt: number) => {
      const vx = Math.max(-1, Math.min(1, (nextHip[0] - prevHip[0]) / dt));
      const vy = Math.max(-1, Math.min(1, (nextHip[1] - prevHip[1]) / dt));
      const existing = this.velocity.get(trackId);
      if (existing) {
        this.velocity.set(trackId, [existing[0] * 0.35 + vx * 0.65, existing[1] * 0.35 + vy * 0.65]);
      } else {
        this.velocity.set(trackId, [vx, vy]);
      }
    };

    const detections: CandidateDetection[] = [];
    for (const pose of frame.poses) {
      const hipCenter = computeHipCenter(pose);
      if (!hipCenter) continue;
      detections.push({
        landmarks: pose,
        hipCenter,
        bbox: computeBoundingBox(pose),
      });
    }

    // Build all valid (track, detection) candidate pairs within matchRadius
    const pairs: MatchPair[] = [];
    for (const [trackId, track] of this.tracks.entries()) {
      for (let i = 0; i < detections.length; i++) {
        const det = detections[i];
        const velocity=this.velocity.get(trackId)??[0,0];
        const dt=Math.min(.5,Math.max(0,(frame.t-track.lastSeenAt)/1000));
        const dist = scaledDist(
          det.hipCenter[0] - (track.hipCenter[0]+velocity[0]*dt),
          det.hipCenter[1] - (track.hipCenter[1]+velocity[1]*dt),
        );
        const observedDistance = scaledDist(det.hipCenter[0]-track.hipCenter[0], det.hipCenter[1]-track.hipCenter[1]);
        // Prediction ranks crossing candidates; a person stopping or turning must
        // still match their last observed position after a delayed frame.
        if (Math.min(dist, observedDistance) <= this.matchRadius) {
          pairs.push({
            trackId,
            detIndex: i,
            dist: Math.min(dist, observedDistance + .04),
            iou: computeIoU(track.bbox, det.bbox),
          });
        }
      }
    }

    // Sort by nearest hip-centre distance; use bbox IoU descending as tie-break
    const TIE_EPSILON = 0.005;
    pairs.sort((a, b) => {
      if (Math.abs(a.dist - b.dist) <= TIE_EPSILON) {
        return b.iou - a.iou;
      }
      return a.dist - b.dist;
    });

    const matchedTracks = new Set<string>();
    const matchedDetections = new Set<number>();

    for (const pair of assignDetections(pairs,[...this.tracks.keys()],detections.length)) {
      if (matchedTracks.has(pair.trackId) || matchedDetections.has(pair.detIndex)) {
        continue;
      }
      matchedTracks.add(pair.trackId);
      matchedDetections.add(pair.detIndex);

      const det = detections[pair.detIndex];
      const track = this.tracks.get(pair.trackId)!;
      const dt=Math.max(.02,(frame.t-track.lastSeenAt)/1000);
      updateVelocity(track.id, track.hipCenter, det.hipCenter, dt);
      track.landmarks = det.landmarks;
      track.hipCenter = det.hipCenter;
      track.bbox = det.bbox;
      track.lastSeenAt = frame.t;
      track.lostForMs = 0;
    }

    // Second pass for rapid downward fall drops (e.g. low-FPS devices where a
    // standing person drops to horizontal on the floor between two frames).
    const FALL_DROP_MAX_DY = 0.38;
    const FALL_DROP_MIN_DY = 0.10;
    const FALL_DROP_MAX_DX = 0.28;
    const fallPairs: MatchPair[] = [];
    for (const [trackId, track] of this.tracks.entries()) {
      if (matchedTracks.has(trackId)) continue;
      const trackW = Math.max(0.01, track.bbox.maxX - track.bbox.minX);
      const trackH = Math.max(0.01, track.bbox.maxY - track.bbox.minY);
      const trackAspect = (trackW * ar) / trackH;
      if (trackAspect > 1.0) continue; // Only bridge from previously upright tracks

      for (let i = 0; i < detections.length; i++) {
        if (matchedDetections.has(i)) continue;
        const det = detections[i];
        const detW = Math.max(0.01, det.bbox.maxX - det.bbox.minX);
        const detH = Math.max(0.01, det.bbox.maxY - det.bbox.minY);
        const detAspect = (detW * ar) / detH;
        const dx = Math.abs(det.hipCenter[0] - track.hipCenter[0]);
        const dy = det.hipCenter[1] - track.hipCenter[1];
        if (
          detAspect >= 1.15 &&
          dy >= FALL_DROP_MIN_DY &&
          dy <= FALL_DROP_MAX_DY &&
          dx <= FALL_DROP_MAX_DX
        ) {
          fallPairs.push({
            trackId,
            detIndex: i,
            dist: scaledDist(dx, dy),
            iou: computeIoU(track.bbox, det.bbox),
          });
        }
      }
    }

    fallPairs.sort((a, b) => a.dist - b.dist);
    for (const pair of assignDetections(fallPairs,[...this.tracks.keys()].filter(id=>!matchedTracks.has(id)),detections.length)) {
      if (matchedTracks.has(pair.trackId) || matchedDetections.has(pair.detIndex)) {
        continue;
      }
      matchedTracks.add(pair.trackId);
      matchedDetections.add(pair.detIndex);

      const det = detections[pair.detIndex];
      const track = this.tracks.get(pair.trackId)!;
      const dt=Math.max(.02,(frame.t-track.lastSeenAt)/1000);
      updateVelocity(track.id, track.hipCenter, det.hipCenter, dt);
      track.landmarks = det.landmarks;
      track.hipCenter = det.hipCenter;
      track.bbox = det.bbox;
      track.lastSeenAt = frame.t;
      track.lostForMs = 0;
    }

    // Age unmatched tracks and prune any lost beyond removeAfterMs
    for (const [trackId, track] of this.tracks.entries()) {
      if (matchedTracks.has(trackId)) continue;
      track.lostForMs = Math.max(0, frame.t - track.lastSeenAt);
      if (track.lostForMs > this.removeAfterMs) {
        this.tracks.delete(trackId);
        this.velocity.delete(trackId);
      }
    }

    // Spawn new stable tracks for unmatched detections
    for (let i = 0; i < detections.length; i++) {
      if (matchedDetections.has(i)) continue;
      const det = detections[i];
      const id = `p${this.nextId++}`;
      this.tracks.set(id, {
        id,
        landmarks: det.landmarks,
        hipCenter: det.hipCenter,
        bbox: det.bbox,
        lostForMs: 0,
        lastSeenAt: frame.t,
      });
    }

    return this.allTracks();
  }

  /** Returns all currently retained tracks (lostForMs <= 5000). */
  allTracks(): Track[] {
    return Array.from(this.tracks.values()).map((t) => ({
      ...t,
      hipCenter: [t.hipCenter[0], t.hipCenter[1]] as [number, number],
      bbox: { ...t.bbox },
    }));
  }

  /** Returns tracks matched in the most recent frame (lostForMs === 0). */
  visibleTracks(): Track[] {
    return this.allTracks().filter((t) => t.lostForMs === 0);
  }

  /** Returns tracks considered lost (lostForMs > 1500 ms and not yet removed). */
  lostTracks(): Track[] {
    return this.allTracks().filter((t) => t.lostForMs > TRACK_LOST_MS);
  }

  reset(): void {
    this.tracks.clear();
    this.velocity.clear();
    this.nextId = 1;
  }
}
