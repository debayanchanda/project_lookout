import { describe, expect, it } from 'vitest';
import {
  DEMO_ASK_CHIPS,
  demoReducer,
  initialDemoState,
  type DemoEvent,
  type DemoState,
} from '@/demo/demoMachine';

function applyEvents(start: DemoState, events: DemoEvent[]): DemoState {
  return events.reduce(demoReducer, start);
}

describe('demoMachine', () => {
  it('exports the exact 4 guided demo Ask chips per Spec §18.3', () => {
    expect(DEMO_ASK_CHIPS).toEqual([
      'When did she last eat?',
      'Anything unusual this morning?',
      'Summarise her day',
      'Why did you alert me?',
    ]);
  });

  it('gates START on READY during preload and tracks clamped progress', () => {
    let state = initialDemoState;
    expect(state.step).toBe('preload');
    expect(state.ready).toBe(false);

    // START ignored before READY
    state = demoReducer(state, { type: 'START' });
    expect(state.step).toBe('preload');

    // PRELOAD_PROGRESS updates and clamps 0..100
    state = demoReducer(state, { type: 'PRELOAD_PROGRESS', progress: 42 });
    expect(state.preloadProgress).toBe(42);
    state = demoReducer(state, { type: 'PRELOAD_PROGRESS', progress: 150 });
    expect(state.preloadProgress).toBe(100);
    state = demoReducer(state, { type: 'PRELOAD_PROGRESS', progress: -10 });
    expect(state.preloadProgress).toBe(0);

    // READY enables START -> watch
    state = demoReducer(state, { type: 'READY' });
    expect(state.ready).toBe(true);
    expect(state.preloadProgress).toBe(100);
    expect(state.step).toBe('preload');

    state = demoReducer(state, { type: 'START' });
    expect(state.step).toBe('watch');
  });

  it('transitions through the full happy path: watch -> fall -> alert (ACK required) -> ask -> done', () => {
    let state = applyEvents(initialDemoState, [
      { type: 'READY' },
      { type: 'START' },
      {
        type: 'EPISODE_OPENED',
        episodeId: 'ep-101',
        zone: 'kitchen',
        poseScore: 0.92,
      },
    ]);

    expect(state.step).toBe('fall');
    expect(state.episodeId).toBe('ep-101');
    expect(state.episodeZone).toBe('kitchen');
    expect(state.poseScore).toBe(0.92);

    state = demoReducer(state, { type: 'ALERT_CREATED', alertId: 'alert-202' });
    expect(state.step).toBe('alert');
    expect(state.alertId).toBe('alert-202');
    expect(state.acknowledged).toBe(false);

    // NEXT before ACK stays in alert
    state = demoReducer(state, { type: 'NEXT' });
    expect(state.step).toBe('alert');

    // ACK sets acknowledged: true and unlocks NEXT -> ask
    state = demoReducer(state, { type: 'ACK' });
    expect(state.step).toBe('alert');
    expect(state.acknowledged).toBe(true);

    state = demoReducer(state, { type: 'NEXT' });
    expect(state.step).toBe('ask');

    state = demoReducer(state, { type: 'NEXT' });
    expect(state.step).toBe('done');
  });

  it('supports watch + ALERT_CREATED -> alert directly on instant alerts', () => {
    const state = applyEvents(initialDemoState, [
      { type: 'READY' },
      { type: 'START' },
      { type: 'ALERT_CREATED', alertId: 'alert-instant' },
    ]);

    expect(state.step).toBe('alert');
    expect(state.alertId).toBe('alert-instant');
  });

  it('watch + CLIP_ENDED_NO_EPISODE -> no_trigger without fabricating an alert, and Replay returns to watch', () => {
    const noTrigger = applyEvents(initialDemoState, [
      { type: 'READY' },
      { type: 'START' },
      { type: 'CLIP_ENDED_NO_EPISODE' },
    ]);

    expect(noTrigger.step).toBe('no_trigger');
    expect(noTrigger.episodeId).toBeNull();
    expect(noTrigger.alertId).toBeNull();
    expect(noTrigger.acknowledged).toBe(false);

    const replayed = demoReducer(noTrigger, { type: 'START' });
    expect(replayed.step).toBe('watch');
    expect(replayed.alertId).toBeNull();
  });

  it('RESTART from any state resets cleanly to preload or watch (when alreadyLoaded)', () => {
    const midDemo = applyEvents(initialDemoState, [
      { type: 'READY' },
      { type: 'START' },
      { type: 'EPISODE_OPENED', episodeId: 'ep-9', zone: 'sofa', poseScore: 0.88 },
      { type: 'ALERT_CREATED', alertId: 'alert-9' },
      { type: 'ACK' },
      { type: 'TAB_HIDDEN' },
    ]);

    const restartedFull = demoReducer(midDemo, { type: 'RESTART' });
    expect(restartedFull).toEqual(initialDemoState);
    expect(restartedFull.step).toBe('preload');
    expect(restartedFull.episodeId).toBeNull();
    expect(restartedFull.alertId).toBeNull();
    expect(restartedFull.acknowledged).toBe(false);
    expect(restartedFull.pausedByTabHidden).toBe(false);

    const restartedLoaded = demoReducer(midDemo, {
      type: 'RESTART',
      alreadyLoaded: true,
    });
    expect(restartedLoaded.step).toBe('watch');
    expect(restartedLoaded.ready).toBe(true);
    expect(restartedLoaded.preloadProgress).toBe(100);
    expect(restartedLoaded.episodeId).toBeNull();
    expect(restartedLoaded.episodeZone).toBeNull();
    expect(restartedLoaded.poseScore).toBeNull();
    expect(restartedLoaded.alertId).toBeNull();
    expect(restartedLoaded.acknowledged).toBe(false);
    expect(restartedLoaded.pausedByTabHidden).toBe(false);

    // Also test RESTART from done and no_trigger
    const fromDone = demoReducer({ ...midDemo, step: 'done' }, { type: 'RESTART' });
    expect(fromDone).toEqual(initialDemoState);

    const fromNoTrigger = demoReducer(
      { ...midDemo, step: 'no_trigger' },
      { type: 'RESTART', alreadyLoaded: true },
    );
    expect(fromNoTrigger.step).toBe('watch');
    expect(fromNoTrigger.alertId).toBeNull();
  });

  it('TAB_HIDDEN and TAB_VISIBLE toggle pausedByTabHidden without losing step or episode state', () => {
    const watching = applyEvents(initialDemoState, [
      { type: 'READY' },
      { type: 'START' },
      { type: 'EPISODE_OPENED', episodeId: 'ep-7', zone: 'hallway', poseScore: 0.84 },
    ]);

    const hidden = demoReducer(watching, { type: 'TAB_HIDDEN' });
    expect(hidden.pausedByTabHidden).toBe(true);
    expect(hidden.step).toBe('fall');
    expect(hidden.episodeId).toBe('ep-7');

    const visible = demoReducer(hidden, { type: 'TAB_VISIBLE' });
    expect(visible.pausedByTabHidden).toBe(false);
    expect(visible.step).toBe('fall');
    expect(visible.episodeId).toBe('ep-7');
  });

  it('EXIT marks exited true and clears pausedByTabHidden', () => {
    const paused = applyEvents(initialDemoState, [
      { type: 'READY' },
      { type: 'START' },
      { type: 'TAB_HIDDEN' },
    ]);

    const exited = demoReducer(paused, { type: 'EXIT' });
    expect(exited.exited).toBe(true);
    expect(exited.pausedByTabHidden).toBe(false);
  });
});
