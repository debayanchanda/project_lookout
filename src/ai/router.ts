/**
 * Hybrid AI Router & Escalation Engine (Spec §7, §8.3, §8.5, §8.6, §14.3, §29.3).
 *
 * Key safety & privacy invariants:
 *  - Rule A: AI can confirm or annotate a fall, never silently block a strong pose alert.
 *  - Privacy mode: zero AI calls, zero frames leave the Hub.
 *  - Activity notes (`writeNote`): Gemini Nano first; one frame goes to the cloud only when
 *    Nano is missing/busy/fails AND the policy allows cloud frames (not strict-local/privacy).
 *  - Fall escalation sends up to six sampled frames, only if policy allows.
 */
import type { Part } from 'firebase/ai';
import type {
  EscalationReason,
  InferenceRoute,
  RouteStep,
} from '@contract/types';
import {
  systemClock,
  type AppConfig,
  type Availability,
  type Clock,
  type FallScene,
  type FallVerdict,
  type NoteOutput,
  type Policy,
} from '@/types/app';
import { inlineDataPart, runTask, textPart, type ModelPort, type ModelPorts } from './hybridClient';
import { containsJudgementalWording, prompts } from './prompts';
import {
  CloudConcurrencyLimiter,
  OnDeviceBusyError,
  OnDeviceQueue,
  type Priority,
} from './queue';
import { TASK_TO_ROUTE_TASK, type TaskOutputMap } from './schemas';
import { telemetry as defaultTelemetry, type TelemetryStore } from './telemetry';

export interface HybridRouterDeps {
  getPolicy?: () => Partial<Policy>;
  ports: ModelPorts;
  queue?: OnDeviceQueue;
  cloudLimiter?: CloudConcurrencyLimiter;
  getAvailability: () => Promise<Availability>;
  config: AppConfig;
  telemetry?: TelemetryStore;
  clock?: Clock;
  reserveCloudUsage?: (frames: number) => Promise<boolean>;
}

export interface CheckFallInput {
  frames: string[];
  poseScore: number;
  poseContext: string;
  policy: Policy;
}

export interface CheckVisualRuleInput {
  frame: string;
  question: string;
  poseContext?: string;
  policy: Policy;
  expectedAnswer?: 'yes' | 'no';
}

export interface VisualRuleResult {
  answer: 'yes' | 'no' | 'unclear';
  reason?: string;
  steps: RouteStep[];
}

export type TextTaskName = 'ask' | 'summary' | 'ruleCompile';

export interface AskTextInput {
  prompt: string;
  origin: 'hub' | 'caregiver_device';
  policy?: Partial<Policy>;
}

export interface AskTextResult<T extends TextTaskName> {
  value?: TaskOutputMap[T];
  route: InferenceRoute;
  steps: RouteStep[];
  latencyMs: number;
}

export interface WriteNoteInput {
  frame?: string;
  poseContext: string;
  zone?: string;
  policy: Policy;
  /** false = on-device only for this note (callers rate-limit cloud notes). Default true. */
  allowCloud?: boolean;
}

export interface WriteNoteResult {
  value?: NoteOutput;
  route: InferenceRoute;
  steps: RouteStep[];
  latencyMs: number;
}

export interface HybridRouter {
  checkFall(input: CheckFallInput): Promise<FallVerdict>;
  checkVisualRule(input: CheckVisualRuleInput): Promise<VisualRuleResult>;
  askText<T extends TextTaskName>(
    task: T,
    input: AskTextInput,
  ): Promise<AskTextResult<T>>;
  writeNote(input: WriteNoteInput): Promise<WriteNoteResult>;
}

const FALL_STRONG_POSE_THRESHOLD = 0.8;
const ON_DEVICE_TIMEOUT_MS = 15_000;
const CLOUD_TIMEOUT_MS = 20_000;

const PRIORITY_FALL: Priority = 0;
const WAIT_FALL_MS = 4_000;

const PRIORITY_VISUAL_RULE: Priority = 1;
const WAIT_VISUAL_RULE_MS = 8_000;

