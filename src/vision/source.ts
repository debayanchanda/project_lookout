/**
 * Video source adapters for Lookout Hub and Demo/Try views.
 * Supports bundled demo clips, webcam (getUserMedia), local files, and go2rtc WebRTC.
 */

export type VideoSourceKind = 'clip' | 'webcam' | 'webrtc' | 'file';

export interface DemoClip {
  id: string;
  label: string;
  description: string;
  url: string;
  fallbackUrl?: string;
  fixtureKey: string;
  defaultClockHHMM: string;
}

export const DEMO_CLIPS: DemoClip[] = [
  { id: 'fall', label: 'A fall while walking', description: 'Real staged research footage. A person falls while walking and remains on the floor. GMDCSA24, Ekram Alam et al. (MIT license).', url: '/demos/real/fall.mp4', fixtureKey: 'fall', defaultClockHHMM: '14:02' },
  { id: 'daily-activity', label: 'Lying down on a bed', description: 'Real research footage: sitting, then deliberately lying on a bed. GMDCSA24, Ekram Alam et al. (MIT license).', url: '/demos/real/daily-activity.mp4', fixtureKey: 'bend', defaultClockHHMM: '12:00' },
];

/** Areas matched to each research camera, never reused for personal footage. */
export const DEMO_BED_POINTS: [number, number][] = [[.20,.36],[.58,.36],[.60,.60],[.14,.60]];
export const DEMO_SCENE_ZONES: import('@contract/types').Zone[] = [
  { id: 'research-room', name: 'Room', type: 'normal', points: [[0,0],[1,0],[1,1],[0,1]] },
  { id: 'research-bed', name: 'Bed', type: 'bed', points: DEMO_BED_POINTS },
];
export function demoZonesForClip(id: string): import('@contract/types').Zone[] {
  return id === 'daily-activity' ? [
    { id: 'activity-bed', name: 'Bed', type: 'bed', points: [[.06,.37],[.89,.37],[.89,.85],[.06,.85]] },
  ] : DEMO_SCENE_ZONES;
}

export interface VideoSourceHandle {
  stop(): void;
  kind: VideoSourceKind;
  pc?: RTCPeerConnection;
}

function resetVideoElement(video: HTMLVideoElement): void {
  try {
    video.pause();
  } catch {
    // ignore
  }
  const existingStream = video.srcObject as MediaStream | null;
  if (existingStream && typeof existingStream.getTracks === 'function') {
    for (const track of existingStream.getTracks()) {
      track.stop();
    }
  }
  video.srcObject = null;
  video.removeAttribute('src');
  if (typeof video.load === 'function') {
    try {
      video.load();
    } catch {
      // ignore in jsdom
    }
  }
}

const pendingVideoLoads = new WeakMap<HTMLVideoElement, () => void>();
const sourceOwners = new WeakMap<HTMLVideoElement, symbol>();

function loadVideoUrl(
  video: HTMLVideoElement,
  url: string,
  fallbackUrl?: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    pendingVideoLoads.get(video)?.();
    let triedFallback = false;
    const abort = () => { cleanup(); reject(new Error('Video source changed before loading completed.')); };
    pendingVideoLoads.set(video, abort);

    const cleanup = () => {
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('canplay', onReady);
      video.removeEventListener('error', onError);
      if (pendingVideoLoads.get(video) === abort) pendingVideoLoads.delete(video);
    };

    const onReady = () => {
      cleanup();
      resolve();
    };

    const onError = () => {
      if (!triedFallback && fallbackUrl && fallbackUrl !== url) {
        triedFallback = true;
        video.src = fallbackUrl;
        video.load();
        return;
      }
      cleanup();
      reject(new Error(`Could not load video clip from ${triedFallback ? fallbackUrl : url}.`));
    };

    video.addEventListener('loadeddata', onReady, { once: true });
    video.addEventListener('canplay', onReady, { once: true });
    video.addEventListener('error', onError);

    video.muted = true;
    video.playsInline = true;
    video.loop = false;
    video.crossOrigin = 'anonymous';
    video.src = url;
    if (typeof video.load === 'function') {
      video.load();
    }
  });
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 1500): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      clearTimeout(timer);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1'
  );
}

