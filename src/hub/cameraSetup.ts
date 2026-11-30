import { normalizeCameraHubUrl, normalizeCameras, type CameraConfig } from '@/data/cameraCatalog';

export type CameraDraft = Pick<CameraConfig, 'id' | 'name' | 'stream'>;

export function buildCameraCatalog(hubUrl: string, drafts: CameraDraft[]): CameraConfig[] {
  if (drafts.length === 0) return [];
  const origin = normalizeCameraHubUrl(hubUrl);
  if (!origin) {
    throw new Error('Enter a local Hub address such as http://lookout-hub.local:1984.');
  }

  const streams = new Set<string>();
  const cameras = drafts.map(({ id, name, stream }) => {
    const label = name.trim();
    const alias = stream.trim();
    if (!label || label.length > 80) throw new Error('Give each camera a room name of up to 80 characters.');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(alias)) {
      throw new Error('Stream names can use up to 64 letters, numbers, underscores, or hyphens.');
    }
    if (streams.has(alias)) throw new Error('Give each camera a different stream name.');
    streams.add(alias);
    return { id, name: label, stream: alias, hubUrl: origin };
  });

  return normalizeCameras(cameras);
}

export function hubCameraWebRtcUrl(camera: CameraConfig): string {
  const origin = new URL(camera.hubUrl);
  // A hosted HTTPS Hub page can fetch plain HTTP go2rtc through loopback.
  if (origin.protocol === 'http:') origin.hostname = 'localhost';
  const url = new URL('/api/webrtc', origin);
  url.searchParams.set('src', camera.stream);
  return url.toString();
}

function storageKey(homeId: string): string {
  return `lookout_hub_cameras_${homeId}`;
}

export function loadHubCameraCatalog(homeId: string): CameraConfig[] {
  try {
    const stored = localStorage.getItem(storageKey(homeId));
    return stored ? normalizeCameras(JSON.parse(stored) as CameraConfig[]) : [];
  } catch {
    return [];
  }
}

export function saveHubCameraCatalog(homeId: string, cameras: CameraConfig[]): void {
  try {
    localStorage.setItem(storageKey(homeId), JSON.stringify(cameras));
  } catch {
    // Some browsers block storage even though the paired catalog can be saved.
  }
}

export function rememberPrimaryHubCamera(homeId: string, cameraId?: string): string | null {
  const key = `${storageKey(homeId)}_primary`;
  try {
    if (cameraId) localStorage.setItem(key, cameraId);
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
