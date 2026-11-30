import {afterEach,expect,it,vi} from 'vitest';
import {DEMO_BED_POINTS, openSource} from './source';
import {pointInPolygon} from '@/detect/zones';
afterEach(()=>{vi.restoreAllMocks(); vi.unstubAllGlobals();});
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
