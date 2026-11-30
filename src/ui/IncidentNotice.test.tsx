import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { IncidentNotice } from './IncidentNotice';
afterEach(()=>{cleanup();vi.useRealTimers();});
it('keeps the incident action available across camera rerenders, then dismisses once',()=>{
  vi.useFakeTimers();const open=vi.fn(),dismiss=vi.fn();
  const view=render(<IncidentNotice title="Possible fall" preview onOpen={open} onDismiss={dismiss}/>);
  act(()=>vi.advanceTimersByTime(10000));
  view.rerender(<IncidentNotice title="Possible fall" preview onOpen={open} onDismiss={()=>dismiss()}/>);
  fireEvent.click(screen.getByRole('button',{name:'See the caregiver view'}));
  expect(open).toHaveBeenCalledOnce();
  act(()=>vi.advanceTimersByTime(5000));
  expect(dismiss).toHaveBeenCalledOnce();
});
