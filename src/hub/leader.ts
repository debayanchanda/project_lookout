/**
 * Single active Hub coordination: stable local hubId, same-machine Web Locks
 * election, and cross-machine Firestore lease inspection (Spec §12.4, S13).
 */
import type { HubStatusDoc } from '@contract/types';
import { timestampToMs } from '@/data/repos';

export const HUB_ID_STORAGE_KEY = 'lookout_hub_id';
export const HUB_LEADER_LOCK_NAME = 'lookout-hub-leader';
export const HUB_LEASE_TTL_MS = 120_000;

export interface HubLeadershipHandle {
  acquired: boolean;
  release(): void;
}

let fallbackMemoryHubId: string | null = null;

function generateHubId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `hub_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `hub_${ts}_${rand}`;
}

/**
 * Returns a stable hubId persisted in `localStorage` under `'lookout_hub_id'`,
 * with a safe in-memory fallback for SSR, private windows, or unit tests.
 */
export function getOrCreateHubId(): string {
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = localStorage.getItem(HUB_ID_STORAGE_KEY);
      if (existing && existing.trim().length > 0) {
        return existing.trim();
      }
      const created = generateHubId();
      try {
        localStorage.setItem(HUB_ID_STORAGE_KEY, created);
      } catch {
        // Ignore storage quota or security errors.
      }
      return created;
    }
  } catch {
    // localStorage access threw (e.g. blocked storage in sandboxed context).
  }

  if (!fallbackMemoryHubId) {
    fallbackMemoryHubId = generateHubId();
  }
  return fallbackMemoryHubId;
}

/**
 * Attempts to acquire exclusive Hub leadership across browser tabs on the same
 * machine using the Web Locks API (`ifAvailable: true`).
 *
 * If `navigator.locks` is unavailable, gracefully resolves `{ acquired: true, release: () => {} }`.
 */
export async function acquireHubLeadership(
  lockName: string = HUB_LEADER_LOCK_NAME,
): Promise<HubLeadershipHandle> {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const locks = nav?.locks;

  if (!locks || typeof locks.request !== 'function') {
    return {
      acquired: true,
      release: () => {},
    };
  }

  return new Promise<HubLeadershipHandle>((resolve) => {
    let settled = false;
    const finish = (handle: HubLeadershipHandle) => {
      if (settled) return;
      settled = true;
      resolve(handle);
    };

    try {
      const reqPromise = locks.request(
        lockName,
        { ifAvailable: true },
        (lock) => {
          if (!lock) {
            finish({
              acquired: false,
              release: () => {},
            });
            return;
          }

          return new Promise<void>((releaseLock) => {
            let released = false;
            const release = () => {
              if (released) return;
              released = true;
              releaseLock();
            };
            finish({ acquired: true, release });
          });
        },
      );

      // Avoid unhandled rejection if Web Locks fails (e.g. insecure origin).
      reqPromise.catch(() => {
        finish({
          acquired: true,
          release: () => {},
        });
      });
    } catch {
      finish({
        acquired: true,
        release: () => {},
      });
    }
  });
}

/**
 * Returns true if Firestore `hubStatus/current` shows a different Hub actively
 * holding the lease (a heartbeat within the last 2 minutes).
 */
export function isLeaseHeldByOtherHub(
  status: HubStatusDoc | null,
  myHubId: string,
  nowMs: number = Date.now(),
): boolean {
  if (!status || !status.hubId || status.hubId === myHubId) {
    return false;
  }

  const lastBeatMs = timestampToMs(status.lastBeatAt);
  if (lastBeatMs === undefined) {
    return false;
  }

  const ageMs = nowMs - lastBeatMs;
  return ageMs <= HUB_LEASE_TTL_MS;
}
