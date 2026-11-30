import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Part } from 'firebase/ai';
import { CONFIG_DEFAULTS } from '@/data/config';
import type { Availability, Clock, Policy } from '@/types/app';
import type { ModelPort, ModelPorts } from './hybridClient';
import { OnDeviceQueue } from './queue';
import { createHybridRouter } from './router';
import { TelemetryStore } from './telemetry';

function createClock(): Clock {
  let t = 1000;
  let epoch = 1_700_000_000_000;
  return {
    now: () => {
      t += 50;
      return t;
    },
    epochMs: () => {
      epoch += 50;
      return epoch;
    },
  };
}

function makeFakePort(
  source: 'on_device' | 'in_cloud',
  responses: Array<string | Error | (() => Promise<string>)>,
): ModelPort & { calls: Array<{ task: string; parts: Part[] }> } {
  const calls: Array<{ task: string; parts: Part[] }> = [];
  let idx = 0;
  return {
    defaultRoute: source,
    calls,
    async generate(task, parts) {
      calls.push({ task, parts });
      const item =
        responses[Math.min(idx++, Math.max(0, responses.length - 1))];
      if (item instanceof Error) {
        throw item;
      }
      if (typeof item === 'function') {
        return { text: await item(), source };
      }
      return { text: item ?? '', source };
    },
  };
}

const DEFAULT_POLICY: Policy = {
  cloudFramesAllowed: true,
  privacy: false,
  strictLocal: false,
  cloudCapReached: false,
  frameCapReached: false,
};

const READY_AVAIL: Availability = { text: 'ready', image: 'ready' };
const UNAVAIL: Availability = { text: 'unavailable', image: 'unavailable' };

const FALL_JSON = (scene: string, reason = 'observed') =>
  JSON.stringify({ scene, reason });

const SAMPLE_FRAMES = ['A'.repeat(400), 'B'.repeat(400), 'C'.repeat(400)];

