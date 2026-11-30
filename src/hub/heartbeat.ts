/**
 * Home Hub periodic heartbeat writer and clock-skew detection (Spec §10.6, §12.4, §13).
 */
import type { HubState, HubStatusDoc } from '@contract/types';
import type { Availability } from '@/types/app';
import type { LookoutRepos } from '@/data/repos';

export const HUB_VERSION = '0.1.0';
export const CLOCK_SKEW_THRESHOLD_MS = 120_000;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

export interface HeartbeatSnapshot {
  state: HubState;
  camera: 'ok' | 'offline' | 'paused';
  ai: Availability;
  fps: number;
}

export interface HeartbeatDeps {
  homeId: string;
  hubId: string;
  hubUid?: string;
  repos: LookoutRepos;
  getSnapshot: () => HeartbeatSnapshot;
  intervalMs?: number;
  version?: string;
  onError?: (err: unknown) => void;
}

export interface HeartbeatController {
  start(): void;
  beatNow(overrideState?: HubState): Promise<void>;
  stop(): void;
}

/**
 * Returns absolute clock skew between client epoch ms and server epoch ms.
 */
export function computeClockSkewMs(clientMs: number, serverMs: number): number {
  if (!Number.isFinite(clientMs) || !Number.isFinite(serverMs)) {
    return 0;
  }
  return Math.abs(clientMs - serverMs);
}

/**
 * Returns true if client clock differs from server clock by more than 2 minutes (§13).
 */
export function isClockSkewed(clientMs: number, serverMs: number): boolean {
  return computeClockSkewMs(clientMs, serverMs) > CLOCK_SKEW_THRESHOLD_MS;
}

function clampFps(fps: number): number {
  if (!Number.isFinite(fps) || fps < 0) return 0;
  return Math.min(240, Math.round(fps * 10) / 10);
}

/**
 * Creates a periodic Hub heartbeat controller writing `homes/{homeId}/hubStatus/current`.
 * Never throws on transient Firestore / network failures so monitoring continues uninterrupted.
 */
export function createHeartbeat(deps: HeartbeatDeps): HeartbeatController {
  const intervalMs = Math.max(1000, deps.intervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS);
  const version = deps.version ?? HUB_VERSION;

  let timerId: ReturnType<typeof setInterval> | null = null;
  let running = false;

  async function beatNow(overrideState?: HubState): Promise<void> {
    try {
      const snap = deps.getSnapshot();
      const payload: Omit<HubStatusDoc, 'lastBeatAt'> = {
        hubId: deps.hubId,
        ...(deps.hubUid ? { hubUid: deps.hubUid } : {}),
        state: overrideState ?? snap.state,
        camera: snap.camera,
        ai: {
          text: snap.ai.text,
          image: snap.ai.image,
        },
        fps: clampFps(snap.fps),
        version,
      };
      await deps.repos.hubStatus.beat(deps.homeId, payload);
    } catch (err) {
      deps.onError?.(err);
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      void beatNow();
      timerId = setInterval(() => {
        if (running) {
          void beatNow();
        }
      }, intervalMs);
    },

    beatNow,

    stop() {
      running = false;
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    },
  };
}
