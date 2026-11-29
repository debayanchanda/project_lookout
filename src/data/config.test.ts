import { describe, expect, it, vi } from 'vitest';
import type { RemoteConfig } from 'firebase/remote-config';

vi.mock('firebase/remote-config', () => ({
  fetchAndActivate: vi.fn(),
  getNumber: vi.fn((_rc: unknown, key: string) => {
    if (key === 'detect_backstopSec') return 180;
    return 0;
  }),
  getString: vi.fn((_rc: unknown, key: string) => {
    if (key === 'ai_cloudFastModel') return 'gemini-3.8-flash';
    return '';
  }),
  getBoolean: vi.fn(() => true),
}));

import { fetchAndActivate } from 'firebase/remote-config';
import { CONFIG_DEFAULTS, loadConfig, REMOTE_CONFIG_FLAT_DEFAULTS } from './config';

describe('config', () => {
  it('defaults match spec Global Constraints and remoteconfig.template.json', () => {
    expect(CONFIG_DEFAULTS.detect.fallDropVel).toBe(1.2);
    expect(CONFIG_DEFAULTS.detect.lowTorsoDeg).toBe(55);
    expect(CONFIG_DEFAULTS.detect.lowHoldSec).toBe(3);
    expect(CONFIG_DEFAULTS.detect.slowFloorSec).toBe(60);
    expect(CONFIG_DEFAULTS.detect.noMoveSec).toBe(60);
    expect(CONFIG_DEFAULTS.detect.backstopSec).toBe(120);
    expect(CONFIG_DEFAULTS.detect.helpHoldSec).toBe(3);
    expect(CONFIG_DEFAULTS.detect.stillMin).toBe(120);
    expect(CONFIG_DEFAULTS.notes.heartbeatMin).toBe(5);
    expect(CONFIG_DEFAULTS.ai.onDeviceMaxTokens).toBe(3000);
    expect(CONFIG_DEFAULTS.ai.askHubTimeoutSec).toBe(8);
    expect(CONFIG_DEFAULTS.caps.cloudCallsPerHomePerDay).toBe(200);
    expect(CONFIG_DEFAULTS.caps.cloudFramesPerHomePerDay).toBe(30);
    expect(CONFIG_DEFAULTS.caps.demoCloudCallsPerSession).toBe(15);
    expect(CONFIG_DEFAULTS.escalation.repeatMin).toBe(2);
    expect(CONFIG_DEFAULTS.escalation.backupMin).toBe(5);
    expect(CONFIG_DEFAULTS.escalation.maxMin).toBe(60);
    expect(REMOTE_CONFIG_FLAT_DEFAULTS.ai_cloudFastModel).toBe('gemini-3.8-flash');
  });

  it('loadConfig falls back to defaults when fetch rejects', async () => {
    vi.mocked(fetchAndActivate).mockRejectedValueOnce(new Error('offline'));
    const fakeRc = { settings: {}, defaultConfig: {} } as unknown as RemoteConfig;
    const cfg = await loadConfig(fakeRc);
    expect(cfg).toEqual(CONFIG_DEFAULTS);
  });

  it('loadConfig applies fetched underscore keys when available', async () => {
    vi.mocked(fetchAndActivate).mockResolvedValueOnce(true);
    const fakeRc = { settings: {}, defaultConfig: {} } as unknown as RemoteConfig;
    const cfg = await loadConfig(fakeRc);
    expect(cfg.detect.backstopSec).toBe(180);
    expect(cfg.ai.cloudFastModel).toBe('gemini-3.8-flash');
    expect(cfg.detect.lowHoldSec).toBe(3); // falls back when 0
  });
});
