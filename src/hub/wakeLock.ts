/**
 * Screen Wake Lock wrapper for the Home Hub (Spec §18.12, S1).
 * Safely degrades on unsupported browsers and automatically re-acquires
 * when the Hub tab returns to the foreground while enabled.
 */

export interface WakeLockController {
  request(): Promise<boolean>;
  release(): Promise<void>;
  isActive(): boolean;
}

interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

export function createWakeLockController(): WakeLockController {
  let sentinel: WakeLockSentinelLike | null = null;
  let enabled = false;
  let listeningVisibility = false;

  const isActive = (): boolean => Boolean(sentinel && !sentinel.released);

  const onSentinelRelease = () => {
    if (sentinel?.released) {
      sentinel = null;
    }
  };

  const acquire = async (): Promise<boolean> => {
    if (isActive()) {
      return true;
    }

    const nav =
      typeof navigator !== 'undefined'
        ? (navigator as unknown as NavigatorWithWakeLock)
        : undefined;

    if (!nav?.wakeLock || typeof nav.wakeLock.request !== 'function') {
      return false;
    }

    try {
      const next = await nav.wakeLock.request('screen');
      if (!enabled) {
        // Released while request was in flight.
        await next.release().catch(() => {});
        return false;
      }
      sentinel = next;
      sentinel.addEventListener?.('release', onSentinelRelease);
      return !sentinel.released;
    } catch {
      sentinel = null;
      return false;
    }
  };

  const onVisibilityChange = () => {
    if (!enabled) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void acquire();
    }
  };

  const attachVisibilityListener = () => {
    if (listeningVisibility || typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', onVisibilityChange);
    listeningVisibility = true;
  };

  const detachVisibilityListener = () => {
    if (!listeningVisibility || typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    listeningVisibility = false;
  };

  return {
    async request(): Promise<boolean> {
      enabled = true;
      attachVisibilityListener();
      return acquire();
    },

    async release(): Promise<void> {
      enabled = false;
      detachVisibilityListener();
      const current = sentinel;
      sentinel = null;
      if (current) {
        current.removeEventListener?.('release', onSentinelRelease);
        try {
          await current.release();
        } catch {
          // Ignore errors if already released by the browser.
        }
      }
    },

    isActive,
  };
}