describe('createHybridRouter - checkFall (table-driven)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const cases: Array<{
    name: string;
    availability: Availability;
    onDeviceResponses: Array<string | Error>;
    cloudResponses: Array<string | Error>;
    poseScore: number;
    policy?: Partial<Policy>;
    expectedAction: 'alert' | 'watch';
    expectedDecision?: string;
    expectedLastReason?: string;
    expectedCloudCalls: number;
    expectedOnDeviceCalls?: number;
  }> = [
    {
      name: 'on-device reviews chronological context as fallen -> alert confirmed_on_device, 0 cloud calls',
      availability: READY_AVAIL,
      onDeviceResponses: [
        FALL_JSON('fallen'),
        FALL_JSON('fallen'),
        FALL_JSON('fallen'),
      ],
      cloudResponses: [],
      poseScore: 0.9,
      expectedAction: 'alert',
      expectedDecision: 'confirmed_on_device',
      expectedLastReason: undefined,
      expectedCloudCalls: 0,
      expectedOnDeviceCalls: 1,
    },
    {
      name: 'local context unclear -> escalate unclear; cloud fallen -> confirmed_in_cloud',
      availability: READY_AVAIL,
      onDeviceResponses: [
        FALL_JSON('unclear'),
      ],
      cloudResponses: [FALL_JSON('fallen', 'Person lying on kitchen floor')],
      poseScore: 0.85,
      expectedAction: 'alert',
      expectedDecision: 'confirmed_in_cloud',
      expectedLastReason: 'unclear',
      expectedCloudCalls: 1,
    },
    {
      name: 'local context no_person -> escalate unclear; cloud fallen -> confirmed_in_cloud',
      availability: READY_AVAIL,
      onDeviceResponses: [FALL_JSON('no_person')],
      cloudResponses: [FALL_JSON('fallen')],
      poseScore: 0.7,
      expectedAction: 'alert',
      expectedDecision: 'confirmed_in_cloud',
      expectedLastReason: 'unclear',
      expectedCloudCalls: 1,
    },
    {
      name: 'local context contradicts CV -> escalate disagreement',
      availability: READY_AVAIL,
      onDeviceResponses: [
        FALL_JSON('sat_down_on_purpose'),
      ],
      cloudResponses: [FALL_JSON('fallen')],
      poseScore: 0.75,
      expectedAction: 'alert',
      expectedDecision: 'confirmed_in_cloud',
      expectedLastReason: 'disagrees_with_pose',
      expectedCloudCalls: 1,
    },
    {
      name: 'all sat_down_on_purpose + poseScore 0.9 -> disagrees_with_pose; cloud says sat -> alert check_in',
      availability: READY_AVAIL,
      onDeviceResponses: [
        FALL_JSON('sat_down_on_purpose'),
        FALL_JSON('sat_down_on_purpose'),
        FALL_JSON('sat_down_on_purpose'),
      ],
      cloudResponses: [FALL_JSON('sat_down_on_purpose', 'Sitting on floor mat')],
      poseScore: 0.9,
      expectedAction: 'alert',
      expectedDecision: 'check_in',
      expectedLastReason: 'disagrees_with_pose',
      expectedCloudCalls: 1,
    },
    {
      name: 'local sitting + weak CV incident -> cloud confirmation',
      availability: READY_AVAIL,
      onDeviceResponses: [
        FALL_JSON('sat_down_on_purpose'),
        FALL_JSON('sat_down_on_purpose'),
        FALL_JSON('sat_down_on_purpose'),
      ],
      cloudResponses: [FALL_JSON('sat_down_on_purpose')],
      poseScore: 0.5,
      expectedAction: 'watch',
      expectedDecision: undefined,
      expectedLastReason: 'disagrees_with_pose',
      expectedCloudCalls: 1,
    },
    {
      name: 'actual local unavailability -> recorded failure -> cloud',
      availability: UNAVAIL,
      onDeviceResponses: [new Error('on-device unavailable')],
      cloudResponses: [FALL_JSON('fallen')],
      poseScore: 0.85,
      expectedAction: 'alert',
      expectedDecision: 'confirmed_in_cloud',
      expectedLastReason: 'no_on_device',
      expectedCloudCalls: 1,
      expectedOnDeviceCalls: 1,
    },
    {
      name: 'policy cloudFramesAllowed:false + poseScore 0.9 + unclear -> alert unconfirmed, policy_blocked, 0 cloud calls',
      availability: READY_AVAIL,
      onDeviceResponses: [FALL_JSON('unclear')],
      cloudResponses: [],
      poseScore: 0.9,
      policy: { cloudFramesAllowed: false },
      expectedAction: 'alert',
      expectedDecision: 'unconfirmed',
      expectedLastReason: 'policy_blocked',
      expectedCloudCalls: 0,
    },
    {
      name: 'policy strictLocal:true + poseScore 0.9 + unclear -> alert unconfirmed, policy_blocked, 0 cloud calls',
      availability: READY_AVAIL,
      onDeviceResponses: [FALL_JSON('unclear')],
      cloudResponses: [],
      poseScore: 0.9,
      policy: { strictLocal: true },
      expectedAction: 'alert',
      expectedDecision: 'unconfirmed',
      expectedLastReason: 'policy_blocked',
      expectedCloudCalls: 0,
    },
    {
      name: 'policy frameCapReached:true + poseScore 0.9 + unclear -> policy_blocked, 0 cloud calls',
      availability: READY_AVAIL,
      onDeviceResponses: [FALL_JSON('unclear')],
      cloudResponses: [],
      poseScore: 0.9,
      policy: { frameCapReached: true },
      expectedAction: 'alert',
      expectedDecision: 'unconfirmed',
      expectedLastReason: 'policy_blocked',
      expectedCloudCalls: 0,
    },
    {
      name: 'policy privacy:true + poseScore 0.9 -> 0 ports called, alert unconfirmed',
      availability: READY_AVAIL,
      onDeviceResponses: [FALL_JSON('fallen')],
      cloudResponses: [FALL_JSON('fallen')],
      poseScore: 0.9,
      policy: { privacy: true },
      expectedAction: 'alert',
      expectedDecision: 'unconfirmed',
      expectedLastReason: 'policy_blocked',
      expectedCloudCalls: 0,
      expectedOnDeviceCalls: 0,
    },
    {
      name: 'Review Focus #3: on-device returns garbage twice -> treated as unclear -> escalates (never confirmed_on_device)',
      availability: READY_AVAIL,
      onDeviceResponses: ['garbage', 'still garbage'],
      cloudResponses: [FALL_JSON('fallen')],
      poseScore: 0.85,
      expectedAction: 'alert',
      expectedDecision: 'confirmed_in_cloud',
      expectedLastReason: 'unclear',
      expectedCloudCalls: 1,
      expectedOnDeviceCalls: 2, // 1 initial + 1 retry
    },
    {
      name: 'cloud failure during escalation -> Rule A alert unconfirmed when poseScore > 0.8',
      availability: UNAVAIL,
      onDeviceResponses: [new Error('on-device unavailable')],
      cloudResponses: [new Error('503 service unavailable')],
      poseScore: 0.92,
      expectedAction: 'alert',
      expectedDecision: 'unconfirmed',
      expectedLastReason: 'no_on_device',
      expectedCloudCalls: 1,
    },
  ];

  for (const tc of cases) {
    it(tc.name, async () => {
      const onDevice = makeFakePort('on_device', tc.onDeviceResponses);
      const cloud = makeFakePort('in_cloud', tc.cloudResponses);
      const preferOnDevice = makeFakePort('on_device', []);
      const telemetryStore = new TelemetryStore();

      const router = createHybridRouter({
        ports: { onDevice, cloud, preferOnDevice } as ModelPorts,
        getAvailability: async () => tc.availability,
        config: CONFIG_DEFAULTS,
        telemetry: telemetryStore,
        clock: createClock(),
      });

      const verdict = await router.checkFall({
        frames: SAMPLE_FRAMES,
        poseScore: tc.poseScore,
        poseContext: 'torso 78 deg, low 4s, kitchen',
        policy: { ...DEFAULT_POLICY, ...tc.policy },
      });

      expect(verdict.action).toBe(tc.expectedAction);
      expect(verdict.decision).toBe(tc.expectedDecision);
      expect(cloud.calls).toHaveLength(tc.expectedCloudCalls);

      if (tc.expectedOnDeviceCalls !== undefined) {
        expect(onDevice.calls).toHaveLength(tc.expectedOnDeviceCalls);
      }

      const lastStep = verdict.steps[verdict.steps.length - 1];
      expect(lastStep?.reason).toBe(tc.expectedLastReason);

      // Cloud receives chronological context, bounded to six images.
      if (tc.expectedCloudCalls === 1) {
        const inlineParts = cloud.calls[0]!.parts.filter((p) => 'inlineData' in p);
        expect(inlineParts).toHaveLength(Math.min(6, SAMPLE_FRAMES.length));
        expect((inlineParts[inlineParts.length - 1] as { inlineData: { data: string } }).inlineData.data).toBe(
          SAMPLE_FRAMES[SAMPLE_FRAMES.length - 1],
        );
      }

      // Video bytes are ALWAYS 0 in telemetry
      expect(telemetryStore.counters().videoBytes).toBe(0);
    });
  }

  it('escalates with reason on_device_busy when P0 waits > 4000 ms behind a busy queue', async () => {
    vi.useFakeTimers();

    const queue = new OnDeviceQueue();
    let releaseBlocker!: () => void;
    const blockerPromise = new Promise<void>((res) => {
      releaseBlocker = res;
    });

    // Occupy the on-device queue with a long P5 summary
    const p5 = queue.run(5, () => blockerPromise, null);

    const onDevice = makeFakePort('on_device', [FALL_JSON('fallen')]);
    const cloud = makeFakePort('in_cloud', [FALL_JSON('fallen')]);
    const router = createHybridRouter({
      ports: {
        onDevice,
        cloud,
        preferOnDevice: makeFakePort('on_device', []),
      },
      queue,
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
      clock: createClock(),
    });

    const verdictPromise = router.checkFall({
      frames: SAMPLE_FRAMES,
      poseScore: 0.9,
      poseContext: 'torso 80 deg, low 3s',
      policy: DEFAULT_POLICY,
    });

    await vi.advanceTimersByTimeAsync(4_000);
    const verdict = await verdictPromise;

    expect(verdict.action).toBe('alert');
    expect(verdict.decision).toBe('confirmed_in_cloud');
    expect(verdict.steps[verdict.steps.length - 1]?.reason).toBe('on_device_busy');
    expect(onDevice.calls).toHaveLength(0);
    expect(cloud.calls).toHaveLength(1);

    releaseBlocker();
    await p5;
  });
});

