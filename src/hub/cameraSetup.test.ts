import { describe, expect, it } from 'vitest';
import { buildCameraCatalog, hubCameraWebRtcUrl } from './cameraSetup';

const cameras = [
  { id: 'camera-a', name: ' Living Room ', stream: 'living_room' },
  { id: 'camera-b', name: 'Hallway', stream: 'hallway' },
];

describe('Hub camera catalog', () => {
  it('publishes stable IDs, display names, named streams, and a credential-free LAN origin', () => {
    expect(buildCameraCatalog('http://lookout-hub.local:1984/', cameras)).toEqual([
      {
        id: 'camera-a',
        name: 'Living Room',
        stream: 'living_room',
        hubUrl: 'http://lookout-hub.local:1984',
      },
      {
        id: 'camera-b',
        name: 'Hallway',
        stream: 'hallway',
        hubUrl: 'http://lookout-hub.local:1984',
      },
    ]);
  });

  it('requires a Hub origin a paired phone can use and distinct stream names', () => {
    expect(() => buildCameraCatalog('http://localhost:1984', cameras)).toThrow(/Hub address/);
    expect(() => buildCameraCatalog('http://user:pass@lookout-hub.local:1984', cameras)).toThrow(
      /Hub address/,
    );
    expect(() => buildCameraCatalog('http://lookout-hub.local:1984', [
      cameras[0]!,
      { ...cameras[1]!, stream: ' living_room ' },
    ])).toThrow(/different stream name/);
    expect(() => buildCameraCatalog('http://lookout-hub.local:1984', [
      { ...cameras[0]!, stream: 'rtsp://camera/live' },
    ])).toThrow(/Stream names/);
  });

  it('keeps the Hub browser on loopback for HTTP and preserves HTTPS origins', () => {
    const camera = buildCameraCatalog('http://lookout-hub.local:1984', cameras)[1]!;
    expect(hubCameraWebRtcUrl(camera)).toBe('http://localhost:1984/api/webrtc?src=hallway');
    expect(hubCameraWebRtcUrl({ ...camera, hubUrl: 'https://lookout-hub.local:8443' })).toBe(
      'https://lookout-hub.local:8443/api/webrtc?src=hallway',
    );
  });
});
