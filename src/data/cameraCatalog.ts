export interface CameraConfig {
  id: string;
  name: string;
  stream: string;
  hubUrl: string;
}

export type CameraState = 'connecting' | 'online' | 'offline';

export function normalizeCameraHubUrl(value: string): string | null {
  const input = value.trim();
  if (!/^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?\/?$/i.test(input)) return null;
  try {
    const url = new URL(input);
    const host = url.hostname;
    const octet = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
    const lan = new RegExp(`^(?:10\\.${octet}|192\\.168|172\\.(?:1[6-9]|2[0-9]|3[01])|169\\.254)\\.${octet}\\.${octet}$`);
    if (!lan.test(host) && !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+local$/.test(host)) {
      return null;
    }
    const inputHost = input.replace(/^https?:\/\//i, '').split(/[:/]/)[0];
    return inputHost.toLowerCase() === host ? url.origin : null;
  } catch {
    return null;
  }
}

export function normalizeCameras(cameras: CameraConfig[]): CameraConfig[] {
  const ids = new Set<string>();
  return cameras.map(({ id, name, stream, hubUrl }) => {
    const origin = normalizeCameraHubUrl(hubUrl);
    const label = name.trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || ids.has(id) ||
        !label || label.length > 80 || !/^[A-Za-z0-9_-]{1,64}$/.test(stream) || !origin) {
      throw new Error('Each camera needs a unique ID, room name, stream name and local Hub address.');
    }
    ids.add(id);
    return { id, name: label, stream, hubUrl: origin };
  });
}
