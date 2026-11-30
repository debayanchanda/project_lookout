import type { AlertDoc, Zone } from '@contract/types';
import type { AlertServiceDeps } from '@/alerts/alertService';

export function zonesForCamera(zones: Zone[], cameraId?: string, primaryCameraId?: string): Zone[] {
  return zones.filter((zone) => zone.cameraId === cameraId || (!zone.cameraId && cameraId === primaryCameraId));
}

export function replaceCameraZones(
  zones: Zone[],
  cameraId: string,
  primaryCameraId: string,
  replacements: Zone[],
): Zone[] {
  const scopedIds = new Set(zonesForCamera(zones, cameraId, primaryCameraId).map(({ id }) => id));
  return [
    ...zones.filter(({ id }) => !scopedIds.has(id)),
    ...replacements.map((zone) => ({ ...zone, cameraId })),
  ];
}

type IncidentClaim = NonNullable<AlertServiceDeps['claimSharedIncident']>;
const OVERLAP_WINDOW_MS = 3000;

interface SharedIncident {
  group: string;
  type: 'fall' | 'help';
  severity?: AlertDoc['severity'];
  detectedAt: number;
  seenAt: number;
  cameraIds: Set<string>;
  alertId: Promise<string>;
}

export function createSharedIncidentClaims(getZones: () => Zone[], primaryCameraId: string): IncidentClaim {
  let incidents: SharedIncident[] = [];
  return async (input, create) => {
    const zones = zonesForCamera(getZones(), input.cameraId, primaryCameraId).filter(({ name }) => name === input.zone);
    const group = zones.length === 1 ? zones[0]?.overlapGroup : undefined;
    if (!group || !Number.isFinite(input.detectedAt)) return { id: await create(), created: true };

    const now = Date.now();
    incidents = incidents.filter((entry) => now - entry.seenAt <= OVERLAP_WINDOW_MS);
    const candidates = incidents.filter((entry) =>
      entry.group === group && entry.type === input.type && entry.severity === input.severity &&
      Math.abs(entry.detectedAt - input.detectedAt) <= OVERLAP_WINDOW_MS);
    const candidate = candidates.length === 1 ? candidates[0] : undefined;
    if (candidate && !candidate.cameraIds.has(input.cameraId)) {
      candidate.cameraIds.add(input.cameraId);
      try {
        return { id: await candidate.alertId, created: false };
      } catch {
        // This camera can still publish a safety alert if the other write failed.
        candidate.cameraIds.delete(input.cameraId);
      }
    }

    const entry = {
      group,
      type: input.type,
      severity: input.severity,
      detectedAt: input.detectedAt,
      seenAt: now,
      cameraIds: new Set([input.cameraId]),
      alertId: create(),
    };
    incidents.push(entry);
    try {
      return { id: await entry.alertId, created: true };
    } catch (error) {
      incidents = incidents.filter((value) => value !== entry);
      throw error;
    }
  };
}
