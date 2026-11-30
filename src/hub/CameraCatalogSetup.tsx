import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { CameraConfig } from '@/data/cameraCatalog';
import type { LookoutRepos } from '@/data/repos';
import { openWebRtcSource } from '@/vision/source';
import { buildCameraCatalog, hubCameraWebRtcUrl, loadHubCameraCatalog, saveHubCameraCatalog, type CameraDraft } from './cameraSetup';

const inputStyle = 'min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-white px-3 text-sm';
const buttonStyle = 'inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3 text-xs font-semibold text-[#0F766E] disabled:opacity-50';

interface CameraCatalogSetupProps {
  homeId: string;
  repository?: LookoutRepos['cameras'];
  monitoringUrl: string;
  onMonitor: (camera: CameraConfig) => void;
  onCatalogChange: (cameras: CameraConfig[]) => void;
}

function waitForFrame(video: HTMLVideoElement, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (video.videoWidth > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('loadeddata', ready);
      signal.removeEventListener('abort', abort);
    };
    const ready = () => {
      cleanup();
      resolve();
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('Connected to go2rtc, but no video frame arrived.'));
    }, 8000);
    video.addEventListener('loadeddata', ready, { once: true });
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function CameraCatalogSetup({ homeId, repository, monitoringUrl, onMonitor, onCatalogChange }: CameraCatalogSetupProps) {
  const [cached] = useState(() => loadHubCameraCatalog(homeId));
  const [hubUrl, setHubUrl] = useState(cached[0]?.hubUrl ?? '');
  const [cameras, setCameras] = useState<CameraDraft[]>(cached);
  const [loading, setLoading] = useState(Boolean(repository));
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<string>();
  const [testing, setTesting] = useState<string>();
  const [testResult, setTestResult] = useState<{ id: string; text: string }>();
  const testController = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!repository) return;
    let active = true;
    setLoading(true);
    setLoadFailed(false);
    setMessage(undefined);
    void repository.list(homeId).then((entries) => {
      if (!active) return;
      setCameras(entries);
      setHubUrl(entries[0]?.hubUrl ?? '');
      setDirty(false);
      saveHubCameraCatalog(homeId, entries);
      onCatalogChange(entries);
    }).catch(() => {
      if (!active) return;
      setLoadFailed(true);
      setMessage('Could not load cameras from this home. Retry before editing the shared list.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [homeId, repository, loadAttempt, onCatalogChange]);

  useEffect(() => () => testController.current?.abort(), []);

  const changed = () => {
    setDirty(true);
    setMessage(undefined);
    setTestResult(undefined);
  };

  const updateCamera = (id: string, field: 'name' | 'stream', value: string) => {
    setCameras((entries) => entries.map((entry) => entry.id === id ? { ...entry, [field]: value } : entry));
    changed();
  };

  const save = async () => {
    setSaving(true);
    try {
      const entries = buildCameraCatalog(hubUrl, cameras);
      await repository?.replace(homeId, entries);
      saveHubCameraCatalog(homeId, entries);
      setCameras(entries);
      if (entries[0]) setHubUrl(entries[0].hubUrl);
      setDirty(false);
      onCatalogChange(entries);
      setMessage(repository ? 'Camera list saved for paired phones.' : 'Camera list saved on this Hub.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save cameras. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const testCamera = async (camera: CameraDraft) => {
    const controller = new AbortController();
    testController.current = controller;
    setTesting(camera.id);
    setTestResult(undefined);
    let handle: Awaited<ReturnType<typeof openWebRtcSource>> | undefined;
    try {
      const config = buildCameraCatalog(hubUrl, [camera])[0]!;
      const video = document.createElement('video');
      handle = await openWebRtcSource(video, hubCameraWebRtcUrl(config), { signal: controller.signal });
      await waitForFrame(video, controller.signal);
      setTestResult({ id: camera.id, text: 'Video received.' });
    } catch (error) {
      if (!controller.signal.aborted) {
        setTestResult({ id: camera.id, text: error instanceof Error ? error.message : 'Could not test this camera.' });
      }
    } finally {
      handle?.stop();
      if (!controller.signal.aborted) setTesting(undefined);
    }
  };

  const useCamera = (camera: CameraDraft) => {
    try {
      onMonitor(buildCameraCatalog(hubUrl, [camera])[0]!);
    } catch (error) {
      setTestResult({ id: camera.id, text: error instanceof Error ? error.message : 'Check this camera’s settings.' });
    }
  };

  return (
    <section className="space-y-3 rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] p-4">
      <div>
        <h3 className="text-sm font-semibold">Cameras for this home</h3>
        <p className="mt-1 text-xs text-[#525D70]">Set up streams in go2rtc, then add their room and stream names here.</p>
      </div>
      <fieldset disabled={loading || saving || Boolean(testing)} className="space-y-3">
        <label className="block space-y-1 text-xs font-semibold">
          <span>Local Hub address</span>
          <input
            className={inputStyle}
            value={hubUrl}
            onChange={(event) => { setHubUrl(event.target.value); changed(); }}
            placeholder="http://lookout-hub.local:1984"
            type="url"
          />
        </label>
        {cameras.map((camera) => {
          let selected = false;
          try {
            selected = hubCameraWebRtcUrl(buildCameraCatalog(hubUrl, [camera])[0]!) === monitoringUrl;
          } catch { /* Incomplete rows can still be edited. */ }
          return (
            <div key={camera.id} className="space-y-2 rounded-xl border border-[#E5E1D8] bg-white p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block space-y-1 text-xs font-semibold">
                  <span>Room name</span>
                  <input className={inputStyle} value={camera.name} placeholder="Living room" maxLength={80}
                    onChange={(event) => updateCamera(camera.id, 'name', event.target.value)} />
                </label>
                <label className="block space-y-1 text-xs font-semibold">
                  <span>go2rtc stream name</span>
                  <input className={inputStyle} value={camera.stream} placeholder="living_room" maxLength={64}
                    onChange={(event) => updateCamera(camera.id, 'stream', event.target.value)} />
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonStyle} onClick={() => void testCamera(camera)}>
                  {testing === camera.id ? 'Testing video…' : 'Test video'}
                </button>
                <button type="button" className={buttonStyle} aria-pressed={selected} onClick={() => useCamera(camera)}>
                  {selected ? 'Selected camera' : 'Show on Hub'}
                </button>
                <button type="button" className={buttonStyle} onClick={() => {
                  setCameras((entries) => entries.filter(({ id }) => id !== camera.id));
                  changed();
                }}>
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Remove
                </button>
              </div>
              {testResult?.id === camera.id && <p role="status" className="text-xs text-[#525D70]">{testResult.text}</p>}
            </div>
          );
        })}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={loadFailed} className={buttonStyle} onClick={() => {
            setCameras((entries) => [...entries, { id: crypto.randomUUID(), name: '', stream: '' }]);
            changed();
          }}>
            <Plus className="h-4 w-4" aria-hidden="true" /> Add camera
          </button>
          <button type="button" disabled={loadFailed || !dirty} className={buttonStyle} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save cameras'}
          </button>
          {loadFailed && (
            <button type="button" className={buttonStyle} onClick={() => setLoadAttempt((attempt) => attempt + 1)}>
              Retry loading
            </button>
          )}
        </div>
      </fieldset>
      {(message || loading) && <p role="status" className="text-xs text-[#525D70]">{message ?? 'Loading cameras…'}</p>}
    </section>
  );
}
