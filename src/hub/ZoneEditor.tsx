import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Check,
  Edit3,
  Loader2,
  MapPin,
  Pentagon,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { Zone, ZoneType } from '@contract/types';
import { detectRoomZones } from '@/ai/zoneDetect';
import { LOCAL_DEMO_UID } from '@/data/auth';
import { loadConfig } from '@/data/config';
import { ai, firebaseConfigured } from '@/data/firebase';
import { firestoreRepos } from '@/data/repos';
import { replaceCameraZones } from '@/hub/cameraZones';
import { Toast, ZoneOverlay } from '@/ui';
import { LookoutMark } from '@/ui/LookoutBrand';

export const HUB_SNAPSHOT_SESSION_KEY = 'lookout_hub_snapshot';

export function hubZonesStorageKey(homeId: string): string {
  return `lookout_hub_zones_${homeId}`;
}

export interface ZoneEditorProps {
  homeId?: string;
  initialZones?: Zone[];
  snapshotUrl?: string | null;
  onSave?: (zones: Zone[]) => void | Promise<void>;
  onCancel?: () => void;
  embedded?: boolean;
}

const ZONE_TYPES: Array<{ value: ZoneType; label: string; hint: string }> = [
  { value: 'normal', label: 'Normal room', hint: 'Standard room area (e.g. kitchen, living room).' },
  { value: 'bed', label: 'Bed', hint: 'Exempts lying down from fall alerts.' },
  { value: 'sofa', label: 'Sofa', hint: 'Exempts resting/napping on the sofa from fall alerts.' },
  { value: 'ignore', label: 'Ignore', hint: 'Ignores TV screens, mirrors, or framed photos.' },
  { value: 'exit', label: 'Exit / doorway', hint: 'Tracks leaving the room for absence checks.' },
];

const TYPE_PILL_STYLES: Record<ZoneType, string> = {
  normal: 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]',
  bed: 'border-indigo-200 bg-indigo-50 text-indigo-900',
  sofa: 'border-indigo-200 bg-indigo-50 text-indigo-900',
  ignore: 'border-slate-300 bg-slate-100 text-slate-800',
  exit: 'border-amber-300 bg-amber-50 text-amber-950',
};

function readActiveHubHomeId(): string {
  try {
    const raw = localStorage.getItem('lookout_hub_active_home');
    if (raw) {
      const parsed = JSON.parse(raw) as { homeId?: string };
      if (parsed.homeId) return parsed.homeId;
    }
  } catch {
    // ignore
  }
  return 'demo-local-home';
}

function readLocalZones(homeId: string): Zone[] | null {
  try {
    const raw = localStorage.getItem(hubZonesStorageKey(homeId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Zone[];
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // ignore
  }
  return null;
}

function writeLocalZones(homeId: string, zones: Zone[]): void {
  try {
    localStorage.setItem(hubZonesStorageKey(homeId), JSON.stringify(zones));
  } catch {
    // ignore
  }
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, Math.round(n * 1000) / 1000));
}

