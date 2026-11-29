import {
  fetchAndActivate,
  getBoolean,
  getNumber,
  getString,
  type RemoteConfig,
} from 'firebase/remote-config';
import type { AppConfig } from '@/types/app';
import { rc as defaultRemoteConfig } from '@/data/firebase';

export const CONFIG_DEFAULTS: AppConfig = {
  detect: {
    fallDropVel: 1.2,
    lowTorsoDeg: 55,
    lowHoldSec: 3,
    slowFloorSec: 60,
    noMoveSec: 60,
    backstopSec: 120,
    helpHoldSec: 3,
    stillMin: 120,
    minPoseConfidence: 0.5,
  },
  notes: {
    heartbeatMin: 5,
  },
  ai: {
    cloudFastModel: 'gemini-3.8-flash',
    cloudStrongModel: 'gemini-4-hydrogen',
    onDeviceMaxTokens: 3000,
    onDeviceMaxTokensAndroid: 3000,
    onDeviceMaxTokensIos: 3500,
    askHubTimeoutSec: 8,
  },
  caps: {
    cloudCallsPerHomePerDay: 200,
    cloudFramesPerHomePerDay: 30,
    demoCloudCallsPerSession: 15,
  },
  escalation: {
    repeatMin: 2,
    backupMin: 5,
    maxMin: 60,
  },
  demo: {
    enabled: true,
  },
  app: {
    minVersion: '0.1.0',
  },
  hub: {
    minVersion: '0.1.0',
  },
};

/**
 * Physical Firebase Remote Config wire keys (dots replaced with underscores per §29.3).
 */
export const REMOTE_CONFIG_FLAT_DEFAULTS: Record<string, string | number | boolean> = {
  detect_fallDropVel: CONFIG_DEFAULTS.detect.fallDropVel,
  detect_lowTorsoDeg: CONFIG_DEFAULTS.detect.lowTorsoDeg,
  detect_lowHoldSec: CONFIG_DEFAULTS.detect.lowHoldSec,
  detect_slowFloorSec: CONFIG_DEFAULTS.detect.slowFloorSec,
  detect_noMoveSec: CONFIG_DEFAULTS.detect.noMoveSec,
  detect_backstopSec: CONFIG_DEFAULTS.detect.backstopSec,
  detect_helpHoldSec: CONFIG_DEFAULTS.detect.helpHoldSec,
  detect_stillMin: CONFIG_DEFAULTS.detect.stillMin,
  notes_heartbeatMin: CONFIG_DEFAULTS.notes.heartbeatMin,
  ai_cloudFastModel: CONFIG_DEFAULTS.ai.cloudFastModel,
  ai_cloudStrongModel: CONFIG_DEFAULTS.ai.cloudStrongModel,
  ai_onDeviceMaxTokens: CONFIG_DEFAULTS.ai.onDeviceMaxTokens,
  ai_onDeviceMaxTokensAndroid: CONFIG_DEFAULTS.ai.onDeviceMaxTokensAndroid,
  ai_onDeviceMaxTokensIos: CONFIG_DEFAULTS.ai.onDeviceMaxTokensIos,
  ai_askHubTimeoutSec: CONFIG_DEFAULTS.ai.askHubTimeoutSec,
  caps_cloudCallsPerHomePerDay: CONFIG_DEFAULTS.caps.cloudCallsPerHomePerDay,
  caps_cloudFramesPerHomePerDay: CONFIG_DEFAULTS.caps.cloudFramesPerHomePerDay,
  caps_demoCloudCallsPerSession: CONFIG_DEFAULTS.caps.demoCloudCallsPerSession,
  escalation_repeatMin: CONFIG_DEFAULTS.escalation.repeatMin,
  escalation_backupMin: CONFIG_DEFAULTS.escalation.backupMin,
  escalation_maxMin: CONFIG_DEFAULTS.escalation.maxMin,
  demo_enabled: CONFIG_DEFAULTS.demo.enabled,
  app_minVersion: CONFIG_DEFAULTS.app.minVersion,
  hub_minVersion: CONFIG_DEFAULTS.hub.minVersion,
};

function positiveNumber(val: number, fallback: number): number {
  return Number.isFinite(val) && val > 0 ? val : fallback;
}

function nonEmptyString(val: string, fallback: string): string {
  return val && val.trim().length > 0 ? val.trim() : fallback;
}

export function cloneDefaults(): AppConfig {
  return {
    detect: { ...CONFIG_DEFAULTS.detect },
    notes: { ...CONFIG_DEFAULTS.notes },
    ai: { ...CONFIG_DEFAULTS.ai },
    caps: { ...CONFIG_DEFAULTS.caps },
    escalation: { ...CONFIG_DEFAULTS.escalation },
    demo: { ...CONFIG_DEFAULTS.demo },
    app: { ...CONFIG_DEFAULTS.app },
    hub: { ...CONFIG_DEFAULTS.hub },
  };
}

/**
 * Loads Remote Config (1h minimum fetch interval) and maps physical underscore keys
 * into typed AppConfig. Never throws; falls back cleanly to CONFIG_DEFAULTS.
 */