const PRIORITY_NOTE: Priority = 4;
const WAIT_NOTE_MS = 30_000;

const TEXT_TASK_QUEUE_CONFIG: Record<
  TextTaskName,
  { priority: Priority; maxWaitMs: number | null }
> = {
  ask: { priority: 2, maxWaitMs: 6_000 },
  ruleCompile: { priority: 3, maxWaitMs: 10_000 },
  summary: { priority: 5, maxWaitMs: null },
};

function makeImagePart(frame: string): Part {
  const dataUrlMatch = /^data:([^;]+);base64,(.*)$/.exec(frame);
  if (dataUrlMatch) {
    return inlineDataPart(dataUrlMatch[1] || 'image/jpeg', dataUrlMatch[2] || '');
  }
  return inlineDataPart('image/jpeg', frame);
}

function canEscalateCloudFrame(policy: Policy): boolean {
  return (
    policy.cloudFramesAllowed &&
    !policy.strictLocal &&
    !policy.privacy &&
    !policy.cloudCapReached &&
    !policy.frameCapReached
  );
}

export function createHybridRouter(deps: HybridRouterDeps): HybridRouter {
  const queue = deps.queue ?? new OnDeviceQueue();
  const cloudLimiter = deps.cloudLimiter ?? new CloudConcurrencyLimiter(3);
  const telemetryStore = deps.telemetry ?? defaultTelemetry;
  const clock = deps.clock ?? systemClock;
  const { ports, config } = deps;
  const reserveCloud = async (frames: number) => {
    try { return deps.reserveCloudUsage ? await deps.reserveCloudUsage(frames) : true; }
    catch { return false; }
  };

  // Re-check privacy when a queued request actually executes, including retries.
  const localPort = (policy: Partial<Policy>): ModelPort => ({
    defaultRoute: 'on_device',
    async generate(task, parts, options) {
      if ({...policy, ...deps.getPolicy?.()}.privacy) throw new Error('Privacy mode is active');
      return ports.onDevice.generate(task, parts, options);
    },
  });

  async function safeAvailability(): Promise<Availability> {
    try {
      return await deps.getAvailability();
    } catch {
      return { text: 'unavailable', image: 'unavailable' };
    }
  }

  function recordStep(
    steps: RouteStep[],
    step: RouteStep,
    meta?: { inputChars?: number; ok?: boolean; rawJson?: string },
  ): void {
    steps.push(step);
    telemetryStore.record(step, meta);
  }

  // ---------- 1. Fall confirmation (P0) ----------

  async function checkFall(input: CheckFallInput): Promise<FallVerdict> {
    const { frames, poseScore, poseContext } = input;
    const policy = {...input.policy, ...deps.getPolicy?.()};
    const steps: RouteStep[] = [];
    const strongPose = poseScore > FALL_STRONG_POSE_THRESHOLD;

    const poseFallback = (): FallVerdict =>
      strongPose
        ? { action: 'alert', decision: 'unconfirmed', steps }
        : { action: 'watch', steps };

    // Privacy mode: skip ALL AI immediately.
    if (policy.privacy) {
      recordStep(
        steps,
        {
          task: 'fall_check',
          route: 'pose_only',
          reason: 'policy_blocked',
          result: 'privacy',
          at: clock.epochMs(),
        },
        { ok: true },
      );
      return poseFallback();
    }

    const userText = prompts.user.fallCheck(poseContext);

    const escalateToCloud = async (
      reason: EscalationReason,
    ): Promise<FallVerdict> => {
      if (!canEscalateCloudFrame({...policy,...deps.getPolicy?.()})) {
        recordStep(
          steps,
          {
            task: 'fall_check',
            route: 'blocked',
            reason: 'policy_blocked',
            result: reason,
            at: clock.epochMs(),
          },
          { inputChars: userText.length, ok: false },
        );
        return poseFallback();
      }

      if (frames.length === 0) {
        recordStep(
          steps,
          {
            task: 'fall_check',
            route: 'pose_only',
            reason,
            result: 'no_frame',
            at: clock.epochMs(),
          },
          { ok: false },
        );
        return poseFallback();
      }

      // Evenly sample the available recent history, including the newest image.
      const count = Math.min(6, frames.length);
      const contextFrames = Array.from({ length: count }, (_, i) => frames[
        count === 1 ? frames.length - 1 : Math.round(i * (frames.length - 1) / (count - 1))
      ]!);
      const parts: Part[] = [textPart(userText + ` These ${count} images are ordered oldest to newest, sampled from the available recent history (up to two minutes). Judge the latest state using the earlier images as context. They are not continuous video.`), ...contextFrames.map(makeImagePart)];

      if (!(await reserveCloud(contextFrames.length))) {
        recordStep(steps, { task: 'fall_check', route: 'blocked', reason: 'policy_blocked', result: 'daily_budget_unavailable', at: clock.epochMs() });
        return poseFallback();
      }

      const cloudRes = await cloudLimiter.run(() =>
        canEscalateCloudFrame({...policy,...deps.getPolicy?.()}) ? runTask(ports.cloud, 'fallCheck', parts, {
          timeoutMs: CLOUD_TIMEOUT_MS,
          clock,
          fallbackRoute: 'in_cloud',
          includeImage: true,
        }) : Promise.resolve(null),
      );

      if (!cloudRes) {
        recordStep(steps, {task: 'fall_check', route:'blocked', reason:'policy_blocked', result:'settings_changed', at:clock.epochMs()});
        return poseFallback();
      }

      recordStep(
        steps,
        {
          task: 'fall_check',
          route: 'in_cloud',
          reason,
          result:
            cloudRes.ok && cloudRes.value
              ? cloudRes.value.scene
              : cloudRes.error ?? 'error',
          latencyMs: cloudRes.latencyMs,
          imageBytes: cloudRes.imageBytes,
          at: clock.epochMs(),
        },
        {
          inputChars: userText.length,
          ok: cloudRes.ok,
          rawJson: cloudRes.rawText,
        },
      );

      if (!cloudRes.ok || !cloudRes.value) {
        return poseFallback();
      }

      if (cloudRes.value.scene === 'fallen') {
        return {
          action: 'alert',
          decision: 'confirmed_in_cloud',
          steps,
          reasonText: cloudRes.value.reason,
        };
      }

      return strongPose
        ? {
            action: 'alert',
            decision: 'check_in',
            steps,
            reasonText: cloudRes.value.reason,
          }
        : {
            action: 'watch',
            steps,
            reasonText: cloudRes.value.reason,
          };
    };


    const sampleFrames = frames.slice(-3);
    if (sampleFrames.length === 0) {
      return escalateToCloud('unclear');
    }

    const scenes: FallScene[] = [];
    let lastReason: string | undefined;

    for (const context of [sampleFrames]) {
      const parts: Part[] = [textPart(userText + ' Images are chronological; classify the latest frame for the specified target.'), ...context.map(makeImagePart)];

      let res;
      try {
        res = await queue.run(
          PRIORITY_FALL,
          () =>
            runTask(localPort(policy), 'fallCheck', parts, {
              timeoutMs: ON_DEVICE_TIMEOUT_MS,
              clock,
              fallbackRoute: 'on_device',
              includeImage: true,
            }),
          WAIT_FALL_MS,
        );
      } catch (err) {
        if (err instanceof OnDeviceBusyError) {
          recordStep(
            steps,
            {
              task: 'fall_check',
              route: 'on_device',
              reason: 'on_device_busy',
              result: 'on_device_busy',
              at: clock.epochMs(),
            },
            { inputChars: userText.length, ok: false },
          );
          return escalateToCloud('on_device_busy');
        }
        recordStep(
          steps,
          {
            task: 'fall_check',
            route: 'on_device',
            reason: 'no_on_device',
            result: 'error',
            at: clock.epochMs(),
          },
          { inputChars: userText.length, ok: false },
        );
        return escalateToCloud('no_on_device');
      }

      // If the on-device port threw / became unavailable mid-session, escalate cleanly.
      if (!res.ok && res.error === 'unavailable') {
        recordStep(
          steps,
          {
            task: 'fall_check',
            route: 'on_device',
            reason: 'no_on_device',
            result: 'unavailable',
            latencyMs: res.latencyMs,
            imageBytes: res.imageBytes,
            at: clock.epochMs(),
          },
          { inputChars: userText.length, ok: false, rawJson: res.rawText },
        );
        return escalateToCloud('no_on_device');
      }

      // Invalid output / timeout is treated as 'unclear' (never 'fallen' by default).
      const scene: FallScene =
        res.ok && res.value ? res.value.scene : 'unclear';
      if (res.ok && res.value?.reason) {
        lastReason = res.value.reason;
      }

      recordStep(
        steps,
        {
          task: 'fall_check',
          route: 'on_device',
          result: res.ok && res.value ? res.value.scene : res.error ?? 'unclear',
          latencyMs: res.latencyMs,
          imageBytes: res.imageBytes,
          at: clock.epochMs(),
        },
        { inputChars: userText.length, ok: res.ok, rawJson: res.rawText },
      );

      scenes.push(scene);

      // Immediately escalate if any frame is unclear or no_person.
      if (scene === 'unclear' || scene === 'no_person') {
        return escalateToCloud('unclear');
      }
    }

    // All frames returned definitive scenes (fallen / sat_down_on_purpose / lying_in_bed_or_sofa).
    if (scenes.every((s) => s === 'fallen')) {
      return {
        action: 'alert',
        decision: 'confirmed_on_device',
        steps,
        reasonText: lastReason,
      };
    }

    if (new Set(scenes).size > 1) {
      return escalateToCloud('flips');
    }

    // Unanimous non-fallen (sat_down_on_purpose or lying_in_bed_or_sofa).
    if (poseScore > 0) {
      return escalateToCloud('disagrees_with_pose');
    }

    return {
      action: 'watch',
      steps,
      reasonText: lastReason,
    };
  }

  // ---------- 2. Visual rule check (P1) ----------

  async function checkVisualRule(
    input: CheckVisualRuleInput,
  ): Promise<VisualRuleResult> {
    const { frame, question, poseContext } = input;
    const policy = {...input.policy, ...deps.getPolicy?.()};
    const steps: RouteStep[] = [];

    if (policy.privacy) {
      recordStep(
        steps,
        {
          task: 'visual_rule',
          route: 'pose_only',
          reason: 'policy_blocked',
          result: 'privacy',
          at: clock.epochMs(),
        },
        { ok: false },
      );
      return { answer: 'unclear', steps };
    }

    const userText = prompts.user.visualRule(question, poseContext);
    const parts: Part[] = [textPart(userText), makeImagePart(frame)];

    const escalateToCloud = async (
      reason: EscalationReason,
    ): Promise<VisualRuleResult> => {
      if (!canEscalateCloudFrame({...policy,...deps.getPolicy?.()})) {
        recordStep(
          steps,
          {
            task: 'visual_rule',
            route: 'blocked',
            reason: 'policy_blocked',
            result: reason,
            at: clock.epochMs(),
          },
          { inputChars: userText.length, ok: false },
        );
        return { answer: 'unclear', steps };
      }

      if (!(await reserveCloud(1))) {
        recordStep(steps, { task: 'visual_rule', route: 'blocked', reason: 'policy_blocked', result: 'daily_budget_unavailable', at: clock.epochMs() });
        return { answer: 'unclear', steps };
      }
      const cloudRes = await cloudLimiter.run(() =>
        canEscalateCloudFrame({...policy,...deps.getPolicy?.()}) ? runTask(ports.cloud, 'visualRule', parts, {
          timeoutMs: CLOUD_TIMEOUT_MS,
          clock,
          fallbackRoute: 'in_cloud',
          includeImage: true,
        }) : Promise.resolve(null),
      );

      if (!cloudRes) {
        recordStep(steps, {task: 'visual_rule', route:'blocked', reason:'policy_blocked', result:'settings_changed', at:clock.epochMs()});
        return { answer: 'unclear', steps };
      }

      recordStep(
        steps,
        {
          task: 'visual_rule',
          route: 'in_cloud',
          reason,
          result:
            cloudRes.ok && cloudRes.value
              ? cloudRes.value.answer
              : cloudRes.error ?? 'unclear',
          latencyMs: cloudRes.latencyMs,
          imageBytes: cloudRes.imageBytes,
          at: clock.epochMs(),
        },
        {
          inputChars: userText.length,
          ok: cloudRes.ok,
          rawJson: cloudRes.rawText,
        },
      );

      if (cloudRes.ok && cloudRes.value) {
        return {
          answer: cloudRes.value.answer,
          reason: cloudRes.value.reason,
          steps,
        };
      }
      return { answer: 'unclear', steps };
    };


    let res;
    try {
      res = await queue.run(
        PRIORITY_VISUAL_RULE,
        () =>
          runTask(localPort(policy), 'visualRule', parts, {
            timeoutMs: ON_DEVICE_TIMEOUT_MS,
            clock,
            fallbackRoute: 'on_device',
            includeImage: true,
          }),
        WAIT_VISUAL_RULE_MS,
      );
    } catch (err) {
      if (err instanceof OnDeviceBusyError) {
        recordStep(
          steps,
          {
            task: 'visual_rule',
            route: 'on_device',
            reason: 'on_device_busy',
            result: 'on_device_busy',
            at: clock.epochMs(),
          },
          { inputChars: userText.length, ok: false },
        );
        return escalateToCloud('on_device_busy');
      }
      return escalateToCloud('no_on_device');
    }

    recordStep(
      steps,
      {
        task: 'visual_rule',
        route: 'on_device',
        result: res.ok && res.value ? res.value.answer : res.error ?? 'unclear',
        latencyMs: res.latencyMs,
        imageBytes: res.imageBytes,
        at: clock.epochMs(),
      },
      { inputChars: userText.length, ok: res.ok, rawJson: res.rawText },
    );

    if (
      res.ok &&
      res.value &&
      (res.value.answer === 'yes' || res.value.answer === 'no')
    ) {
      if(input.expectedAnswer && res.value.answer!==input.expectedAnswer) return escalateToCloud('disagrees_with_pose');
      return {
        answer: res.value.answer,
        reason: res.value.reason,
        steps,
      };
    }

    if (!res.ok && res.error === 'unavailable') {
      return escalateToCloud('no_on_device');
    }

    return escalateToCloud('unclear');
  }

  // ---------- 3. Text tasks: ask (P2), ruleCompile (P3), summary (P5) ----------

  async function askText<T extends TextTaskName>(
    task: T,
    input: AskTextInput,
  ): Promise<AskTextResult<T>> {
    input = {...input,policy:{...input.policy,...deps.getPolicy?.()}};
    const start = clock.now();
    const steps: RouteStep[] = [];
    const routeTask = TASK_TO_ROUTE_TASK[task];
    const parts: Part[] = [textPart(input.prompt)];

    const elapsed = () => Math.max(0, Math.round(clock.now() - start));

    const runCloud = async (
      reason: EscalationReason,
    ): Promise<AskTextResult<T>> => {
      const policy = {...input.policy, ...deps.getPolicy?.()};
      if (policy.strictLocal || policy.privacy || policy.cloudCapReached || !(await reserveCloud(0))) {
        recordStep(
          steps,
          {
            task: routeTask,
            route: 'blocked',
            reason: 'policy_blocked',
            result: reason,
            at: clock.epochMs(),
          },
          { inputChars: input.prompt.length, ok: false },
        );
        return { route: 'blocked', steps, latencyMs: elapsed() };
      }

      const cloudRes = await cloudLimiter.run(() =>
        !({...policy,...deps.getPolicy?.()}.strictLocal || {...policy,...deps.getPolicy?.()}.privacy || {...policy,...deps.getPolicy?.()}.cloudCapReached) ? runTask(ports.cloud, task, parts, {
          timeoutMs: CLOUD_TIMEOUT_MS,
          clock,
          fallbackRoute: 'in_cloud',
          includeImage: false,
        }) : Promise.resolve(null),
      );

      if (!cloudRes) {
        recordStep(steps, {task: routeTask, route:'blocked', reason:'policy_blocked', result:'settings_changed', at:clock.epochMs()});
        return {route: 'blocked', steps, latencyMs: elapsed()};
      }

      recordStep(
        steps,
        {
          task: routeTask,
          route: 'in_cloud',
          reason,
          result: cloudRes.ok ? 'ok' : cloudRes.error ?? 'error',
          latencyMs: cloudRes.latencyMs,
          imageBytes: 0,
          at: clock.epochMs(),
        },
        {
          inputChars: input.prompt.length,
          ok: cloudRes.ok,
          rawJson: cloudRes.rawText,
        },
      );

      return {
        value: cloudRes.ok ? cloudRes.value : undefined,
        route: 'in_cloud',
        steps,
        latencyMs: elapsed(),
      };
    };




    if (input.policy?.privacy) {
      recordStep(steps,{task:routeTask,route:'blocked',reason:'policy_blocked',result:'privacy',at:clock.epochMs()});
      return {route:'blocked',steps,latencyMs:elapsed()};
    }
    const { priority, maxWaitMs } = TEXT_TASK_QUEUE_CONFIG[task];
    let res;
    try {
      res = await queue.run(
        priority,
        () =>
          runTask(localPort(input.policy ?? {}), task, parts, {
            timeoutMs: ON_DEVICE_TIMEOUT_MS,
            clock,
            fallbackRoute: 'on_device',
            includeImage: false,
          }),
        maxWaitMs,
      );
    } catch (err) {
      if (err instanceof OnDeviceBusyError) {
        recordStep(
          steps,
          {
            task: routeTask,
            route: 'on_device',
            reason: 'on_device_busy',
            result: 'on_device_busy',
            at: clock.epochMs(),
          },
          { inputChars: input.prompt.length, ok: false },
        );
        return runCloud('on_device_busy');
      }
      return runCloud('no_on_device');
    }

    recordStep(
      steps,
      {
        task: routeTask,
        route: 'on_device',
        result: res.ok ? 'ok' : res.error ?? 'error',
        latencyMs: res.latencyMs,
        imageBytes: 0,
        at: clock.epochMs(),
      },
      { inputChars: input.prompt.length, ok: res.ok, rawJson: res.rawText },
    );

    if (res.ok && res.value) {
      return {
        value: res.value,
        route: 'on_device',
        steps,
        latencyMs: elapsed(),
      };
    }

    return runCloud(res.error === 'unavailable' ? 'no_on_device' : 'unclear');
  }

  // ---------- 4. Activity notes (P4): Gemini Nano first, cloud only as a fallback ----------
  // Notes are written on-device whenever Nano works. Only when it is missing, busy or
  // fails, and the home allows cloud frames (not strict-local, not privacy, within the
  // daily budget) and the caller allows it for this note (`allowCloud`), does one frame
  // go to cloud Gemini.

  async function writeNote(input: WriteNoteInput): Promise<WriteNoteResult> {
    const start = clock.now();
    const steps: RouteStep[] = [];
    const elapsed = () => Math.max(0, Math.round(clock.now() - start));
    const policyNow = () => ({ ...input.policy, ...deps.getPolicy?.() });
    const poseOnly = (reason: EscalationReason | undefined, result: string): WriteNoteResult => {
      recordStep(steps, { task: 'note', route: 'pose_only', ...(reason ? { reason } : {}), result, at: clock.epochMs() }, { ok: true });
      return { route: 'pose_only', steps, latencyMs: elapsed() };
    };

    if (!input.frame || policyNow().privacy) {
      return poseOnly(policyNow().privacy ? 'policy_blocked' : undefined, policyNow().privacy ? 'privacy' : 'no_frame');
    }

    const userText = prompts.user.note(input.poseContext, input.zone);
    const parts: Part[] = [textPart(userText), makeImagePart(input.frame)];
    const kind = (v: NoteOutput) => !containsJudgementalWording(v.activity) && !containsJudgementalWording(v.summary);

    const viaCloud = async (reason: EscalationReason): Promise<WriteNoteResult> => {
      if (input.allowCloud === false || !canEscalateCloudFrame(policyNow())) {
        return poseOnly(reason, input.allowCloud === false ? 'cloud_not_requested' : 'fallback_pose_only');
      }
      if (!(await reserveCloud(1))) return poseOnly('policy_blocked', 'daily_budget_unavailable');
      const cloudRes = await cloudLimiter.run(() =>
        canEscalateCloudFrame(policyNow()) && !policyNow().privacy
          ? runTask(ports.cloud, 'note', parts, { timeoutMs: CLOUD_TIMEOUT_MS, clock, fallbackRoute: 'in_cloud', includeImage: true })
          : Promise.resolve(null));
      if (!cloudRes) return poseOnly('policy_blocked', 'settings_changed');
      const good = cloudRes.ok && cloudRes.value && kind(cloudRes.value);
      recordStep(steps, {
        task: 'note', route: 'in_cloud', reason,
        result: good ? cloudRes.value!.posture : cloudRes.ok ? 'filtered_wording' : cloudRes.error ?? 'error',
        latencyMs: cloudRes.latencyMs, imageBytes: cloudRes.imageBytes, at: clock.epochMs(),
      }, { inputChars: userText.length, ok: Boolean(good), rawJson: cloudRes.rawText });
      if (!good) return poseOnly(reason, 'fallback_pose_only');
      return { value: cloudRes.value!, route: 'in_cloud', steps, latencyMs: elapsed() };
    };

    const avail = await safeAvailability();
    if (avail.image !== 'ready') return viaCloud('no_on_device');

    let res;
    try {
      res = await queue.run(
        PRIORITY_NOTE,
        () =>
          runTask(localPort(input.policy), 'note', parts, {
            timeoutMs: ON_DEVICE_TIMEOUT_MS,
            clock,
            fallbackRoute: 'on_device',
            includeImage: true,
          }),
        WAIT_NOTE_MS,
      );
    } catch (err) {
      return viaCloud(err instanceof OnDeviceBusyError ? 'on_device_busy' : 'no_on_device');
    }

    if (!res.ok || !res.value) {
      recordStep(
        steps,
        { task: 'note', route: 'on_device', result: res.error ?? 'error', latencyMs: res.latencyMs, imageBytes: res.imageBytes, at: clock.epochMs() },
        { inputChars: userText.length, ok: false, rawJson: res.rawText },
      );
      return viaCloud(res.error === 'unavailable' ? 'no_on_device' : 'unclear');
    }

    // §14.3 / I11 dignity post-filter: never emit judgemental wording.
    if (!kind(res.value)) {
      recordStep(
        steps,
        { task: 'note', route: 'on_device', result: 'filtered_wording', latencyMs: res.latencyMs, imageBytes: res.imageBytes, at: clock.epochMs() },
        { inputChars: userText.length, ok: false, rawJson: res.rawText },
      );
      return poseOnly(undefined, 'fallback_pose_only');
    }

    recordStep(
      steps,
      { task: 'note', route: 'on_device', result: res.value.posture, latencyMs: res.latencyMs, imageBytes: res.imageBytes, at: clock.epochMs() },
      { inputChars: userText.length, ok: true, rawJson: res.rawText },
    );
    return { value: res.value, route: 'on_device', steps, latencyMs: elapsed() };
  }

  return {
    checkFall,
    checkVisualRule,
    askText,
    writeNote,
  };
}