describe('createHybridRouter - checkVisualRule', () => {
  it('trusts on-device yes/no without cloud escalation', async () => {
    const onDevice = makeFakePort('on_device', [
      JSON.stringify({ answer: 'yes', reason: 'Carrying a box' }),
    ]);
    const cloud = makeFakePort('in_cloud', []);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });

    const res = await router.checkVisualRule({
      frame: 'AAAA',
      question: 'Is someone holding a box?',
      policy: DEFAULT_POLICY,
    });
    expect(res.answer).toBe('yes');
    expect(cloud.calls).toHaveLength(0);
  });

  it('escalates visualRule to cloud on unclear when policy allows, blocks when strictLocal', async () => {
    const onDevice = makeFakePort('on_device', [
      JSON.stringify({ answer: 'unclear', reason: 'Blurry' }),
    ]);
    const cloud = makeFakePort('in_cloud', [
      JSON.stringify({ answer: 'no', reason: 'Hands empty' }),
    ]);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });

    const res = await router.checkVisualRule({
      frame: 'AAAA',
      question: 'Is someone holding a box?',
      policy: DEFAULT_POLICY,
    });
    expect(res.answer).toBe('no');
    expect(cloud.calls).toHaveLength(1);
    expect(res.steps[res.steps.length - 1]?.reason).toBe('unclear');

    // Now with strictLocal: true -> zero cloud calls
    const onDevice2 = makeFakePort('on_device', [
      JSON.stringify({ answer: 'unclear', reason: 'Blurry' }),
    ]);
    const cloud2 = makeFakePort('in_cloud', []);
    const router2 = createHybridRouter({
      ports: { onDevice: onDevice2, cloud: cloud2, preferOnDevice: onDevice2 },
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });

    const blockedRes = await router2.checkVisualRule({
      frame: 'AAAA',
      question: 'Is someone holding a box?',
      policy: { ...DEFAULT_POLICY, strictLocal: true },
    });
    expect(blockedRes.answer).toBe('unclear');
    expect(cloud2.calls).toHaveLength(0);
    expect(blockedRes.steps[blockedRes.steps.length - 1]?.reason).toBe(
      'policy_blocked',
    );
  });
});

