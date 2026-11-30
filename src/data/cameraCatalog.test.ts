import { describe, expect, it } from 'vitest';
import { normalizeCameraHubUrl, normalizeCameras } from './cameraCatalog';
import { createMemoryRepos } from './repos';

describe('paired camera catalog', () => {
  it('accepts stable local names and LAN addresses', () => {
    expect(normalizeCameraHubUrl(' http://Lookout-Hub.local:1984/ ')).toBe('http://lookout-hub.local:1984');
    expect(normalizeCameraHubUrl('http://192.168.0.218:1984')).toBe('http://192.168.0.218:1984');
    expect(normalizeCameraHubUrl('https://172.19.0.10')).toBe('https://172.19.0.10');
  });

  it.each([
    'http://localhost:1984',
    'rtsp://lookout-hub.local/camera',
    'http://viewer:password@lookout-hub.local',
    'http://lookout-hub.local/api/webrtc',
    'http://lookout-hub.local?token=secret',
    'http://172.32.0.10',
    'http://192.168.0.999',
  ])('blocks non-local and credential-bearing endpoints (%s)', (input) => {
    expect(normalizeCameraHubUrl(input)).toBeNull();
  });

  it('replaces the catalog by stable ID within a single home', async () => {
    const repo = createMemoryRepos();
    const camera = { id: 'camera1', name: 'Hall', stream: 'hall', hubUrl: 'http://hub.local:1984' };
    await repo.cameras.replace('home1', [camera]);
    expect(await repo.cameras.list('home1')).toEqual([camera]);
    expect(await repo.cameras.list('home2')).toEqual([]);
    expect(() => normalizeCameras([camera, camera])).toThrow();
    await repo.cameras.replace('home1', []);
    expect(await repo.cameras.list('home1')).toEqual([]);
  });
});
