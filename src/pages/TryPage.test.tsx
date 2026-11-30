import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import type { PeopleStore, PeopleState } from '@/people/types';
import type { TelemetryStore } from '@/ai/telemetry';

const mocks = vi.hoisted(() => ({ open:vi.fn(), pose:vi.fn(), router:vi.fn(), face:vi.fn() }));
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
vi.mock('@/people/usePeople', () => ({ useFaceRecognition:mocks.face }));
import { TryPage } from './TryPage';

const faceEnabled = (store: PeopleStore) => {
  let enabled = false;
  const stop = store.watch((state: PeopleState) => { enabled = state.enabled; });
  stop();
  return enabled;
};

beforeEach(() => {
  mocks.face.mockReset().mockReturnValue({state:{enabled:false,people:[],pending:[]},faces:[],status:'Off'});
  mocks.open.mockReset().mockResolvedValue({stop:vi.fn(),kind:'clip'});
  mocks.pose.mockReset().mockResolvedValue({stop:vi.fn()});
  mocks.router.mockReset().mockReturnValue({});
  vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(()=>{});
});
afterEach(() => {cleanup();vi.restoreAllMocks();});

it('opens bundled clips without consent, defaults Hybrid, and isolates source telemetry', async () => {
  render(<MemoryRouter><TryPage/></MemoryRouter>);
  await act(async () => {});
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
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


it('runs face recognition during the guided clip without requiring consent', async () => {
  const { container } = render(<MemoryRouter><TryPage guided/></MemoryRouter>);
  await waitFor(()=>expect(mocks.pose).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('region',{name:'Lookout demo browser'})).toBeInTheDocument();
  expect(screen.getByText('Hybrid AI · Provided demo clip')).toBeInTheDocument();
  expect(faceEnabled(mocks.face.mock.calls.at(-1)![0])).toBe(true);
  const video = container.querySelector('video')!;
  fireEvent.play(video);
  expect(mocks.face.mock.calls.at(-1)![3]).toBe(true);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.pause(video);
  expect(mocks.face.mock.calls.at(-1)![3]).toBe(false);
  expect(faceEnabled(mocks.face.mock.calls.at(-1)![0])).toBe(true);
});

it('asks separately for webcam and uploads before processing personal sources', async () => {
  render(<MemoryRouter><TryPage/></MemoryRouter>);
  await waitFor(()=>expect(mocks.pose).toHaveBeenCalledTimes(1));
  const clipStore = mocks.face.mock.calls.at(-1)![0];
  expect(faceEnabled(clipStore)).toBe(true);
  fireEvent.click(screen.getByRole('tab',{name:'Webcam'}));
  expect(screen.getByRole('dialog')).toHaveAccessibleName('Before we start');
  await act(async()=>{});
  expect(mocks.open).toHaveBeenCalledTimes(1);
  expect(mocks.face.mock.calls.at(-1)![3]).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Continue without faces'}));
  await waitFor(()=>expect(mocks.open).toHaveBeenCalledTimes(2));
  expect(mocks.open.mock.calls.at(-1)![1]).toBe('webcam');
  expect(faceEnabled(mocks.face.mock.calls.at(-1)![0])).toBe(false);
  fireEvent.click(screen.getByRole('tab',{name:'Demo clips'}));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await waitFor(()=>expect(mocks.open).toHaveBeenCalledTimes(3));
  fireEvent.click(screen.getByRole('tab',{name:'Upload clip'}));
  expect(screen.getByRole('dialog')).toHaveAccessibleName('Before we start');
  fireEvent.click(screen.getByRole('button',{name:'Enable faces and continue'}));
  const file = new File(['video'], 'my-video.mp4', {type:'video/mp4'});
  fireEvent.change(screen.getByLabelText('Upload local video clip'), {target:{files:[file]}});
  await waitFor(()=>expect(mocks.open).toHaveBeenCalledTimes(4));
  expect(mocks.open.mock.calls.at(-1)!.slice(1)).toEqual(['file',file]);
  expect(faceEnabled(mocks.face.mock.calls.at(-1)![0])).toBe(true);
  fireEvent.click(screen.getByRole('tab',{name:'Webcam'}));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await waitFor(()=>expect(mocks.open).toHaveBeenCalledTimes(5));
  expect(faceEnabled(mocks.face.mock.calls.at(-1)![0])).toBe(false);
});

it('opens Try it yourself on the sandbox route with no demo consent prompt', async () => {
  render(<MemoryRouter initialEntries={['/demo']}><Routes><Route path="/demo" element={<TryPage guided/>}/><Route path="/try" element={<TryPage/>}/></Routes></MemoryRouter>);
  await waitFor(()=>expect(mocks.pose).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button',{name:'Try it yourself'}));
  await waitFor(()=>expect(screen.queryByRole('region',{name:'Lookout demo browser'})).not.toBeInTheDocument());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('tab',{name:'Demo clips'})).toHaveAttribute('aria-selected','true');
});
