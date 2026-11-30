import { collection, doc, getDocFromServer, onSnapshot, query, updateDoc, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '@/data/firebase';
import { timestampToMs } from '@/data/repos';

interface PublisherOptions {
  homeId: string;
  hubId: string;
  hubUid: string;
  getTrack(cameraId: string): MediaStreamTrack | null;
  canShare(): boolean;
}

interface View {
  cameraId: string;
  viewerUid: string;
  offer: string;
  expiresAt: number;
}

interface Connection {
  source: MediaStreamTrack;
  track: MediaStreamTrack;
  pc?: RTCPeerConnection;
}

export function startRemoteCameraPublisher({ homeId, hubId, hubUid, getTrack, canShare }: PublisherOptions): () => void {
  const firestore = db;
  if (!firestore || !functions || typeof RTCPeerConnection === 'undefined') return () => {};

  const home = doc(firestore, 'homes', homeId);
  const requests = collection(home, 'cameraViews');
  const iceForPublisher = httpsCallable<{ homeId: string; sessionId: string }, { iceServers: RTCIceServer[] }>(
    functions, 'getRemoteCameraIce',
  );
  const views = new Map<string, View>();
  const connections = new Map<string, Connection>();
  const ended = new Set<string>();
  let optedIn = false;
  let canViewHome = false;
  let privacyUntil = 0;
  let activeLeaseUntil = 0;
  let members = new Set<string>();
  let cameras = new Set<string>();
  let stopped = false;

  function close(id: string) {
    const connection = connections.get(id);
    connections.delete(id);
    connection?.pc?.close();
    connection?.track.stop();
  }

  function finish(id: string) {
    close(id);
    if (!views.delete(id)) return;
    ended.add(id);
    void updateDoc(doc(requests, id), { closed: true }).catch(() => {});
  }

  function canStream(view: View): boolean {
    return !stopped && optedIn && canViewHome && canShare() && activeLeaseUntil > Date.now()
      && privacyUntil <= Date.now() && view.expiresAt > Date.now()
      && members.has(view.viewerUid) && cameras.has(view.cameraId);
  }

  async function answer(id: string, view: View, source: MediaStreamTrack) {
    const connection: Connection = { source, track: source.clone() };
    connections.set(id, connection);
    try {
      const { data } = await iceForPublisher({ homeId, sessionId: id });
      if (connections.get(id) !== connection) return;
      if (!canStream(view) || getTrack(view.cameraId) !== source) {
        finish(id);
        return;
      }
      const pc = new RTCPeerConnection({ iceServers: data.iceServers });
      connection.pc = pc;
      pc.addTrack(connection.track, new MediaStream([connection.track]));
      await pc.setRemoteDescription({ type: 'offer', sdp: view.offer });
      await pc.setLocalDescription(await pc.createAnswer());
      await waitForCandidates(pc);
      if (connections.get(id) !== connection) return;
      if (!canStream(view) || getTrack(view.cameraId) !== source || !pc.localDescription?.sdp) {
        finish(id);
        return;
      }
      await updateDoc(doc(requests, id), { answer: pc.localDescription.sdp });
    } catch {
      finish(id);
    }
  }

  function sync() {
    for (const [id, view] of views) {
      const active = connections.get(id);
      if (view.expiresAt <= Date.now() || (active && !canStream(view))) {
        finish(id);
        continue;
      }
      if (!canStream(view)) continue;
      const source = getTrack(view.cameraId);
      if (active) {
        if (source !== active.source || source.readyState !== 'live' || active.pc?.connectionState === 'failed') {
          finish(id);
        }
      } else if (source?.readyState === 'live' && connections.size < 4) {
        void answer(id, view, source);
      }
    }
  }

  const metadata = { includeMetadataChanges: true };
  const subscriptions = [
    onSnapshot(home, metadata, (snap) => {
      const data = snap.data();
      canViewHome = !snap.metadata.fromCache && data?.settings?.strictLocal === false;
      privacyUntil = timestampToMs(data?.privacyUntil) ?? 0;
      sync();
    }, () => { canViewHome = false; sync(); }),
    onSnapshot(doc(home, 'cameraAccess', 'settings'), metadata, (snap) => {
      optedIn = !snap.metadata.fromCache && snap.data()?.remoteEnabled === true;
      sync();
    }, () => { optedIn = false; sync(); }),
    onSnapshot(doc(home, 'hubStatus', 'current'), metadata, (snap) => {
      const lease = snap.data();
      activeLeaseUntil = !snap.metadata.fromCache && lease?.hubId === hubId && lease.hubUid === hubUid
        && (lease.state === 'monitoring' || lease.state === 'limited') && lease.camera !== 'paused'
        ? (timestampToMs(lease.lastBeatAt) ?? 0) + 120_000 : 0;
      sync();
    }, () => { activeLeaseUntil = 0; sync(); }),
    onSnapshot(collection(home, 'members'), metadata, (snap) => {
      members = new Set(snap.metadata.fromCache ? [] : snap.docs.map(({ id }) => id));
      sync();
    }, () => { members.clear(); sync(); }),
    onSnapshot(collection(home, 'cameras'), metadata, (snap) => {
      cameras = new Set(snap.metadata.fromCache ? [] : snap.docs.map(({ id }) => id));
      sync();
    }, () => { cameras.clear(); sync(); }),
    onSnapshot(query(requests, where('hubId', '==', hubId), where('hubUid', '==', hubUid), where('closed', '==', false)),
      metadata,
      (snap) => {
        const ids = new Set(snap.metadata.fromCache ? [] : snap.docs.map(({ id }) => id));
        if (!snap.metadata.fromCache) {
          for (const id of ended) if (!ids.has(id)) ended.delete(id);
        }
        for (const id of views.keys()) {
          if (!ids.has(id)) {
            close(id);
            views.delete(id);
          }
        }
        if (snap.metadata.fromCache) return;
        for (const item of snap.docs) {
          const data = item.data();
          if (ended.has(item.id) || (!connections.has(item.id) && data.answer)
              || typeof data.cameraId !== 'string' || typeof data.viewerUid !== 'string'
              || typeof data.offer !== 'string') continue;
          views.set(item.id, {
            cameraId: data.cameraId,
            viewerUid: data.viewerUid,
            offer: data.offer,
            expiresAt: timestampToMs(data.expiresAt) ?? 0,
          });
        }
        sync();
      }, () => { for (const id of views.keys()) finish(id); }),
  ];
  const timer = setInterval(sync, 1000);
  const authorizationCheck = setInterval(() => {
    for (const [id, connection] of connections) {
      const view = views.get(id);
      if (view) {
        void getDocFromServer(doc(home, 'members', view.viewerUid)).then((snapshot) => {
          if (!snapshot.exists() && connections.get(id) === connection) finish(id);
        }, () => { if (connections.get(id) === connection) finish(id); });
      }
    }
  }, 15_000);

  return () => {
    stopped = true;
    clearInterval(timer);
    clearInterval(authorizationCheck);
    for (const unsubscribe of subscriptions) unsubscribe();
    for (const id of views.keys()) finish(id);
  };
}

function waitForCandidates(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timeout);
      pc.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const timeout = setTimeout(finish, 8000);
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}
