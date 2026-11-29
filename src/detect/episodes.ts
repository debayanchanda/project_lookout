/**
 * Episode ID generation and lifecycle manager for fall / safety episodes.
 */
import type { Episode, EpisodeStatus } from '@/types/app';

let fallbackCounter = 0;

export function createEpisodeId(prefix = 'ep'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  fallbackCounter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${fallbackCounter}_${rand}`;
}

export interface OpenEpisodeInput {
  id?: string;
  trackId: string;
  openedAt: number;
  detectedAt: number;
  lastPosition: [number, number];
  zone?: string;
  poseScore: number;
  poseContext: string;
  status?: EpisodeStatus;
  alertId?: string;
  reason: Episode['reason'];
}

export class EpisodeManager {
  private readonly episodes = new Map<string, Episode>();

  open(input: OpenEpisodeInput): Episode {
    const id = input.id ?? createEpisodeId();
    const episode: Episode = {
      id,
      trackId: input.trackId,
      openedAt: input.openedAt,
      detectedAt: input.detectedAt,
      lastPosition: [input.lastPosition[0], input.lastPosition[1]],
      zone: input.zone,
      poseScore: input.poseScore,
      poseContext: input.poseContext,
      status: input.status ?? 'open',
      alertId: input.alertId,
      reason: input.reason,
    };
    this.episodes.set(id, episode);
    return { ...episode, lastPosition: [...episode.lastPosition] };
  }

  get(id: string): Episode | undefined {
    const ep = this.episodes.get(id);
    return ep ? { ...ep, lastPosition: [...ep.lastPosition] } : undefined;
  }

  getByTrack(trackId: string): Episode | undefined {
    for (const ep of this.episodes.values()) {
      if (ep.trackId === trackId && ep.status !== 'resolved') {
        return { ...ep, lastPosition: [...ep.lastPosition] };
      }
    }
    return undefined;
  }

  getActive(): Episode[] {
    const list: Episode[] = [];
    for (const ep of this.episodes.values()) {
      if (ep.status !== 'resolved') {
        list.push({ ...ep, lastPosition: [...ep.lastPosition] });
      }
    }
    return list;
  }

  findNearbyActive(pos: [number, number], maxDist: number): Episode | undefined {
    let best: Episode | undefined;
    let bestDist = Infinity;
    for (const ep of this.episodes.values()) {
      if (ep.status === 'resolved') continue;
      const dist = Math.hypot(
        ep.lastPosition[0] - pos[0],
        ep.lastPosition[1] - pos[1],
      );
      if (dist <= maxDist && dist < bestDist) {
        bestDist = dist;
        best = ep;
      }
    }
    return best ? { ...best, lastPosition: [...best.lastPosition] } : undefined;
  }

  reassignTrack(
    episodeId: string,
    newTrackId: string,
    pos?: [number, number],
  ): Episode | undefined {
    const ep = this.episodes.get(episodeId);
    if (!ep) return undefined;
    ep.trackId = newTrackId;
    if (pos) {
      ep.lastPosition = [pos[0], pos[1]];
    }
    return { ...ep, lastPosition: [...ep.lastPosition] };
  }

  updatePosition(
    episodeId: string,
    pos: [number, number],
    zone?: string,
  ): Episode | undefined {
    const ep = this.episodes.get(episodeId);
    if (!ep) return undefined;
    ep.lastPosition = [pos[0], pos[1]];
    if (zone !== undefined) {
      ep.zone = zone;
    }
    return { ...ep, lastPosition: [...ep.lastPosition] };
  }

  updateStatus(
    episodeId: string,
    status: EpisodeStatus,
    patch?: Partial<Pick<Episode, 'alertId' | 'poseContext' | 'poseScore'>>,
  ): Episode | undefined {
    const ep = this.episodes.get(episodeId);
    if (!ep) return undefined;
    ep.status = status;
    if (patch?.alertId !== undefined) ep.alertId = patch.alertId;
    if (patch?.poseContext !== undefined) ep.poseContext = patch.poseContext;
    if (patch?.poseScore !== undefined) ep.poseScore = patch.poseScore;
    return { ...ep, lastPosition: [...ep.lastPosition] };
  }

  resolve(episodeId: string): Episode | undefined {
    return this.updateStatus(episodeId, 'resolved');
  }

  pruneResolved(now: number, maxAgeMs = 3_600_000): void {
    for (const [id, ep] of this.episodes.entries()) {
      if (ep.status === 'resolved' && now - ep.openedAt > maxAgeMs) {
        this.episodes.delete(id);
      }
    }
  }

  clear(): void {
    this.episodes.clear();
  }
}
