import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
const model = vi.hoisted(() => ({ state: { status: 'downloadable', message: '' }, prepare: vi.fn() }));
vi.mock('@/ai/useModelPreparation', () => ({ useModelPreparation: () => model }));
import { GuidedTour, TOUR_STEPS, type GuidedTourProps } from './GuidedTour';
beforeEach(()=>{vi.useFakeTimers();Object.defineProperty(document,'hidden',{configurable:true,value:false});});
afterEach(()=>{cleanup();vi.useRealTimers();});
const props = ():GuidedTourProps=>({ready:true,error:null,hasAlert:false,clipEnded:false,run:vi.fn(),onPlayback:vi.fn(),onRestart:vi.fn(),onTakeControl:vi.fn()});
const tick=async(ms:number)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});};
it('uses real actions in order and waits for a detected alert before opening it',async()=>{
 const p=props();const view=render(<MemoryRouter><GuidedTour {...p}/></MemoryRouter>);
 fireEvent.click(screen.getByRole('button',{name:'Start demo'}));
 for(const step of TOUR_STEPS.slice(0,9)) await tick(step.ms+400);
 await tick(500);expect(p.run).toHaveBeenCalledWith('watch');
 await tick(2000);expect(p.run).not.toHaveBeenCalledWith('review');
 view.rerender(<MemoryRouter><GuidedTour {...p} hasAlert/></MemoryRouter>);
 await tick(400);await tick(3800);await tick(200);
 expect(p.run).toHaveBeenCalledWith('review');
 for(const step of TOUR_STEPS.slice(11)) await tick(step.ms+400);
 expect(p.run).toHaveBeenCalledWith('save-ack');expect(p.run).toHaveBeenCalledWith('question2');
 expect(screen.getByRole('heading',{name:'Ready to try it yourself?'})).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Try it yourself'}));expect(p.onTakeControl).toHaveBeenCalledOnce();
});
it('pauses without replaying actions and does not begin before the model is ready',async()=>{
 const p=props();const view=render(<MemoryRouter><GuidedTour {...p} ready={false}/></MemoryRouter>);
 fireEvent.click(screen.getByRole('button',{name:'Start demo'}));await tick(5000);expect(p.run).not.toHaveBeenCalled();
 view.rerender(<MemoryRouter><GuidedTour {...p}/></MemoryRouter>);await tick(500);
 fireEvent.click(screen.getByRole('button',{name:'Pause demo'}));await tick(6000);expect(p.run).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole('button',{name:'Resume demo'}));await tick(600);expect(p.run).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole('button',{name:'Restart demo'}));expect(p.onRestart).toHaveBeenCalledOnce();
});
it('stops with an honest failure when detection produces no incident',async()=>{
 const p=props();render(<MemoryRouter><GuidedTour {...p} clipEnded/></MemoryRouter>);
 fireEvent.click(screen.getByRole('button',{name:'Start demo'}));
 for(const step of TOUR_STEPS.slice(0,9)) await tick(step.ms+400);
 await tick(19000);expect(screen.getByText(/clip finished without an alert/)).toBeInTheDocument();
 expect(p.run).not.toHaveBeenCalledWith('review');
});
it('replaces Start with Restart and starts Nano preparation from the same click', () => {
 const p=props();render(<MemoryRouter><GuidedTour {...p}><button>Sandbox control</button></GuidedTour></MemoryRouter>);
 expect(screen.queryByRole('button',{name:'Restart demo'})).not.toBeInTheDocument();
 expect(screen.getByText('Sandbox control').closest('[inert]')).not.toBeNull();
 expect(screen.getByText(/Controls inside the frame are disabled/)).toBeInTheDocument();
 model.prepare.mockClear();
 fireEvent.click(screen.getByRole('button',{name:'Start demo'}));
 expect(model.prepare).toHaveBeenCalledOnce();
 expect(screen.queryByRole('button',{name:'Start demo'})).not.toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Restart demo'}));
 expect(p.onRestart).toHaveBeenCalledOnce();
});
it('resumes a restarted walkthrough automatically once the source is ready', async () => {
 const p=props();const view=render(<MemoryRouter><GuidedTour {...p} autoStart ready={false}/></MemoryRouter>);
 expect(screen.getByRole('button',{name:'Restart demo'})).toBeInTheDocument();
 await tick(1000);expect(p.run).not.toHaveBeenCalled();
 view.rerender(<MemoryRouter><GuidedTour {...p} autoStart/></MemoryRouter>);
 await tick(300);expect(p.run).toHaveBeenCalledWith('intro');
});
