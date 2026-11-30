import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelPort } from '@/ai/hybridClient';

const { generate, reserveCloud } = vi.hoisted(() => ({
  generate: vi.fn<ModelPort['generate']>(),
  reserveCloud: vi.fn(async () => true),
}));
vi.mock('@/data/firebase', () => ({ ai: {} }));
vi.mock('@/data/aiBudget', () => ({ reserveCloudUsage: reserveCloud }));
vi.mock('@/ai/useModelPreparation', () => ({
  useModelPreparation: () => ({ state: { status: 'ready', message: 'Model available' }, prepare: vi.fn() }),
}));
vi.mock('@/ai/hybridClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/ai/hybridClient')>(),
  createModelPorts: () => ({
    onDevice: { generate, defaultRoute: 'on_device' },
    cloud: { generate, defaultRoute: 'in_cloud' },
  }),
}));
import { AutoZones } from './AutoZones';

describe('AutoZones request lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    generate.mockReset().mockImplementation(() => new Promise(() => {}));
    reserveCloud.mockClear();
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('previews the captured frame with cloud checked, sends nothing until confirmed, and honors opt-out', async () => {
    const getFrame = vi.fn(async () => 'AAAA');
    generate.mockResolvedValue({ source: 'on_device', text: '{"zones":[]}' });
    render(<AutoZones getFrame={getFrame} onApply={vi.fn()} strictLocal={false} cloudAllowed homeId="home"/>);
    await act(async () => fireEvent.click(screen.getByRole('button', {name:'Suggest areas'})));
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Request suggestions for this frame');
    expect(screen.getByAltText('Current frame for area suggestions')).toHaveAttribute('src','data:image/jpeg;base64,AAAA');
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(generate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => fireEvent.click(screen.getByRole('button', {name:'Request suggestions'})));
    expect(getFrame).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(reserveCloud).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', {name:'Suggest areas'})));
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('button', {name:'Cancel'}));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('disables cloud confirmation in Strict local AI', async () => {
    render(<AutoZones getFrame={async () => 'AAAA'} onApply={vi.fn()} strictLocal cloudAllowed/>);
    await act(async () => fireEvent.click(screen.getByRole('button', {name:'Suggest areas'})));
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByRole('checkbox')).toBeDisabled();
  });

  it('requires approval of the visible resting outline before applying it', async () => {
    const apply = vi.fn();
    generate.mockResolvedValue({source:'on_device',text:JSON.stringify({zones:[{name:'Bed',type:'bed',confidence:'uncertain',points:[{x:.2,y:.4},{x:.8,y:.4},{x:.8,y:.7},{x:.2,y:.7}]}]})});
    render(<AutoZones getFrame={async () => 'AAAA'} onApply={apply}/>);
    await act(async () => fireEvent.click(screen.getByRole('button',{name:'Suggest areas'})));
    await act(async () => fireEvent.click(screen.getByRole('button',{name:'Request suggestions'})));
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Review suggested areas');
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Done reviewing'}));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Review suggested areas (1)'}));
    fireEvent.click(screen.getByRole('button',{name:'Use area'}));
    expect(apply).toHaveBeenCalledOnce();
    expect(apply.mock.calls[0][0][0].points[0][1]).toBeCloseTo(.36);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows elapsed time, cancels local work without cloud fallback, and allows retry', async () => {
    render(<AutoZones getFrame={async () => 'AAAA'} onApply={vi.fn()} strictLocal={false} cloudAllowed homeId="home" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Suggest areas' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Request suggestions' })));
    await act(async () => vi.advanceTimersByTimeAsync(25_000));
    expect(screen.getByText(/25s elapsed/)).toHaveTextContent('locally');
    expect(screen.getByRole('button', { name: /Reviewing this frame/ })).toBeDisabled();
    const firstSignal = generate.mock.calls[0][2].signal;
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Cancel area suggestions' })));
    expect(firstSignal.aborted).toBe(true);
    expect(screen.getByText('Area suggestions cancelled.')).toBeInTheDocument();
    expect(reserveCloud).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Suggest areas' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Request suggestions' })));
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][2].signal.aborted).toBe(false);
  });

  it('aborts when privacy changes and when the panel unmounts', async () => {
    const props = { getFrame: async () => 'AAAA', onApply: vi.fn() };
    const view = render(<AutoZones {...props} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Suggest areas' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Request suggestions' })));
    const firstSignal = generate.mock.calls[0][2].signal;
    await act(async () => view.rerender(<AutoZones {...props} privacy />));
    expect(firstSignal.aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'Suggest areas' })).toBeDisabled();
    view.rerender(<AutoZones {...props} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Suggest areas' })));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Request suggestions' })));
    const secondSignal = generate.mock.calls[1][2].signal;
    await act(async () => view.unmount());
    expect(secondSignal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
