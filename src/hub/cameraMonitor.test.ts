import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { monitorCamera, type CameraConnection } from './cameraMonitor';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function setupCamera() {
  let connection: CameraConnection | undefined;
  const cleanup = vi.fn();
  const onState = vi.fn();
  const connect = vi.fn(async (options: CameraConnection) => {
    connection = options;
    options.frameReceived();
    return cleanup;
  });
  const camera = monitorCamera({ connect, onState, retries: [100], frameTimeoutMs: 1000 });
  return { camera, connect, cleanup, onState, get connection() { return connection!; } };
}

describe('camera monitor', () => {
  it('reconnects the failed camera without tearing down a second feed', async () => {
    const livingRoom = setupCamera();
    const hallway = setupCamera();
    await vi.advanceTimersByTimeAsync(0);
    livingRoom.connection.disconnected();
    expect(livingRoom.onState).toHaveBeenLastCalledWith('offline');
    expect(livingRoom.cleanup).toHaveBeenCalledOnce();
    expect(hallway.cleanup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(livingRoom.connect).toHaveBeenCalledTimes(2);
    expect(livingRoom.onState).toHaveBeenLastCalledWith('online');
    expect(hallway.connect).toHaveBeenCalledOnce();
    livingRoom.camera.stop();
    hallway.camera.stop();
  });

  it('disposes a connection that finishes after its monitor stops', async () => {
    let finish: (cleanup: () => void) => void = () => {};
    const onState = vi.fn();
    const cleanup = vi.fn();
    const camera = monitorCamera({
      connect: () => new Promise((resolve) => { finish = resolve; }),
      onState,
      retries: [100],
    });
    camera.stop();
    finish(cleanup);
    await vi.advanceTimersByTimeAsync(5000);
    expect(cleanup).toHaveBeenCalledOnce();
    expect(onState).toHaveBeenCalledExactlyOnceWith('connecting');
  });
});
