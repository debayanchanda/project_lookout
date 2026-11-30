import {describe,it,expect} from 'vitest';
import {TrackingContinuity} from './continuity';
import type {Track} from '@/types/app';
const person=(x=.5,y=.6):Track=>({id:'p1',landmarks:[],hipCenter:[x,y],bbox:{minX:x-.1,maxX:x+.1,minY:y-.2,maxY:y+.2},lastSeenAt:0,lostForMs:0});
describe('Tracking continuity',()=>{
 it('requests one uncertain review when an established person disappears inside the frame',()=>{
  const c=new TrackingContinuity(); c.update([person()],0,[]); c.update([person()],600,[]);
  expect(c.update([],2000,[])).toEqual([]);
  expect(c.update([],2700,[]).map(e=>e.type)).toEqual(['tracking_lost']);
  expect(c.update([],5000,[])).toEqual([]);
  expect(c.update([person()],5100,[]).map(e=>e.type)).toEqual(['tracking_restored']);
 });
 it('does not treat a side-edge exit or a marked doorway as an unexplained disappearance',()=>{
  for(const x of [.02,.98]){const c=new TrackingContinuity();c.update([person(x)],0,[]);c.update([person(x)],700,[]);expect(c.update([],3000,[])).toEqual([]);}
  const zones=[{id:'exit',name:'Door',type:'exit' as const,points:[[.4,.4],[.8,.4],[.8,.9],[.4,.9]] as [number,number][]}];
  const c=new TrackingContinuity();c.update([person()],0,zones);c.update([person()],700,zones);expect(c.update([],3000,zones)).toEqual([]);
 });
 it('does not infer a safe exit when someone disappears below the camera',()=>{
  const c=new TrackingContinuity(); c.update([person(.5,.97)],0,[]);c.update([person(.5,.97)],700,[]);expect(c.update([],3000,[])[0]?.type).toBe('tracking_lost');
 });
});