export function ZoneEditor({
  homeId: homeIdProp,
  initialZones,
  snapshotUrl: snapshotUrlProp,
  onSave,
  onCancel,
  embedded = false,
}: ZoneEditorProps = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const locState = (location.state as {
    homeId?: string;
    zones?: Zone[];
    allZones?: Zone[];
    snapshotUrl?: string;
    camera?: { id: string; name: string; primaryCameraId: string };
  } | null) ?? null;
  const camera = locState?.camera;

  const homeId = homeIdProp ?? locState?.homeId ?? readActiveHubHomeId();


  const [zones, setZones] = useState<Zone[]>(() => {
    if (initialZones) return initialZones;
    if (locState?.zones) return locState.zones;
    return readLocalZones(homeId) ?? [];
  });

  const [draftPoints, setDraftPoints] = useState<[number, number][]>([]);
  const [zoneName, setZoneName] = useState('');
  const [zoneType, setZoneType] = useState<ZoneType>('normal');
  const [activeZoneId, setActiveZoneId] = useState<string | null>(null);
  const [editingZoneId, setEditingZoneId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<ZoneType>('normal');
  const [editOverlap, setEditOverlap] = useState('');
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);

  const resolvedSnapshotUrl = useMemo(() => {
    if (snapshotUrlProp) return snapshotUrlProp;
    if (locState?.snapshotUrl) return locState.snapshotUrl;
    try {
      const fromSession = sessionStorage.getItem(HUB_SNAPSHOT_SESSION_KEY);
      if (fromSession) return fromSession;
    } catch {
      // ignore
    }
    return '/demos/sample.jpg';
  }, [snapshotUrlProp, locState?.snapshotUrl]);

  // If standalone & Firebase is configured, try loading saved home zones from Firestore
  useEffect(() => {
    if (initialZones || locState?.zones) return;
    if (!firebaseConfigured || homeId === 'demo-local-home') return;

    let active = true;
    void firestoreRepos.homes
      .get(homeId)
      .then((home) => {
        if (active && home && Array.isArray(home.zones) && home.zones.length > 0) {
          setZones(home.zones);
        }
      })
      .catch(() => {
        // Keep local/default zones
      });
    return () => {
      active = false;
    };
  }, [homeId, initialZones, locState?.zones]);

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const nx = clamp01((e.clientX - rect.left) / rect.width);
    const ny = clamp01((e.clientY - rect.top) / rect.height);

    // Avoid duplicating the exact same vertex on double-click's second click
    setDraftPoints((prev) => {
      const last = prev[prev.length - 1];
      if (last && Math.hypot(last[0] - nx, last[1] - ny) < 0.01) {
        return prev;
      }
      return [...prev, [nx, ny]];
    });
  };

  const closeDraftPolygon = () => {
    if (draftPoints.length < 3) {
      setStatusMessage('Click at least 3 corners on the room view before closing a zone.');
      return;
    }
    const cleanName = zoneName.trim() || `zone_${zones.length + 1}`;
    const newZone: Zone = {
      id: `zone-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      type: zoneType,
      points: draftPoints,
    };
    setZones((prev) => [...prev, newZone]);
    setDraftPoints([]);
    setZoneName('');
    setActiveZoneId(newZone.id);
    setStatusMessage(`Added "${cleanName}" zone.`);
  };

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (draftPoints.length >= 3) {
      closeDraftPolygon();
    }
  };

  const startRename = (z: Zone) => {
    setEditingZoneId(z.id);
    setEditName(z.name);
    setEditType(z.type);
    setEditOverlap(z.overlapGroup ?? '');
    setActiveZoneId(z.id);
  };

  const saveRename = (id: string) => {
    const trimmed = editName.trim();
    if (!trimmed) return;
    const overlapGroup = editOverlap.trim();
    if (overlapGroup && !/^[A-Za-z0-9_-]{1,64}$/.test(overlapGroup)) {
      setStatusMessage('Shared alert areas can use letters, numbers, underscores, and hyphens.');
      return;
    }
    setZones((prev) =>
      prev.map((z) => {
        if (z.id !== id) return z;
        const { overlapGroup: previousGroup, ...zone } = z;
        const group = camera ? overlapGroup : previousGroup;
        return { ...zone, name: trimmed, type: editType, ...(group ? { overlapGroup: group } : {}) };
      }),
    );
    setEditingZoneId(null);
  };

  const deleteZone = (id: string) => {
    setZones((prev) => prev.filter((z) => z.id !== id));
    if (activeZoneId === id) setActiveZoneId(null);
    if (editingZoneId === id) setEditingZoneId(null);
  };

  const handleAutoDetectZones = async () => {
    setDetecting(true);
    setStatusMessage(null);
    try {
      const cfg = await loadConfig();
      const result = await detectRoomZones({
        aiInstance: ai,
        snapshotDataUrl: resolvedSnapshotUrl,
        cloudModel: cfg.ai.cloudFastModel,
      });
      if (result.zones.length === 0) {
        setStatusMessage(
          'No clear bed, sofa, TV, or doorway zones were detected. Try drawing them manually.',
        );
        return;
      }
      setZones(result.zones);
      setDraftPoints([]);
      setActiveZoneId(result.zones[0]?.id ?? null);
      const via = result.route === 'on_device' ? 'on-device AI' : 'Gemini (Firebase AI Logic)';
      setStatusMessage(
        `Detected ${result.zones.length} zone${result.zones.length === 1 ? '' : 's'} via ${via} (${result.latencyMs} ms). Review and click Save zones.`,
      );
    } catch (err) {
      setStatusMessage(
        err instanceof Error
          ? err.message
          : 'Could not auto-detect zones from this snapshot.',
      );
    } finally {
      setDetecting(false);
    }
  };

  const handleSaveZones = async () => {
    setSaving(true);
    setStatusMessage(null);
    try {
      const cloudHome = firebaseConfigured && homeId !== 'demo-local-home';
      const savedHome = camera && cloudHome
        ? await firestoreRepos.homes.get(homeId).catch(() => null)
        : null;
      const savedZones = camera
        ? replaceCameraZones(
          savedHome?.zones ?? locState?.allZones ?? readLocalZones(homeId) ?? [],
          camera.id,
          camera.primaryCameraId,
          zones,
        )
        : zones;
      writeLocalZones(homeId, savedZones);
      if (onSave) {
        await onSave(savedZones);
      } else {
        if (cloudHome) {
          try {
            await firestoreRepos.homes.updateZones(homeId, savedZones);
          } catch {
            // Keep local copy even if offline or demo permissions restrict writes
          }
        }
        navigate('/hub');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    if (onCancel) {
      onCancel();
    } else {
      navigate('/hub');
    }
  };

  const currentTypeHint =
    ZONE_TYPES.find((t) => t.value === zoneType)?.hint ?? '';

  return (
    <div className={embedded ? 'space-y-5' : 'min-h-screen bg-[#F8F7F4] text-[#171C26]'}>
      <div className={embedded ? '' : 'mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8'}>
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight text-[#171C26] sm:text-2xl">
              {!embedded && <LookoutMark size={26} />}
              {camera ? `Room zones · ${camera.name}` : 'Room zone editor'}
            </h1>
            <p className="mt-1 text-sm text-[#525D70]">
              Click corners on the camera snapshot to outline a zone, then double-click or press{' '}
              <strong className="font-semibold text-[#171C26]">Close polygon</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={detecting || saving || !resolvedSnapshotUrl.startsWith('data:image/')}
              title={
                resolvedSnapshotUrl.startsWith('data:image/')
                  ? 'Scan this single room snapshot with AI to suggest Bed, Sofa, TV, and Exit zones'
                  : 'Open Zones while monitoring your camera to capture a live room snapshot first'
              }
              onClick={() => void handleAutoDetectZones()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[#0F766E] bg-[#E6F4F1] px-4 text-sm font-semibold text-[#0D5F59] transition-colors hover:bg-[#0F766E] hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {detecting ? (
                <Loader2 className="h-4 w-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{detecting ? 'Detecting zones…' : 'Auto-detect with AI'}</span>
            </button>
            <button
              type="button"
              onClick={handleCancel}
              disabled={saving}
              className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F1EFE9]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveZones()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0F766E] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:opacity-60"
            >
              <Save className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{saving ? 'Saving…' : 'Save zones'}</span>
            </button>
          </div>
        </div>

        {statusMessage && (
          <div className="mt-4">
            <Toast
              open
              variant="info"
              message={statusMessage}
              onDismiss={() => setStatusMessage(null)}
              durationMs={4500}
            />
          </div>
        )}

        <div className="mt-5 grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          {/* Left: Interactive Canvas */}
          <div className="space-y-4">
            {/* Drawing Controls */}
            <div className="rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="zone-name-input"
                    className="block text-xs font-semibold text-[#171C26]"
                  >
                    New zone name
                  </label>
                  <input
                    id="zone-name-input"
                    type="text"
                    value={zoneName}
                    onChange={(e) => setZoneName(e.target.value)}
                    placeholder="e.g. kitchen, sofa, doorway"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                  />
                </div>

                <div>
                  <label
                    htmlFor="zone-type-select"
                    className="block text-xs font-semibold text-[#171C26]"
                  >
                    Zone type
                  </label>
                  <select
                    id="zone-type-select"
                    value={zoneType}
                    onChange={(e) => setZoneType(e.target.value as ZoneType)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                  >
                    {ZONE_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <p className="mt-2 text-xs text-[#525D70]">{currentTypeHint}</p>

              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#E5E1D8]/80 pt-3">
                <button
                  type="button"
                  disabled={draftPoints.length < 3}
                  onClick={closeDraftPolygon}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
                >
                  <Pentagon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Close polygon ({draftPoints.length} pts)</span>
                </button>

                <button
                  type="button"
                  disabled={draftPoints.length === 0}
                  onClick={() => setDraftPoints((prev) => prev.slice(0, -1))}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] hover:bg-[#F8F7F4] disabled:opacity-50 sm:text-sm"
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Undo point</span>
                </button>

                <button
                  type="button"
                  disabled={draftPoints.length === 0}
                  onClick={() => setDraftPoints([])}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#525D70] hover:bg-[#F8F7F4] disabled:opacity-50 sm:text-sm"
                >
                  <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Clear draft</span>
                </button>
              </div>
            </div>

            {/* Interactive Polygon Drawing Surface */}
            <div className="overflow-hidden rounded-3xl border border-slate-800 bg-[#0B111B] shadow-md">
              <div
                ref={stageRef}
                role="application"
                aria-label="Room snapshot polygon drawing canvas. Click to place vertices and double-click to close polygon."
                onClick={handleStageClick}
                onDoubleClick={handleStageDoubleClick}
                className="relative aspect-video w-full cursor-crosshair select-none overflow-hidden bg-[#0B111B]"
              >
                {!imgFailed ? (
                  <img
                    src={resolvedSnapshotUrl}
                    alt="Room snapshot for zone drawing"
                    draggable={false}
                    onError={() => setImgFailed(true)}
                    className="h-full w-full object-fill opacity-90"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-[#0F1726] text-xs text-slate-400">
                    Click anywhere on this room grid to draw zone corners
                  </div>
                )}

                <ZoneOverlay
                  zones={zones}
                  draftPoints={draftPoints}
                  activeZoneId={activeZoneId}
                  showLabels
                />

                <div className="pointer-events-none absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-[#0B111B]/90 px-3 py-1 text-xs font-medium text-slate-200">
                  <Plus className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
                  <span>
                    {draftPoints.length === 0
                      ? 'Click corners to start drawing a zone'
                      : `${draftPoints.length} vertex${draftPoints.length === 1 ? '' : 'es'} placed · double-click to close`}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Existing Zones List */}
          <aside className="rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-base font-semibold text-[#171C26]">
                <MapPin className="h-4 w-4 text-[#0F766E]" aria-hidden="true" />
                <span>Configured zones ({zones.length})</span>
              </h2>
              {zones.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setZones([]);
                    setActiveZoneId(null);
                    setEditingZoneId(null);
                  }}
                  className="text-xs font-semibold text-rose-700 hover:underline"
                >
                  Clear all
                </button>
              )}
            </div>

            {zones.length === 0 ? (
              <p className="mt-4 rounded-xl border border-dashed border-[#E5E1D8] bg-[#F8F7F4] p-4 text-center text-sm text-[#525D70]">
                No zones drawn yet. Click on the snapshot to add your first zone.
              </p>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {zones.map((zone) => {
                  const isEditing = editingZoneId === zone.id;
                  const isActive = activeZoneId === zone.id;
                  return (
                    <li
                      key={zone.id}
                      onClick={() => setActiveZoneId(zone.id)}
                      className={`rounded-xl border p-3 transition-colors ${
                        isActive
                          ? 'border-[#0F766E] bg-[#E6F4F1]/40'
                          : 'border-[#E5E1D8] bg-[#F8F7F4]/50 hover:bg-[#F8F7F4]'
                      }`}
                    >
                      {isEditing ? (
                        <div className="space-y-2.5" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            aria-label="Rename zone"
                            className="min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-white px-3 text-sm text-[#171C26]"
                          />
                          <select
                            value={editType}
                            onChange={(e) => setEditType(e.target.value as ZoneType)}
                            aria-label="Change zone type"
                            className="min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-white px-3 text-sm text-[#171C26]"
                          >
                            {ZONE_TYPES.map((t) => (
                              <option key={t.value} value={t.value}>
                                {t.label}
                              </option>
                            ))}
                          </select>
                          {camera && (
                            <label className="block space-y-1 text-xs font-semibold">
                              <span>Shared alert area (optional)</span>
                              <input
                                aria-describedby={`overlap-help-${zone.id}`}
                                className="min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-white px-3 text-sm"
                                value={editOverlap}
                                onChange={(event) => setEditOverlap(event.target.value)}
                                maxLength={64}
                                placeholder="hallway-door"
                              />
                              <span id={`overlap-help-${zone.id}`} className="block font-normal text-[#525D70]">
                                Use the same label on cameras that see this exact area.
                              </span>
                            </label>
                          )}
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingZoneId(null)}
                              className="inline-flex min-h-[44px] items-center rounded-xl border border-[#E5E1D8] bg-white px-3 text-xs font-semibold text-[#525D70]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => saveRename(zone.id)}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl bg-[#0F766E] px-3.5 text-xs font-semibold text-white"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Apply</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold capitalize text-[#171C26]">
                                {zone.name}
                              </span>
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${TYPE_PILL_STYLES[zone.type]}`}
                              >
                                {zone.type}
                              </span>
                            </div>
                            <p className="mt-0.5 font-mono text-[11px] text-[#525D70]">
                              {zone.points.length} vertices
                            </p>
                          </div>

                          <div
                            className="flex items-center gap-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => startRename(zone)}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-[#E5E1D8] bg-white px-3 text-xs font-semibold text-[#171C26] hover:bg-[#F1EFE9]"
                            >
                              <Edit3 className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                              <span>Rename</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteZone(zone.id)}
                              aria-label={`Delete ${zone.name} zone`}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}

export default ZoneEditor;
