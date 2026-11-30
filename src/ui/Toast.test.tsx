import {act,cleanup,render} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {Toast} from './Toast';
afterEach(()=>{cleanup();vi.useRealTimers();});
it('dismisses on schedule while camera frames keep replacing the callback',()=>{
 vi.useFakeTimers();const dismissed=vi.fn();
 const view=render(<Toast open message="Help gesture detected" durationMs={5000} onDismiss={()=>dismissed()}/>);
 for(let i=0;i<50;i++){act(()=>vi.advanceTimersByTime(100)); view.rerender(<Toast open message="Help gesture detected" durationMs={5000} onDismiss={()=>dismissed()}/>);}
 expect(dismissed).toHaveBeenCalledTimes(1);
});