/**
 * Connects a <video> element to a go2rtc WebRTC stream via SDP offer/answer
 * (go2rtc `/api/webrtc?src=...` or standard WHEP POST `application/sdp`).
 */
export async function openWebRtcSource(
  video: HTMLVideoElement,
  url: string,
  opts?: { timeoutMs?: number; signal?: AbortSignal; ownsVideo?: () => boolean },
): Promise<{ stop(): void; pc: RTCPeerConnection }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid camera WebRTC URL: "${url}". Expected e.g. http://localhost:1984/api/webrtc?src=camera`);
  }

  if (
    typeof window !== 'undefined' &&
    window.location?.protocol === 'https:' &&
    parsed.protocol === 'http:' &&
    !isLocalHostname(parsed.hostname)
  ) {
    throw new Error(
      'Browsers block HTTP LAN camera URLs from an HTTPS page (mixed content). Run go2rtc on this Hub computer and connect via http://localhost:1984/api/webrtc?src=...',
    );
  }

  if (typeof RTCPeerConnection === 'undefined') {
    throw new Error('WebRTC is not supported in this browser.');
  }

  const ownsVideo = opts?.ownsVideo ?? (() => true);
  if (opts?.signal?.aborted || !ownsVideo()) {
    throw new Error('Video source changed before WebRTC connection completed.');
  }

  resetVideoElement(video);

  const pc = new RTCPeerConnection({
    iceServers: isLocalHostname(parsed.hostname)
      ? []
      : [{ urls: 'stun:stun.l.google.com:19302' }],
  });

  let stopped = false;
  const fetchController = new AbortController();
  const timeoutMs = opts?.timeoutMs ?? 10_000;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    fetchController.abort();
    try {
      pc.ontrack = null;
      pc.close();
    } catch {
      // ignore
    }
    if (ownsVideo()) {
      resetVideoElement(video);
    }
  };

  const onExternalAbort = () => {
    stop();
  };
  opts?.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const ensureStillActive = () => {
    if (stopped || opts?.signal?.aborted || !ownsVideo()) {
      throw new Error('Video source changed before WebRTC connection completed.');
    }
  };

  try {
    pc.addTransceiver('video', { direction: 'recvonly' });

    pc.ontrack = (ev) => {
      if (stopped || !ownsVideo()) return;
      const stream = ev.streams?.[0] ?? new MediaStream([ev.track]);
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      void video.play().catch(() => {
        // Autoplay may wait for user interaction; caller can resume.
      });
    };

    const offer = await pc.createOffer();
    ensureStillActive();
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, 1500);
    ensureStillActive();

    const localSdp = pc.localDescription?.sdp ?? offer.sdp ?? '';
    let response: Response;
    let timedOut = false;
    const fetchTimer = setTimeout(() => {
      timedOut = true;
      fetchController.abort();
    }, timeoutMs);
    try {
      response = await fetch(parsed.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/sdp',
          Accept: 'application/sdp, application/json, text/plain',
        },
        body: localSdp,
        signal: fetchController.signal,
      });
    } catch (err) {
      if (stopped || opts?.signal?.aborted || !ownsVideo()) {
        throw new Error('Video source changed before WebRTC connection completed.');
      }
      if (timedOut) {
        throw new Error(
          `Timed out waiting for go2rtc at ${parsed.origin} after ${Math.round(timeoutMs / 1000)} s. Check that go2rtc is running and reachable.`,
        );
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Could not reach go2rtc at ${parsed.origin}. Check that go2rtc is running locally with api.origin="*" and that Chrome Private Network Access is allowed (${detail}).`,
      );
    } finally {
      clearTimeout(fetchTimer);
    }

    ensureStillActive();

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error('Camera login failed or unauthorized (HTTP ' + response.status + '). Check go2rtc camera credentials.');
      }
      if (response.status === 404) {
        throw new Error(`Camera stream not found at ${parsed.pathname}${parsed.search} (HTTP 404). Check the stream name in go2rtc.yaml.`);
      }
      throw new Error(`go2rtc WebRTC handshake failed with HTTP ${response.status}.`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    const bodyText = await response.text();
    ensureStillActive();
    let answerSdp = bodyText;

    if (contentType.includes('application/json') || bodyText.trimStart().startsWith('{')) {
      try {
        const parsedJson = JSON.parse(bodyText) as { sdp?: string; value?: string };
        if (typeof parsedJson.sdp === 'string') {
          answerSdp = parsedJson.sdp;
        } else if (typeof parsedJson.value === 'string') {
          answerSdp = parsedJson.value;
        }
      } catch {
        // keep raw text
      }
    }

    answerSdp = `${answerSdp.trim().replace(/\r?\n/g, '\r\n')}\r\n`;

    if (!answerSdp.includes('v=0')) {
      throw new Error('go2rtc returned an unexpected WebRTC answer (missing SDP session description).');
    }

    ensureStillActive();

    await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
    ensureStillActive();
    opts?.signal?.removeEventListener('abort', onExternalAbort);
    return { stop, pc };
  } catch (err) {
    opts?.signal?.removeEventListener('abort', onExternalAbort);
    stop();
    throw err;
  }
}

/**
 * Opens a video source and attaches it to the supplied <video> element.
 */
export async function openSource(
  video: HTMLVideoElement,
  kind: VideoSourceKind,
  arg?: string | File,
): Promise<VideoSourceHandle> {
  pendingVideoLoads.get(video)?.();
  const owner = Symbol('video-source');
  sourceOwners.set(video, owner);
  const ownsVideo = () => sourceOwners.get(video) === owner;
  const stopVideo = () => { if (ownsVideo()) { pendingVideoLoads.get(video)?.(); resetVideoElement(video); } };
  resetVideoElement(video);

  switch (kind) {
    case 'clip': {
      const clipArg = typeof arg === 'string' && arg.length > 0 ? arg : DEMO_CLIPS[0].id;
      const matchedClip = DEMO_CLIPS.find(
        (c) => c.id === clipArg || c.url === clipArg || c.fallbackUrl === clipArg,
      );
      const primaryUrl = matchedClip ? matchedClip.url : clipArg;
      const fallbackUrl = matchedClip?.fallbackUrl;

      await loadVideoUrl(video, primaryUrl, fallbackUrl);
      try {
        await video.play();
      } catch {
        // Video is loaded and muted; caller or user gesture can trigger play if blocked.
      }
      return {
        kind: 'clip',
        stop: stopVideo,
      };
    }

    case 'webcam': {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Webcam access (getUserMedia) is not available in this browser.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, ...(typeof arg === 'string' && arg ? { deviceId: { exact: arg } } : {}) },
        audio: false,
      });
      if (!ownsVideo()) {
        stream.getTracks().forEach(track => track.stop());
        throw new Error('Camera source changed while permission was pending.');
      }
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      try {
        await video.play();
      } catch {
        // ignore if autoplay deferred
      }
      return {
        kind: 'webcam',
        stop: () => {
          for (const track of stream.getTracks()) {
            track.stop();
          }
          stopVideo();
        },
      };
    }

    case 'file': {
      if (!(arg instanceof Blob)) {
        throw new Error('A local video File is required for source kind "file".');
      }
      const objectUrl = URL.createObjectURL(arg);
      try {
        await loadVideoUrl(video, objectUrl);
        try {
          await video.play();
        } catch {
          // ignore if autoplay deferred
        }
      } catch (err) {
        URL.revokeObjectURL(objectUrl);
        throw err;
      }
      let revoked = false;
      return {
        kind: 'file',
        stop: () => {
          stopVideo();
          if (!revoked) {
            revoked = true;
            URL.revokeObjectURL(objectUrl);
          }
        },
      };
    }

    case 'webrtc': {
      if (typeof arg !== 'string' || !arg.trim()) {
        throw new Error('A go2rtc WebRTC URL is required for source kind "webrtc".');
      }
      const controller = new AbortController();
      const abortPending = () => controller.abort();
      pendingVideoLoads.set(video, abortPending);
      try {
        const handle = await openWebRtcSource(video, arg.trim(), {
          signal: controller.signal,
          ownsVideo,
        });
        if (pendingVideoLoads.get(video) === abortPending) {
          pendingVideoLoads.delete(video);
        }
        return {
          kind: 'webrtc',
          pc: handle.pc,
          stop: handle.stop,
        };
      } catch (err) {
        if (pendingVideoLoads.get(video) === abortPending) {
          pendingVideoLoads.delete(video);
        }
        throw err;
      }
    }
  }
}
