import { describe, expect, it } from 'vitest';
import type { Zone } from '@contract/types';
import { createSharedIncidentClaims, replaceCameraZones, zonesForCamera } from './cameraZones';

const zones: Zone[] = [
  { id: 'old', name: 'Old zone', type: 'normal', points: [[0, 0], [1, 0], [1, 1]] },
  { id: 'door-a', cameraId: 'a', overlapGroup: 'door', name: 'Door', type: 'normal', points: [[0, 0], [1, 0], [1, 1]] },
  { id: 'door-b', cameraId: 'b', overlapGroup: 'door', name: 'Door', type: 'normal', points: [[0, 0], [1, 0], [1, 1]] },
  { id: 'door-c', cameraId: 'c', name: 'Door', type: 'normal', points: [[0, 0], [1, 0], [1, 1]] },
];

describe('camera zones', () => {
  it('applies unassigned zones to the primary feed and preserves other camera zones when editing', () => {
    expect(zonesForCamera(zones, 'a', 'a').map(({ id }) => id)).toEqual(['old', 'door-a']);
    expect(zonesForCamera(zones, 'b', 'a').map(({ id }) => id)).toEqual(['door-b']);
    expect(replaceCameraZones(zones, 'a', 'a', [zones[0]!]).map(({ id, cameraId }) => [id, cameraId]))
      .toEqual([['door-b', 'b'], ['door-c', 'c'], ['old', 'a']]);
  });
});

describe('shared incident claims', () => {
  it('shares a concurrent alert only for configured overlap and retains independent events', async () => {
    const claim = createSharedIncidentClaims(() => zones, 'a');
    let write: (id: string) => void = () => {};
    const input = { zone: 'Door', type: 'fall' as const, detectedAt: 1000 };
    const first = claim({ ...input, cameraId: 'a' }, () => new Promise((resolve) => { write = resolve; }));
    const overlap = claim({ ...input, cameraId: 'b', detectedAt: 1200 }, async () => 'should-not-create');
    const independent = claim({ ...input, cameraId: 'c' }, async () => 'separate-room');
    write('canonical');
    await expect(first).resolves.toEqual({ id: 'canonical', created: true });
    await expect(overlap).resolves.toEqual({ id: 'canonical', created: false });
    await expect(independent).resolves.toEqual({ id: 'separate-room', created: true });
    await expect(claim({ ...input, cameraId: 'b', detectedAt: 1400 }, async () => 'second-person'))
      .resolves.toEqual({ id: 'second-person', created: true });
  });

  it('does not suppress a stronger push from the second camera', async () => {
    const claim = createSharedIncidentClaims(() => zones, 'a');
    const input = { zone: 'Door', type: 'fall' as const, detectedAt: 1000 };
    await claim({ ...input, cameraId: 'a', severity: 'check_in' }, async () => 'check-in');
    await expect(claim({ ...input, cameraId: 'b', severity: 'urgent' }, async () => 'urgent'))
      .resolves.toEqual({ id: 'urgent', created: true });
  });
});
