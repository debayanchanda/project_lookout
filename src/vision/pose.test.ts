
import { afterEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(async () => ({ close: vi.fn() })),
  resolve: vi.fn(async () => ({})),
}));
vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { forVisionTasks: mocks.resolve },
  PoseLandmarker: { createFromOptions: mocks.create },
}));
import { createPoseRunner } from './pose';

afterEach(() => vi.restoreAllMocks());

it('uses CPU even when GPU initialization would succeed, and releases the model on stop', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const video = document.createElement('video');
  const runner = await createPoseRunner(video, { numPoses: 4 }, vi.fn());
  expect(mocks.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    runningMode: 'VIDEO',
    baseOptions: expect.objectContaining({ delegate: 'CPU' }),
  }));
  runner.stop();
  expect(runner.isRunning()).toBe(false);
  const model = await mocks.create.mock.results[0].value;
  expect(model.close).toHaveBeenCalledOnce();
});