describe('createHybridRouter - askText', () => {
  const ASK_OK = JSON.stringify({
    answer: 'She had lunch at 12:35.',
    noteTimes: ['12:35'],
    confidence: 'found',
  });

  it('routes hub short prompts on-device when text model is ready', async () => {
    const onDevice = makeFakePort('on_device', [ASK_OK]);
    const cloud = makeFakePort('in_cloud', []);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => ({ text: 'ready', image: 'unavailable' }),
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });

    const res = await router.askText('ask', {
      prompt: 'When did she last eat?',
      origin: 'hub',
    });
    expect(res.route).toBe('on_device');
    expect(res.value?.noteTimes).toEqual(['12:35']);
    expect(cloud.calls).toHaveLength(0);
  });

  it('tries local first even for long prompts', async () => {
    const onDevice = makeFakePort('on_device', [ASK_OK]);
    const cloud = makeFakePort('in_cloud', [ASK_OK]);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });

    const longPrompt = 'x'.repeat(3000 * 4 + 4);
    const res = await router.askText('ask', {
      prompt: longPrompt,
      origin: 'hub',
    });
    expect(res.route).toBe('on_device');
    expect(onDevice.calls).toHaveLength(1);
    expect(cloud.calls).toHaveLength(0);
  });

  it('tries local first on caregiver devices too', async () => {
    const onDevice = makeFakePort('on_device', [ASK_OK]);
    const cloud = makeFakePort('in_cloud', [ASK_OK]);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });

    const res = await router.askText('ask', {
      prompt: 'When did she eat?',
      origin: 'caregiver_device',
    });
    expect(res.route).toBe('on_device');
    expect(onDevice.calls).toHaveLength(1);
    expect(cloud.calls).toHaveLength(0);
  });

  it('blocks cloud fallback when cloudCapReached is true', async () => {
    const onDevice = makeFakePort('on_device', []);
    const cloud = makeFakePort('in_cloud', [ASK_OK]);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => UNAVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });

    const res = await router.askText('ask', {
      prompt: 'When did she eat?',
      origin: 'hub',
      policy: { cloudCapReached: true },
    });
    expect(res.route).toBe('blocked');
    expect(res.value).toBeUndefined();
    expect(res.steps[res.steps.length - 1]?.reason).toBe('policy_blocked');
    expect(cloud.calls).toHaveLength(0);
  });
});

