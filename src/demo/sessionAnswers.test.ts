import { expect, it } from 'vitest';
import { sessionAnswer } from './sessionAnswers';
import type { DetectorEvent } from '@/types/app';
const fall: DetectorEvent & {clipSecond:number} = {type:'possible_fall',trackId:'p1',t:10000,clipSecond:10};
it('never invents recovery from missing tracking or a different person', () => {
  const answer=sessionAnswer('Has the person got back up?', [fall,{type:'fall_resolved',trackId:'p2',t:20000}]);
  expect(answer).toContain('no sustained upright recovery');
  expect(answer).toContain('00:10');
});
it('finds the same person’s later recovery', () => {
  expect(sessionAnswer('Has the person got back up?', [fall,{type:'fall_resolved',trackId:'p1',t:20000}])).toContain('recorded an upright recovery');
});
it('states when the session has no evidence', () => {
  expect(sessionAnswer('What happened before the alert?',[])).toContain('No possible-fall');
  expect(sessionAnswer('What happened in the last minute?',[])).toContain('No movement observations');
  expect(sessionAnswer('What happened before the alert?',[fall])).toContain('no earlier observations');
});
it('leaves free-form questions to the actual question service', () => {
  expect(sessionAnswer('What did she eat?',[fall])).toBeNull();
});
