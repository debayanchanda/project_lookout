/**
 * Guided Judge Demo ("Run demo") pure finite state machine
 * per Spec §17, §17.3, §18.3, and Task 14.
 *
 * Key honesty & resilience invariants:
 *  - Never fabricates an alert: if the demo clip ends with no episode opened,
 *    transitions to `no_trigger` with a Replay action back to `watch`.
 *  - `alert` requires acknowledgement (`ACK`) before advancing (`NEXT -> ask`).
 *  - `RESTART` from any state clears all episode/alert/ack/pause state cleanly.
 *  - `TAB_HIDDEN` / `TAB_VISIBLE` pause/resume clip timing without losing progress.
 */

export type DemoStep =
  | 'preload'
  | 'watch'
  | 'fall'
  | 'alert'
  | 'ask'
  | 'done'
  | 'no_trigger';

export interface DemoState {
  step: DemoStep;
  preloadProgress: number;
  ready: boolean;
  episodeId: string | null;
  episodeZone: string | null;
  poseScore: number | null;
  alertId: string | null;
  acknowledged: boolean;
  pausedByTabHidden: boolean;
  exited: boolean;
}

export type DemoEvent =
  | { type: 'PRELOAD_PROGRESS'; progress: number }
  | { type: 'READY' }
  | { type: 'START' }
  | { type: 'EPISODE_OPENED'; episodeId: string; zone?: string; poseScore?: number }
  | { type: 'ALERT_CREATED'; alertId: string }
  | { type: 'ACK' }
  | { type: 'NEXT' }
  | { type: 'RESTART'; alreadyLoaded?: boolean }
  | { type: 'EXIT' }
  | { type: 'CLIP_ENDED_NO_EPISODE' }
  | { type: 'TAB_HIDDEN' }
  | { type: 'TAB_VISIBLE' };

export const DEMO_ASK_CHIPS = [
  'When did she last eat?',
  'Anything unusual this morning?',
  'Summarise her day',
  'Why did you alert me?',
] as const;

export const DEMO_STEP_ORDER = ['watch', 'fall', 'alert', 'ask', 'done'] as const;

export const initialDemoState: DemoState = {
  step: 'preload',
  preloadProgress: 0,
  ready: false,
  episodeId: null,
  episodeZone: null,
  poseScore: null,
  alertId: null,
  acknowledged: false,
  pausedByTabHidden: false,
  exited: false,
};

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function demoReducer(state: DemoState, event: DemoEvent): DemoState {
  switch (event.type) {
    case 'PRELOAD_PROGRESS': {
      const progress = clampProgress(event.progress);
      if (state.step !== 'preload') {
        return state;
      }
      return {
        ...state,
        preloadProgress: progress,
      };
    }

    case 'READY': {
      if (state.step !== 'preload') {
        return {
          ...state,
          ready: true,
        };
      }
      return {
        ...state,
        ready: true,
        preloadProgress: 100,
      };
    }

    case 'START': {
      if (state.step === 'preload' && state.ready) {
        return {
          ...state,
          step: 'watch',
          exited: false,
        };
      }
      if (state.step === 'no_trigger') {
        return {
          ...state,
          step: 'watch',
          episodeId: null,
          episodeZone: null,
          poseScore: null,
          alertId: null,
          acknowledged: false,
          pausedByTabHidden: false,
          exited: false,
        };
      }
      return state;
    }

    case 'EPISODE_OPENED': {
      if (state.step !== 'watch') {
        return state;
      }
      return {
        ...state,
        step: 'fall',
        episodeId: event.episodeId,
        episodeZone: event.zone ?? null,
        poseScore: event.poseScore ?? null,
      };
    }

    case 'ALERT_CREATED': {
      if (state.step !== 'fall' && state.step !== 'watch') {
        return state;
      }
      return {
        ...state,
        step: 'alert',
        alertId: event.alertId,
      };
    }

    case 'CLIP_ENDED_NO_EPISODE': {
      if (state.step !== 'watch' && state.step !== 'fall') {
        return state;
      }
      return {
        ...state,
        step: 'no_trigger',
        episodeId: null,
        episodeZone: null,
        poseScore: null,
        alertId: null,
        acknowledged: false,
      };
    }

    case 'ACK': {
      if (state.step !== 'alert') {
        return state;
      }
      if (state.acknowledged) {
        return state;
      }
      return {
        ...state,
        acknowledged: true,
      };
    }

    case 'NEXT': {
      if (state.step === 'alert') {
        if (!state.acknowledged) {
          return state;
        }
        return {
          ...state,
          step: 'ask',
        };
      }
      if (state.step === 'ask') {
        return {
          ...state,
          step: 'done',
        };
      }
      return state;
    }

    case 'RESTART': {
      if (event.alreadyLoaded) {
        return {
          ...initialDemoState,
          step: 'watch',
          ready: true,
          preloadProgress: 100,
        };
      }
      return { ...initialDemoState };
    }

    case 'EXIT': {
      return {
        ...state,
        exited: true,
        pausedByTabHidden: false,
      };
    }

    case 'TAB_HIDDEN': {
      if (state.pausedByTabHidden) {
        return state;
      }
      return {
        ...state,
        pausedByTabHidden: true,
      };
    }

    case 'TAB_VISIBLE': {
      if (!state.pausedByTabHidden) {
        return state;
      }
      return {
        ...state,
        pausedByTabHidden: false,
      };
    }

    default:
      return state;
  }
}