describe('createHybridRouter - writeNote (Nano first, cloud fallback only when allowed)', () => {
  it('writes note on-device when image model is ready and wording is kind', async () => {
    const onDevice = makeFakePort('on_device', [
      JSON.stringify({
        activity: 'reading on the sofa',
        posture: 'sitting',
        concern: 'none',
        summary: 'Sitting comfortably on the sofa reading.',
      }),
    ]);
    const cloud = makeFakePort('in_cloud', []);
    const telemetryStore = new TelemetryStore();
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: telemetryStore,
    });

    const res = await router.writeNote({
      frame: 'A'.repeat(400),
      poseContext: 'sitting 10s',
      zone: 'sofa',
      policy: DEFAULT_POLICY,
    });

    expect(res.route).toBe('on_device');
    expect(res.value?.activity).toBe('reading on the sofa');
    expect(cloud.calls).toHaveLength(0);
    expect(telemetryStore.counters().imageBytes).toBe(0); // never left the house
    expect(telemetryStore.counters().videoBytes).toBe(0);
  });

  const CLOUD_NOTE = JSON.stringify({ activity: 'eating from a bowl', posture: 'sitting', concern: 'none', summary: 'Sitting and eating from a bowl.' });

  it('falls back to cloud when Gemini Nano is unavailable and cloud frames are allowed', async () => {
    const onDevice = makeFakePort('on_device', []);
    const cloud = makeFakePort('in_cloud', [CLOUD_NOTE]);
    const reserveCloudUsage = vi.fn(async () => true);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => UNAVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
      reserveCloudUsage,
    });
    const res = await router.writeNote({ frame: 'A'.repeat(400), poseContext: 'unclear', policy: DEFAULT_POLICY });
    expect(res.route).toBe('in_cloud');
    expect(res.value?.activity).toBe('eating from a bowl');
    expect(onDevice.calls).toHaveLength(0);
    expect(cloud.calls).toHaveLength(1);
    expect(reserveCloudUsage).toHaveBeenCalledWith(1);
  });

  it('falls back to cloud when Gemini Nano errors', async () => {
    const onDevice = makeFakePort('on_device', [new Error('The service is unable to create new session')]);
    const cloud = makeFakePort('in_cloud', [CLOUD_NOTE]);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });
    const res = await router.writeNote({ frame: 'A'.repeat(400), poseContext: 'sitting', policy: DEFAULT_POLICY });
    expect(res.route).toBe('in_cloud');
    expect(onDevice.calls.length).toBeGreaterThan(0);
    expect(cloud.calls).toHaveLength(1);
  });

  it('never uses cloud when cloud frames are off, strict local is on, the caller opts out, or the budget is spent', async () => {
    const cases: Array<{ policy: Policy; allowCloud?: boolean; budget?: boolean }> = [
      { policy: { ...DEFAULT_POLICY, cloudFramesAllowed: false } },
      { policy: { ...DEFAULT_POLICY, strictLocal: true } },
      { policy: DEFAULT_POLICY, allowCloud: false },
      { policy: DEFAULT_POLICY, budget: false },
    ];
    for (const c of cases) {
      const onDevice = makeFakePort('on_device', []);
      const cloud = makeFakePort('in_cloud', [CLOUD_NOTE]);
      const router = createHybridRouter({
        ports: { onDevice, cloud, preferOnDevice: onDevice },
        getAvailability: async () => UNAVAIL,
        config: CONFIG_DEFAULTS,
        telemetry: new TelemetryStore(),
        reserveCloudUsage: async () => c.budget ?? true,
      });
      const res = await router.writeNote({ frame: 'A'.repeat(400), poseContext: 'sitting', policy: c.policy, allowCloud: c.allowCloud });
      expect(res.route).toBe('pose_only');
      expect(cloud.calls).toHaveLength(0);
    }
  });

  it('drops to pose_only with zero cloud calls if on-device produces judgemental wording (§14.3 / I11)', async () => {
    const onDevice = makeFakePort('on_device', [
      JSON.stringify({
        activity: 'being lazy on sofa',
        posture: 'sitting',
        concern: 'none',
        summary: 'Looks confused and lazy.',
      }),
    ]);
    const cloud = makeFakePort('in_cloud', []);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });

    const res = await router.writeNote({
      frame: 'A'.repeat(400),
      poseContext: 'sitting 10s',
      zone: 'sofa',
      policy: DEFAULT_POLICY,
    });

    expect(res.route).toBe('pose_only');
    expect(res.value).toBeUndefined();
    expect(cloud.calls).toHaveLength(0);
  });

  it('returns pose_only with zero AI calls when privacy mode is active or frame is missing', async () => {
    const onDevice = makeFakePort('on_device', []);
    const cloud = makeFakePort('in_cloud', []);
    const router = createHybridRouter({
      ports: { onDevice, cloud, preferOnDevice: onDevice },
      getAvailability: async () => READY_AVAIL,
      config: CONFIG_DEFAULTS,
      telemetry: new TelemetryStore(),
    });

    const rPrivacy = await router.writeNote({
      frame: 'AAAA',
      poseContext: 'standing',
      policy: { ...DEFAULT_POLICY, privacy: true },
    });
    expect(rPrivacy.route).toBe('pose_only');
    expect(onDevice.calls).toHaveLength(0);
    expect(cloud.calls).toHaveLength(0);

    const rNoFrame = await router.writeNote({
      poseContext: 'standing',
      policy: DEFAULT_POLICY,
    });
    expect(rNoFrame.route).toBe('pose_only');
    expect(onDevice.calls).toHaveLength(0);
    expect(cloud.calls).toHaveLength(0);
  });
});

