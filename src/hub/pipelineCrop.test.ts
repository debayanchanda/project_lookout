import { describe, expect, it, vi } from 'vitest';
import type { HybridRouter } from '@/ai/router';
import { createAlertService } from '@/alerts/alertService';
import { CONFIG_DEFAULTS } from '@/data/config';
import { createMemoryRepos } from '@/data/repos';
import { FIXTURES } from '@/detect/__fixtures__';
import { createPrivacyController } from '@/hub/commandHandler';
import { createPipeline } from '@/hub/pipeline';
import { NoteWriter } from '@/timeline/notes';
import type { Clock, PoseFrame } from '@/types/app';
import { FOCUS_PROMPT_NOTE, type FrameFocus } from '@/vision/crop';
import { clearFeatureCache } from '@/vision/features';

function setup(frames: PoseFrame[], opts: { cropper?: boolean } = {}) {
  clearFeatureCache();
  let now = 0;
  const clock: Clock = { now: () => now, epochMs: () => 1_764_410_000_000 + now };
  const repos = createMemoryRepos();
  const privacy = createPrivacyController(null, clock);
  const checkFall = vi.fn<HybridRouter['checkFall']>(async () => ({ action: 'watch', decision: 'unconfirmed', steps: [] }));
  const router: HybridRouter = {
    checkFall,
    checkVisualRule: vi.fn(async () => ({ answer: 'unclear' as const, reason: '', steps: [] })),
    askText: vi.fn() as never,
    writeNote: vi.fn(async () => ({ route: 'pose_only' as const, steps: [], latencyMs: 0 })),
  };
  const focuses: FrameFocus[] = [];
  const grabFrame = vi.fn(async (req?: { focus?: FrameFocus }) => {
    if (req?.focus) focuses.push(req.focus);
    return req?.focus ? { base64: 'Q1VSUkVOVENST1A=', bytes: 10, focus: req.focus } : { base64: 'U0NFTkU=', bytes: 5 };
  });
  const cropFrame = vi.fn(async (_b: string, focus: FrameFocus) => ({ base64: 'SElTVENST1A=', bytes: 8, focus }));
  async function* source() {
    for (const f of frames) { now = f.t; yield f; }
  }
  const pipeline = createPipeline({
    clock,
    source: source(),
    router,
    alerts: createAlertService({
      repos, homeId: 'h', privacy, clock, notifyBrowser: false,
      getSettings: () => ({ cloudFramesAllowed: true, alertImagesEnabled: false, strictLocal: false }),
    }),
    noteWriter: new NoteWriter({ repos, homeId: 'h', clock }),
    repos,
    config: CONFIG_DEFAULTS,
    homeId: 'h',
    getZones: () => [],
    getPolicy: () => ({ cloudFramesAllowed: true, privacy: false, strictLocal: false, cloudCapReached: false, frameCapReached: false }),
    privacy,
    grabFrame,
    ...(opts.cropper === false ? {} : { cropFrame }),
  });
  return { pipeline, checkFall, focuses, cropFrame };
}

describe('pipeline person-centric framing', () => {
  it('sends cropped, outlined images of the fallen person for fall review', async () => {
    const { pipeline, checkFall, focuses, cropFrame } = setup(FIXTURES.two_people);
    await pipeline.start();

    expect(checkFall).toHaveBeenCalledTimes(1);
    const input = checkFall.mock.calls[0]![0];
    expect(input.poseContext).toContain(FOCUS_PROMPT_NOTE);
    // Every image is a crop: history crops first, current crop last.
    expect(input.frames.length).toBeGreaterThan(1);
    expect(input.frames.at(-1)).toBe('Q1VSUkVOVENST1A=');
    expect(input.frames.slice(0, -1).every(f => f === 'SElTVENST1A=')).toBe(true);
    expect(cropFrame).toHaveBeenCalled();
    // The crop is aimed at the person on the left (who fell), not the one standing on the right.
    const focus = focuses[0]!;
    expect(focus.rect.x + focus.rect.w / 2).toBeLessThan(0.5);
  });

  it('without a cropper keeps full-scene history and appends one focused image', async () => {
    const { pipeline, checkFall } = setup(FIXTURES.fall, { cropper: false });
    await pipeline.start();
    const input = checkFall.mock.calls[0]![0];
    expect(input.frames.at(-1)).toBe('Q1VSUkVOVENST1A=');
    expect(input.frames.at(-2)).toBe('U0NFTkU=');
    expect(input.poseContext).toContain('final image is cropped');
  });
});
