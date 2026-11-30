import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { TelemetryStore } from '@/ai/telemetry';

const mocks = vi.hoisted(() => ({ open:vi.fn(), pose:vi.fn(), router:vi.fn() }));
vi.mock('@/data/firebase', () => ({ ai:null, db:null, auth:null, functions:null, storage:null }));
vi.mock('@/data/config', async original => ({ ...await original<typeof import('@/data/config')>(), loadConfig:async () => (await original<typeof import('@/data/config')>()).CONFIG_DEFAULTS }));
vi.mock('@/ai/availability', () => ({ getAvailability:async () => ({text:'unavailable',image:'unavailable'}) }));
vi.mock('@/ai/useModelPreparation', () => ({ useModelPreparation:() => ({state:{status:'unavailable',message:'Unavailable'},prepare:vi.fn()}) }));
vi.mock('@/ai/hybridClient', async original => ({...await original<typeof import('@/ai/hybridClient')>(),createModelPorts:()=>({})}));
vi.mock('@/ai/router', () => ({ createHybridRouter:mocks.router }));
vi.mock('@/vision/source', async original => ({...await original<typeof import('@/vision/source')>(),openSource:mocks.open}));
vi.mock('@/vision/pose', () => ({ preloadPoseModel:async () => {},createPoseRunner:mocks.pose }));
vi.mock('@/hub/pipeline', () => ({ createPipeline:() => ({start:vi.fn(),stop:vi.fn()}) }));
vi.mock('@/ui/StickFigureCanvas', () => ({StickFigureCanvas:()=>null}));
import { TryPage } from './TryPage';

beforeEach(() => {
  mocks.open.mockReset().mockResolvedValue({stop:vi.fn(),kind:'clip'});
  mocks.pose.mockReset().mockResolvedValue({stop:vi.fn()});
  mocks.router.mockReset().mockReturnValue({});
  vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
});
afterEach(() => {cleanup();vi.restoreAllMocks();});

it('blocks source and pose processing until the initial choice, defaults Hybrid, and isolates source telemetry', async () => {
  render(<MemoryRouter><TryPage/></MemoryRouter>);
  await act(async () => {});
  expect(screen.getByRole('dialog')).toHaveAccessibleName('Before we start');
  expect(mocks.open).not.toHaveBeenCalled();
  expect(mocks.pose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Continue without faces'}));
  await waitFor(()=>expect(mocks.pose).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('radio',{name:'Hybrid AI'})).toHaveAttribute('aria-checked','true');
  const oldTelemetry = mocks.router.mock.calls.at(-1)![0].telemetry as TelemetryStore;
  act(()=>oldTelemetry.record({task:'zone_suggestion',route:'in_cloud',at:Date.now()}));
  expect(screen.getByText('Cloud attempts').nextSibling).toHaveTextContent('1');
  fireEvent.change(screen.getByRole('combobox',{name:'Choose demo clip'}),{target:{value:'daily-activity'}});
  await waitFor(()=>expect(mocks.pose).toHaveBeenCalledTimes(2));
  expect(screen.getByText('Cloud attempts').nextSibling).toHaveTextContent('0');
  act(()=>oldTelemetry.record({task:'zone_suggestion',route:'in_cloud',at:Date.now()}));
  expect(screen.getByText('Cloud attempts').nextSibling).toHaveTextContent('0');
  expect(screen.getByRole('radio',{name:'Hybrid AI'})).toHaveAttribute('aria-checked','true');
});

it('keeps the guided animation gated until the same startup choice', async () => {
  render(<MemoryRouter><TryPage guided/></MemoryRouter>);
  await act(async () => {});
  expect(mocks.open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Continue without faces'}));
  await waitFor(()=>expect(mocks.pose).toHaveBeenCalledTimes(1));
  expect(screen.getByText(/Live walkthrough/)).toHaveTextContent('hybrid AI');
});