it('samples chronological context including first/latest and reserves every cloud image', async () => {
  const cloud = makeFakePort('in_cloud', [FALL_JSON('fallen')]);
  const reserveCloudUsage = vi.fn(async () => true);
  const router = createHybridRouter({ports: {cloud, onDevice: makeFakePort('on_device', []), preferOnDevice: makeFakePort('on_device', [])}, getAvailability: async () => UNAVAIL, config: CONFIG_DEFAULTS, telemetry: new TelemetryStore(), reserveCloudUsage});
  const frames = Array.from({length: 61}, (_, i) => btoa('frame-'+i));
  await router.checkFall({frames, poseScore: .4, poseContext: 'Tracking lost inside scene', policy: DEFAULT_POLICY});
  const images = cloud.calls[0]!.parts.filter(p => 'inlineData' in p).map(p => (p as {inlineData: {data: string}}).inlineData.data);
  expect(images).toEqual([0,12,24,36,48,60].map(i => frames[i]));
  expect(reserveCloudUsage).toHaveBeenCalledWith(6);
});

describe('local-first policy regressions',()=>{
 it('sends chronological context in one local review and never bypasses it because readiness is stale',async()=>{
  const local=makeFakePort('on_device',[FALL_JSON('fallen')]),cloud=makeFakePort('in_cloud',[]);
  const router=createHybridRouter({ports:{onDevice:local,cloud,preferOnDevice:local},getAvailability:async()=>UNAVAIL,config:CONFIG_DEFAULTS,telemetry:new TelemetryStore()});
  await router.checkFall({frames:SAMPLE_FRAMES,poseScore:.9,poseContext:'target A',policy:DEFAULT_POLICY});
  expect(local.calls).toHaveLength(1);expect(local.calls[0].parts.slice(1).map(p=>('inlineData' in p?p.inlineData?.data:undefined))).toEqual(SAMPLE_FRAMES);expect(cloud.calls).toHaveLength(0);
 });
 it('obeys current strict-local settings after local uncertainty, even when caller omits policy',async()=>{
  let strict=false;
  const local=makeFakePort('on_device',[async()=>{strict=true;throw new Error('unavailable');}]),cloud=makeFakePort('in_cloud',[]);
  const router=createHybridRouter({ports:{onDevice:local,cloud,preferOnDevice:local},getAvailability:async()=>UNAVAIL,getPolicy:()=>({strictLocal:strict}),config:CONFIG_DEFAULTS,telemetry:new TelemetryStore()});
  const result=await router.askText('ask',{prompt:'What happened?',origin:'caregiver_device'});
  expect(local.calls).toHaveLength(1);expect(cloud.calls).toHaveLength(0);expect(result.route).toBe('blocked');
 });
 it('reviews a CV-positive incident locally and escalates disagreement only when allowed',async()=>{
  const local=makeFakePort('on_device',[JSON.stringify({answer:'no',reason:'uncertain target'})]),cloud=makeFakePort('in_cloud',[JSON.stringify({answer:'yes',reason:'target visible'})]);
  const router=createHybridRouter({ports:{onDevice:local,cloud,preferOnDevice:local},getAvailability:async()=>READY_AVAIL,config:CONFIG_DEFAULTS,telemetry:new TelemetryStore()});
  const result=await router.checkVisualRule({frame:SAMPLE_FRAMES[0],question:'Help gesture?',expectedAnswer:'yes',policy:DEFAULT_POLICY});
  expect(result.steps.map(s=>s.route)).toEqual(['on_device','in_cloud']);expect(result.steps[1].reason).toBe('disagrees_with_pose');
 });
});
