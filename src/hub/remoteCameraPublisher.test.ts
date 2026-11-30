import { afterEach, expect, it, vi } from 'vitest';
import { startRemoteCameraPublisher } from './remoteCameraPublisher';

const fakes = vi.hoisted(() => ({
  watch: new Map<string, (snapshot: unknown) => void>(),
  update: vi.fn(async () => {}),
  closePeer: vi.fn(),
  stopTrack: vi.fn(),
}));

vi.mock('@/data/firebase', () => ({ db: {}, functions: {}, storage: null }));
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async () => ({ data: { iceServers: [] } }),
}));
vi.mock('firebase/firestore', () => {
  const path = (parent: unknown, ...parts: string[]) =>
    [typeof parent === 'string' ? parent : '', ...parts].filter(Boolean).join('/');
  return {
    doc: path,
    collection: path,
    query: (ref: string) => ref,
    where: () => ({}),
    onSnapshot: (ref: string, _: unknown, cb: (snap: unknown) => void) => {
      fakes.watch.set(ref, cb);
      return () => fakes.watch.delete(ref);
    },
    updateDoc: fakes.update,
    getDocFromServer: async () => ({ exists: () => true }),
  };
});

const metadata = { fromCache: false };
const home = 'homes/home';
const send = (path: string, snapshot: object) =>
  fakes.watch.get(path)?.({ metadata, ...snapshot });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fakes.watch.clear();
});

it('closes the remote media when Strict local is activated on the running Hub', async () => {
  const source = {
    readyState: 'live',
    clone: () => ({ stop: fakes.stopTrack }),
  } as unknown as MediaStreamTrack;
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal('RTCPeerConnection', class {
    iceGatheringState = 'complete';
    localDescription = { sdp: 'answer' };
    addTrack() {}
    async setRemoteDescription() {}
    async createAnswer() { return { sdp: 'answer' }; }
    async setLocalDescription() {}
    close = fakes.closePeer;
  });
  let share = true;
  const stop = startRemoteCameraPublisher({
    homeId: 'home', hubId: 'lease', hubUid: 'hub', getTrack: () => source, canShare: () => share,
  });
  try {
    send(home, { data: () => ({ settings: { strictLocal: false } }) });
    send(`${home}/cameraAccess/settings`, { data: () => ({ remoteEnabled: true }) });
    send(`${home}/hubStatus/current`, { data: () => ({
      hubId: 'lease', hubUid: 'hub', state: 'monitoring', camera: 'ok', lastBeatAt: Date.now(),
    }) });
    send(`${home}/members`, { docs: [{ id: 'viewer' }] });
    send(`${home}/cameras`, { docs: [{ id: 'hall' }] });
    send(`${home}/cameraViews`, { docs: [{ id: 'session', data: () => ({
      cameraId: 'hall', viewerUid: 'viewer', offer: 'offer', expiresAt: Date.now() + 60_000,
    }) }] });
    await vi.waitFor(() => expect(fakes.update).toHaveBeenCalledWith(
      `${home}/cameraViews/session`, { answer: 'answer' },
    ));
    share = false;
    send(`${home}/members`, { docs: [{ id: 'viewer' }] });
    expect(fakes.closePeer).toHaveBeenCalledTimes(1);
    expect(fakes.stopTrack).toHaveBeenCalledTimes(1);
    expect(fakes.update).toHaveBeenLastCalledWith(`${home}/cameraViews/session`, { closed: true });
  } finally {
    stop();
  }
});
