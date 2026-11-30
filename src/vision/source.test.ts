import {afterEach,expect,it,vi} from 'vitest';
import {openSource, openWebRtcSource} from './source';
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
