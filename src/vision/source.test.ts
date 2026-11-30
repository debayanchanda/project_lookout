import {afterEach,expect,it,vi} from 'vitest';
import {DEMO_BED_POINTS, openSource, openWebRtcSource} from './source';
import {pointInPolygon} from '@/detect/zones';
afterEach(()=>{
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function video() {
  const v=document.createElement('video');
  vi.spyOn(v,'load').mockImplementation(()=>{});
  vi.spyOn(v,'play').mockResolvedValue(undefined);
  vi.spyOn(v,'pause').mockImplementation(()=>{});
  return v;
}
it('keeps the guided bed outline off the walking and falling area beside it',()=>{
  expect(pointInPolygon([.4,.5],DEMO_BED_POINTS)).toBe(true);
  expect(pointInPolygon([.65,.55],DEMO_BED_POINTS)).toBe(false);
  expect(pointInPolygon([.4,.8],DEMO_BED_POINTS)).toBe(false);
});
it('selects a connected camera and discards a stream whose permission arrives after switching sources', async()=>{
  const stop=vi.fn();
  let resolve!: (s: unknown)=>void;
  const getUserMedia=vi.fn(()=>new Promise(r=>{resolve=r;}));
  vi.stubGlobal('navigator',{mediaDevices:{getUserMedia}});
  const v=video();
  const camera=openSource(v,'webcam','usb-camera');
  const rejected=expect(camera).rejects.toThrow('Camera source changed');
  expect(getUserMedia).toHaveBeenCalledWith({video:{width:{ideal:1280},height:{ideal:720},deviceId:{exact:'usb-camera'}},audio:false});
  const clip=openSource(v,'clip','fall');v.dispatchEvent(new Event('loadeddata'));
  await clip;
  resolve({getTracks:()=>[{stop}]});
  await rejected;
  expect(stop).toHaveBeenCalledOnce();
  expect(v.getAttribute('src')).toContain('fall.mp4');
});
it('cancels a pending load when the user selects another clip', async()=>{
  const v=video();
  const first=openSource(v,'clip','fall');
  const rejected=expect(first).rejects.toThrow('source changed');
  const second=openSource(v,'clip','daily-activity');
  v.dispatchEvent(new Event('loadeddata'));
  const handle=await second;
  await rejected;
  expect(v.getAttribute('src')).toContain('daily-activity.mp4');
  handle.stop();
  expect(v.getAttribute('src')).toBeNull();
});
it('a stale handle cannot clear the current video', async()=>{
  const v=video();
  const first=openSource(v,'clip','fall');v.dispatchEvent(new Event('loadeddata'));
  const old=await first;
  const second=openSource(v,'clip','daily-activity');v.dispatchEvent(new Event('loadeddata'));
  const current=await second;
  old.stop();
  expect(v.getAttribute('src')).toContain('daily-activity.mp4');
  current.stop();
});

it('terminates go2rtc WebRTC answer SDP with CRLF for Chrome setRemoteDescription', async()=>{
  const setRemoteDescription=vi.fn().mockResolvedValue(undefined);
  class FakePeerConnection {
    iceGatheringState='complete';
    localDescription={type:'offer',sdp:'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'};
    ontrack=null;
    addTransceiver=vi.fn();
    createOffer=vi.fn().mockResolvedValue(this.localDescription);
    setLocalDescription=vi.fn().mockResolvedValue(undefined);
    setRemoteDescription=setRemoteDescription;
    addEventListener=vi.fn();
    removeEventListener=vi.fn();
    close=vi.fn();
  }
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
    new Response('v=0\nm=video 9 UDP/TLS/RTP/SAVPF 96\na=candidate:1 1 udp 1 127.0.0.1 8555 typ host', {
      status: 201,
      headers: {'Content-Type': 'application/sdp'},
    }),
  ));

  const handle=await openWebRtcSource(video(), 'http://localhost:1984/api/webrtc?src=living_room');
  expect(setRemoteDescription).toHaveBeenCalledTimes(1);
  const arg=setRemoteDescription.mock.calls[0]?.[0] as {type:string;sdp:string};
  expect(arg.type).toBe('answer');
  expect(arg.sdp.endsWith('\r\n')).toBe(true);
  expect(arg.sdp).not.toMatch(/[^\r]\n/);
  handle.stop();
});

it('aborts hanging go2rtc WebRTC fetch on timeout and closes the peer connection', async () => {
  vi.useFakeTimers();
  const close = vi.fn();
  class FakePeerConnection {
    iceGatheringState = 'complete';
    localDescription = { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' };
    ontrack = null;
    addTransceiver = vi.fn();
    createOffer = vi.fn().mockResolvedValue(this.localDescription);
    setLocalDescription = vi.fn().mockResolvedValue(undefined);
    setRemoteDescription = vi.fn().mockResolvedValue(undefined);
    addEventListener = vi.fn();
    removeEventListener = vi.fn();
    close = close;
  }
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      }),
    ),
  );

  const p = openWebRtcSource(video(), 'http://localhost:1984/api/webrtc?src=living_room', {
    timeoutMs: 1000,
  });
  const caught = p.catch((err: unknown) => err);
  await vi.advanceTimersByTimeAsync(1100);
  const err = await caught;
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toMatch(/timed out/i);
  expect(close).toHaveBeenCalled();
  vi.useRealTimers();
});

it('cancels an in-flight WebRTC open when the user switches to another source', async () => {
  const close = vi.fn();
  let fetchAborted = false;
  let resolveFetchStarted!: () => void;
  const fetchStarted = new Promise<void>((r) => { resolveFetchStarted = r; });
  class FakePeerConnection {
    iceGatheringState = 'complete';
    localDescription = { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' };
    ontrack = null;
    addTransceiver = vi.fn();
    createOffer = vi.fn().mockResolvedValue(this.localDescription);
    setLocalDescription = vi.fn().mockResolvedValue(undefined);
    setRemoteDescription = vi.fn().mockResolvedValue(undefined);
    addEventListener = vi.fn();
    removeEventListener = vi.fn();
    close = close;
  }
  vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) => {
      resolveFetchStarted();
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          fetchAborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }),
  );

  const v = video();
  const rtcPromise = openSource(v, 'webrtc', 'http://localhost:1984/api/webrtc?src=living_room');
  const rejected = expect(rtcPromise).rejects.toThrow();
  await fetchStarted;
  const clipPromise = openSource(v, 'clip', 'fall');
  v.dispatchEvent(new Event('loadeddata'));
  await clipPromise;
  await rejected;
  expect(fetchAborted).toBe(true);
  expect(close).toHaveBeenCalled();
});
