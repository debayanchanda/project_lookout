export type MonitorCameraState = 'connecting' | 'online' | 'offline';

export interface CameraConnection {
  signal: AbortSignal;
  frameReceived(): void;
  disconnected(): void;
}

interface CameraMonitorOptions {
  connect(connection: CameraConnection): Promise<() => void>;
  onState(state: MonitorCameraState): void;
  retries: readonly number[];
  frameTimeoutMs?: number | false;
}

/** Owns the lifetime and backoff of a single camera. */
export function monitorCamera({ connect, onState, retries, frameTimeoutMs = 15000 }: CameraMonitorOptions) {
  let stopped = false;
  let controller: AbortController | undefined;
  let cleanup: (() => void) | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setInterval> | undefined;
  let retryIndex = 0;

  const disconnect = () => {
    clearInterval(watchdog);
    controller?.abort();
    controller = undefined;
    cleanup?.();
    cleanup = undefined;
  };

  const start = () => {
    if (stopped) return;
    const active = new AbortController();
    controller = active;
    let framesStarted = false;
    let lastFrameAt = Date.now();
    const failed = () => {
      if (active.signal.aborted || stopped) return;
      disconnect();
      onState('offline');
      const delay = retries[Math.min(retryIndex++, retries.length - 1)];
      if (delay !== undefined) retryTimer = setTimeout(start, delay);
    };

    onState('connecting');
    if (frameTimeoutMs !== false) {
      watchdog = setInterval(() => {
        if (document.hidden && framesStarted) {
          lastFrameAt = Date.now();
        } else if (Date.now() - lastFrameAt >= frameTimeoutMs) {
          failed();
        }
      }, Math.min(1000, frameTimeoutMs));
    }
    void connect({
      signal: active.signal,
      disconnected: failed,
      frameReceived: () => {
        if (active.signal.aborted || stopped) return;
        lastFrameAt = Date.now();
        retryIndex = 0;
        if (!framesStarted) {
          framesStarted = true;
          onState('online');
        }
      },
    }).then((dispose) => {
      if (active.signal.aborted || stopped) dispose();
      else cleanup = dispose;
    }).catch(failed);
  };

  start();
  return {
    stop() {
      stopped = true;
      clearTimeout(retryTimer);
      disconnect();
    },
  };
}