export async function loadConfig(remoteConfig: RemoteConfig | null = defaultRemoteConfig): Promise<AppConfig> {
  if (!remoteConfig) {
    return cloneDefaults();
  }

  try {
    remoteConfig.settings.minimumFetchIntervalMillis = 3_600_000;
    remoteConfig.defaultConfig = REMOTE_CONFIG_FLAT_DEFAULTS;
    await fetchAndActivate(remoteConfig);

    return {
      detect: {
        fallDropVel: positiveNumber(getNumber(remoteConfig, 'detect_fallDropVel'), CONFIG_DEFAULTS.detect.fallDropVel),
        lowTorsoDeg: positiveNumber(getNumber(remoteConfig, 'detect_lowTorsoDeg'), CONFIG_DEFAULTS.detect.lowTorsoDeg),
        lowHoldSec: positiveNumber(getNumber(remoteConfig, 'detect_lowHoldSec'), CONFIG_DEFAULTS.detect.lowHoldSec),
        slowFloorSec: positiveNumber(getNumber(remoteConfig, 'detect_slowFloorSec'), CONFIG_DEFAULTS.detect.slowFloorSec),
        noMoveSec: positiveNumber(getNumber(remoteConfig, 'detect_noMoveSec'), CONFIG_DEFAULTS.detect.noMoveSec),
        backstopSec: positiveNumber(getNumber(remoteConfig, 'detect_backstopSec'), CONFIG_DEFAULTS.detect.backstopSec),
        helpHoldSec: positiveNumber(getNumber(remoteConfig, 'detect_helpHoldSec'), CONFIG_DEFAULTS.detect.helpHoldSec),
        stillMin: positiveNumber(getNumber(remoteConfig, 'detect_stillMin'), CONFIG_DEFAULTS.detect.stillMin),
        minPoseConfidence: CONFIG_DEFAULTS.detect.minPoseConfidence,
      },
      notes: {
        heartbeatMin: positiveNumber(getNumber(remoteConfig, 'notes_heartbeatMin'), CONFIG_DEFAULTS.notes.heartbeatMin),
      },
      ai: {
        cloudFastModel: nonEmptyString(getString(remoteConfig, 'ai_cloudFastModel'), CONFIG_DEFAULTS.ai.cloudFastModel),
        cloudStrongModel: nonEmptyString(getString(remoteConfig, 'ai_cloudStrongModel'), CONFIG_DEFAULTS.ai.cloudStrongModel),
        onDeviceMaxTokens: positiveNumber(getNumber(remoteConfig, 'ai_onDeviceMaxTokens'), CONFIG_DEFAULTS.ai.onDeviceMaxTokens),
        onDeviceMaxTokensAndroid: positiveNumber(getNumber(remoteConfig, 'ai_onDeviceMaxTokensAndroid'), CONFIG_DEFAULTS.ai.onDeviceMaxTokensAndroid),
        onDeviceMaxTokensIos: positiveNumber(getNumber(remoteConfig, 'ai_onDeviceMaxTokensIos'), CONFIG_DEFAULTS.ai.onDeviceMaxTokensIos),
        askHubTimeoutSec: positiveNumber(getNumber(remoteConfig, 'ai_askHubTimeoutSec'), CONFIG_DEFAULTS.ai.askHubTimeoutSec),
      },
      caps: {
        cloudCallsPerHomePerDay: positiveNumber(getNumber(remoteConfig, 'caps_cloudCallsPerHomePerDay'), CONFIG_DEFAULTS.caps.cloudCallsPerHomePerDay),
        cloudFramesPerHomePerDay: positiveNumber(getNumber(remoteConfig, 'caps_cloudFramesPerHomePerDay'), CONFIG_DEFAULTS.caps.cloudFramesPerHomePerDay),
        demoCloudCallsPerSession: positiveNumber(getNumber(remoteConfig, 'caps_demoCloudCallsPerSession'), CONFIG_DEFAULTS.caps.demoCloudCallsPerSession),
      },
      escalation: {
        repeatMin: positiveNumber(getNumber(remoteConfig, 'escalation_repeatMin'), CONFIG_DEFAULTS.escalation.repeatMin),
        backupMin: positiveNumber(getNumber(remoteConfig, 'escalation_backupMin'), CONFIG_DEFAULTS.escalation.backupMin),
        maxMin: positiveNumber(getNumber(remoteConfig, 'escalation_maxMin'), CONFIG_DEFAULTS.escalation.maxMin),
      },
      demo: {
        enabled: getBoolean(remoteConfig, 'demo_enabled'),
      },
      app: {
        minVersion: nonEmptyString(getString(remoteConfig, 'app_minVersion'), CONFIG_DEFAULTS.app.minVersion),
      },
      hub: {
        minVersion: nonEmptyString(getString(remoteConfig, 'hub_minVersion'), CONFIG_DEFAULTS.hub.minVersion),
      },
    };
  } catch {
    return cloneDefaults();
  }
}
