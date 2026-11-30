import {afterEach,expect,it,vi} from 'vitest';
import {openSource} from './source';
afterEach(()=>vi.restoreAllMocks());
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
