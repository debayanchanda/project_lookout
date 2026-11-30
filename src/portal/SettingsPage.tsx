import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Home,
  Lock,
  Monitor,
  Plus,
  Smartphone,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { MemberDoc } from '@contract/types';
import { timestampToMs, type WithId } from '@/data/repos';
import { registerWebPushToken } from '@/data/auth';
import {
  ConfirmDialog,
  PairingCodeDisplay,
  Toast,
  type ToastVariant,
} from '@/ui';
import { formatRelativeAge, usePortalSession } from './usePortalSession';

const COMMON_TIMEZONES: readonly string[] = [
  'Asia/Kolkata',
  'Europe/London',
  'Europe/Dublin',
  'Europe/Paris',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Asia/Dubai',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Auckland',
  'UTC',
];

interface PairingModalState {
  open: boolean;
  role: 'caregiver' | 'hub';
  loading: boolean;
  data: { code: string; qr: string; expiresAt: number } | null;
}

function makeFallbackCode(): { code: string; qr: string; expiresAt: number } {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  return {
    code,
    qr: `fsm://pair?code=${code}`,
    expiresAt: Date.now() + 15 * 60_000,
  };
}

export function SettingsPage() {
  const navigate = useNavigate();
  const {
    homeId,
    routeHomeId,
    home,
    members,
    hubStatus,
    isOwner,
    isDemo,
    currentUid,
    repos,
    nowEpochMs,
  } = usePortalSession();

  const homeNameId = useId();
  const tzId = useId();

  const [nameInput, setNameInput] = useState(home?.name ?? '');
  const [tzInput, setTzInput] = useState(home?.timezone ?? 'UTC');
  const [savingHome, setSavingHome] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [remoteCameraEnabled, setRemoteCameraEnabled] = useState(false);
  const [remoteCameraBusy, setRemoteCameraBusy] = useState(false);
  useEffect(() => {
    setRemoteCameraEnabled(false);
    if (!homeId || isDemo) return;
    return repos.cameras.watchRemoteAccess(homeId, setRemoteCameraEnabled);
  }, [homeId, isDemo, repos]);

  async function toggleRemoteCameras() {
    setRemoteCameraBusy(true);
    try {
      await repos.cameras.setRemoteAccess(homeId, !remoteCameraEnabled);
    } catch {
      setToast({ open: true, variant: 'error', message: 'Could not update remote camera access.' });
    } finally {
      setRemoteCameraBusy(false);
    }
  }

  const enablePush = async () => {
    setPushBusy(true);
    try {
      if (typeof Notification === 'undefined') throw new Error('This browser does not support push notifications.');
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Allow notifications in your browser settings to receive alerts.');
      const token = await registerWebPushToken(homeId, currentUid);
      if (!token) throw new Error('Push registration failed. Check your connection and the web push configuration.');
      setToast({ open: true, variant: 'success', message: 'Push alerts are enabled on this browser.' });
    } catch (error) {
      setToast({ open: true, variant: 'error', message: error instanceof Error ? error.message : 'Unable to enable push.' });
    } finally { setPushBusy(false); }
  };

  const [removeMemberTarget, setRemoveMemberTarget] =
    useState<WithId<MemberDoc> | null>(null);
  const [removingMember, setRemovingMember] = useState(false);

  const [deleteHomeOpen, setDeleteHomeOpen] = useState(false);
  const [deletingHome, setDeletingHome] = useState(false);

  const [pairingModal, setPairingModal] = useState<PairingModalState>({
    open: false,
    role: 'caregiver',
    loading: false,
    data: null,
  });

  const [toast, setToast] = useState<{
    open: boolean;
    message: string;
    variant: ToastVariant;
  }>({ open: false, message: '', variant: 'info' });

  useEffect(() => {
    if (home) {
      setNameInput(home.name);
      setTzInput(home.timezone);
    }
  }, [home?.name, home?.timezone]);

  useEffect(() => {
    if (!pairingModal.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPairingModal((p) => ({ ...p, open: false }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pairingModal.open]);

  const timezoneOptions = useMemo(() => {
    const set = new Set<string>([
      ...(home?.timezone ? [home.timezone] : []),
      ...COMMON_TIMEZONES,
    ]);
    return Array.from(set);
  }, [home?.timezone]);

  const { hubMembers, peopleMembers, ownerCount } = useMemo(() => {
    const hubs = members.filter((m) => m.role === 'hub');
    const people = members.filter((m) => m.role !== 'hub');
    const owners = people.filter((m) => m.role === 'owner').length;
    return { hubMembers: hubs, peopleMembers: people, ownerCount: owners };
  }, [members]);

  const lastBeatLabel = formatRelativeAge(timestampToMs(hubStatus?.lastBeatAt), nowEpochMs);

  const handleSaveHomeMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner || savingHome || !nameInput.trim()) return;
    setSavingHome(true);
    try {
      await repos.homes.updateMeta(homeId, {
        name: nameInput.trim(),
        timezone: tzInput,
      });
      setToast({
        open: true,
        variant: 'success',
        message: 'Home details saved.',
      });
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not save home details.',
      });
    } finally {
      setSavingHome(false);
    }
  };

  const handlePrivacyToggle = async (
    key: 'cloudFramesAllowed' | 'alertImagesEnabled' | 'strictLocal',
    nextVal: boolean,
  ) => {
    if (!isOwner || !home) return;
    try {
      if (key === 'strictLocal' && nextVal) {
        await repos.homes.updateSettings(homeId, {
          strictLocal: true,
          cloudFramesAllowed: false,
          alertImagesEnabled: false,
        });
      } else {
        await repos.homes.updateSettings(homeId, {
          [key]: nextVal,
          ...(key !== 'strictLocal' && nextVal ? { strictLocal: false } : {}),
        });
      }
      setToast({
        open: true,
        variant: 'success',
        message: 'Privacy setting updated.',
      });
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not update privacy setting.',
      });
    }
  };

  const requestPairingCode = async (role: 'caregiver' | 'hub') => {
    setPairingModal({ open: true, role, loading: true, data: null });
    try {
      const res = await repos.pairing.createCode(homeId, role);
      setPairingModal({ open: true, role, loading: false, data: res });
    } catch {
      if (isDemo) {
        setPairingModal({
          open: true,
          role,
          loading: false,
          data: makeFallbackCode(),
        });
      } else {
        setPairingModal({ open: true, role, loading: false, data: null });
        setToast({
          open: true,
          variant: 'error',
          message: 'Could not generate a pairing code right now.',
        });
      }
    }
  };

  const handleConfirmRemoveMember = async () => {
    if (!removeMemberTarget) return;
    setRemovingMember(true);
    try {
      await repos.members.removeMember(homeId, removeMemberTarget.id);
      setRemoveMemberTarget(null);
      setToast({ open: true, variant: 'info', message: 'Device or member removed.' });
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not remove member. Please try again.',
      });
    } finally {
      setRemovingMember(false);
    }
  };

  const handleConfirmDeleteHome = async () => {
    setDeletingHome(true);
    try {
      await repos.homes.deleteHome(homeId);
      setDeleteHomeOpen(false);
      navigate('/signin');
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not delete home right now.',
      });
    } finally {
      setDeletingHome(false);
    }
  };

  const settings = home?.settings ?? {
    cloudFramesAllowed: true,
    alertImagesEnabled: false,
    strictLocal: false,
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#171C26]">Settings</h1>
        <p className="mt-0.5 text-sm text-[#525D70]">
          Manage home details, honest privacy choices, paired devices, and family access.
        </p>
      </div>

      <Toast
        open={toast.open}
        message={toast.message}
        variant={toast.variant}
        durationMs={4500}
        onDismiss={() => setToast((t) => ({ ...t, open: false }))}
      />

      {/* Quick link to Contacts on mobile (<lg) */}
      <Link
        to={`/home/${routeHomeId}/contacts`}
        className="flex min-h-[52px] items-center justify-between rounded-2xl border border-[#E5E1D8] bg-white px-4 py-3 text-sm font-semibold text-[#171C26] shadow-xs transition-colors hover:bg-[#E6F4F1]/40 lg:hidden"
      >
        <span className="flex items-center gap-2.5">
          <Users className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
          <span>Manage alert contacts</span>
        </span>
        <ArrowRight className="h-4 w-4 shrink-0 text-[#525D70]" aria-hidden="true" />
      </Link>

      {/* Section 1: Home */}
      <section
        aria-label="Home details"
        className="rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs space-y-4"
      >
        <div className="flex items-center gap-2">
          <Home className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
          <h2 className="text-base font-semibold tracking-tight text-[#171C26]">Home</h2>
        </div>

        <form onSubmit={(e) => void handleSaveHomeMeta(e)} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor={homeNameId}
                className="block text-sm font-semibold text-[#171C26]"
              >
                Home name
              </label>
              <input
                id={homeNameId}
                type="text"
                disabled={!isOwner}
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                maxLength={80}
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor={tzId}
                className="block text-sm font-semibold text-[#171C26]"
              >
                Time zone
              </label>
              <select
                id={tzId}
                disabled={!isOwner}
                value={tzInput}
                onChange={(e) => setTzInput(e.target.value)}
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white disabled:opacity-60"
              >
                {timezoneOptions.map((tzOpt) => (
                  <option key={tzOpt} value={tzOpt}>
                    {tzOpt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {isOwner && (
            <button
              type="submit"
              disabled={savingHome || !nameInput.trim()}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{savingHome ? 'Saving…' : 'Save'}</span>
            </button>
          )}
        </form>
      </section>

      {/* Section 2: Privacy (honest copy per §29.3) */}
      <section
        aria-label="Privacy settings"
        className="rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Lock className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
            <h2 className="text-base font-semibold tracking-tight text-[#171C26]">
              Privacy
            </h2>
          </div>
          {!isOwner && (
            <span className="text-xs text-[#525D70]">Owner-managed</span>
          )}
        </div>

        <div className="divide-y divide-[#E5E1D8]">
          {!isDemo && (
            <div className="flex items-start justify-between gap-4 py-3.5">
              <div>
                <h3 className="text-sm font-semibold text-[#171C26]">Remote live camera access</h3>
                <p className="mt-1 text-xs text-[#525D70]">
                  Let paired caregivers view live video off home Wi-Fi. Video can travel through an
                  encrypted relay. Privacy mode and Strict local pause remote viewing.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-label="Remote live camera access"
                aria-checked={remoteCameraEnabled}
                disabled={!isOwner || remoteCameraBusy || (settings.strictLocal && !remoteCameraEnabled)}
                onClick={() => void toggleRemoteCameras()}
                className="min-h-[44px] shrink-0 rounded-lg border border-[#E5E1D8] px-3 text-sm font-semibold disabled:opacity-50"
              >
                {remoteCameraEnabled ? 'On' : 'Off'}
              </button>
            </div>
          )}
          {/* cloudFramesAllowed */}
          <div className="flex items-start justify-between gap-4 py-3.5 first:pt-0">
            <div>
              <p className="text-sm font-semibold text-[#171C26]">
                Allow one photo to the cloud when on-device AI is unsure
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-[#525D70]">
                Sends up to six sampled images from the available recent two-minute window for a cloud second opinion on uncertain falls or
                visual rules. Routine activity notes never send photos to the cloud.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              disabled={!isOwner}
              aria-checked={settings.cloudFramesAllowed}
              aria-label="Allow one photo to the cloud when on-device AI is unsure"
              onClick={() =>
                void handlePrivacyToggle('cloudFramesAllowed', !settings.cloudFramesAllowed)
              }
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                settings.cloudFramesAllowed ? 'bg-[#0F766E]' : 'bg-[#D6D1C4]'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                  settings.cloudFramesAllowed ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* alertImagesEnabled */}
          <div className="flex items-start justify-between gap-4 py-3.5">
            <div>
              <p className="text-sm font-semibold text-[#171C26]">
                Send alert photos to family phones — 24h expiry
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-[#525D70]">
                Attaches a private still snapshot to urgent alerts so paired family members can
                check what happened. Photos are readable only by members and expire after 24 hours.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              disabled={!isOwner}
              aria-checked={settings.alertImagesEnabled}
              aria-label="Send alert photos to family phones — 24h expiry"
              onClick={() =>
                void handlePrivacyToggle('alertImagesEnabled', !settings.alertImagesEnabled)
              }
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                settings.alertImagesEnabled ? 'bg-[#0F766E]' : 'bg-[#D6D1C4]'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                  settings.alertImagesEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* strictLocal */}
          <div className="flex items-start justify-between gap-4 py-3.5">
            <div>
              <p className="text-sm font-semibold text-[#171C26]">
                Strict local AI — never send frames to cloud AI or Storage; text alerts still sync
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-[#525D70]">
                Turns off all cloud photos and alert snapshots so zero images ever leave the home
                computer. Text-only alerts, notes, and hub heartbeats continue syncing so family
                phones stay notified.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              disabled={!isOwner}
              aria-checked={settings.strictLocal}
              aria-label="Strict local AI — never send frames to cloud AI or Storage; text alerts still sync"
              onClick={() => void handlePrivacyToggle('strictLocal', !settings.strictLocal)}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                settings.strictLocal ? 'bg-[#0F766E]' : 'bg-[#D6D1C4]'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                  settings.strictLocal ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-start justify-between gap-4 py-3.5">
            <div>
              <p className="text-sm font-semibold text-[#171C26]">Push alerts on this browser</p>
              <p className="mt-0.5 text-xs text-[#525D70]">Receive caregiver alerts while Lookout is in the background.</p>
            </div>
            <button type="button" disabled={isDemo || pushBusy} onClick={() => void enablePush()}
              className="rounded-xl bg-[#0F766E] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {pushBusy ? 'Enabling…' : 'Enable push'}
            </button>
          </div>
        </div>
      </section>

      {/* Section 3: Devices & Members */}
      <section
        aria-label="Devices and members"
        className="rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Monitor className="h-5 w-5 text-[#0F766E]" aria-hidden="true" />
            <h2 className="text-base font-semibold tracking-tight text-[#171C26]">
              Devices &amp; family members
            </h2>
          </div>

          {isOwner && (
            <button
              type="button"
              onClick={() => void requestPairingCode('caregiver')}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59]"
            >
              <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Add device</span>
            </button>
          )}
        </div>

        {/* Paired Hubs */}
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#525D70]">
            Paired Home Hubs
          </h3>
          {hubMembers.length === 0 ? (
            <p className="rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-4 py-3 text-xs text-[#525D70]">
              No home computer paired yet. Click &ldquo;Add device&rdquo; and choose Home Hub to
              generate a pairing code.
            </p>
          ) : (
            <ul className="space-y-2">
              {hubMembers.map((hub) => (
                <li
                  key={hub.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-4 py-3"
                >
                  <div className="flex items-center gap-3">
                    <Monitor className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                    <div>
                      <p className="text-sm font-semibold text-[#171C26]">
                        {hub.displayName || 'Home Hub'}
                      </p>
                      <p className="text-xs text-[#525D70]">Last seen: {lastBeatLabel}</p>
                    </div>
                  </div>
                  {isOwner && (
                    <button
                      type="button"
                      onClick={() => setRemoveMemberTarget(hub)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 text-xs font-semibold text-rose-800 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Members */}
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#525D70]">
            Family members
          </h3>
          {peopleMembers.length === 0 ? (
            <p className="rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-4 py-3 text-xs text-[#525D70]">
              No caregiver members listed yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {peopleMembers.map((member) => {
                const isLastOwner = member.role === 'owner' && ownerCount <= 1;
                return (
                  <li
                    key={member.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-4 py-3"
                  >
                    <div className="flex items-center gap-3">
                      <Smartphone
                        className="h-4 w-4 shrink-0 text-[#0F766E]"
                        aria-hidden="true"
                      />
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-semibold text-[#171C26]">
                            {member.displayName || member.id}
                          </p>
                          <span className="rounded-full border border-[#99D5C9] bg-[#E6F4F1] px-2 py-0.5 text-[11px] font-semibold capitalize text-[#0D5F59]">
                            {member.role}
                          </span>
                        </div>
                        <p className="text-xs text-[#525D70]">
                          {member.fcmTokens.length > 0
                            ? `${member.fcmTokens.length} push device connected`
                            : 'Web portal access'}
                        </p>
                      </div>
                    </div>

                    {isOwner && (
                      <button
                        type="button"
                        disabled={isLastOwner}
                        title={
                          isLastOwner
                            ? 'Cannot remove the last owner of this home.'
                            : 'Remove member'
                        }
                        onClick={() => setRemoveMemberTarget(member)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 text-xs font-semibold text-rose-800 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>Remove</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* Section 4: Danger Zone */}
      {isOwner && home && (
        <section
          aria-label="Danger zone"
          className="rounded-2xl border border-rose-300 bg-rose-50/40 p-5 space-y-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-5 w-5 shrink-0 text-rose-700"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-base font-semibold text-rose-950">Danger zone</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-rose-900">
                Deleting this home permanently removes all alerts, activity notes, rules,
                contacts, paired devices, and any stored alert snapshots.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setDeleteHomeOpen(true)}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-rose-700 px-4 text-sm font-semibold text-white transition-colors hover:bg-rose-800"
          >
            <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Delete this home</span>
          </button>
        </section>
      )}

      {/* Add Device Pairing Modal */}
      {pairingModal.open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#171C26]/50 p-3 backdrop-blur-[2px] sm:items-center sm:p-4"
          onClick={() => setPairingModal((p) => ({ ...p, open: false }))}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Add device"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-[#E5E1D8] bg-white p-5 text-[#171C26] shadow-xl sm:p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-[#171C26]">
                  Add a device
                </h2>
                <p className="mt-0.5 text-xs text-[#525D70]">
                  Choose whether you are pairing a family phone or a home computer.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close dialog"
                onClick={() => setPairingModal((p) => ({ ...p, open: false }))}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#525D70] hover:bg-[#F1EFE9]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {/* Role selector */}
            <div
              role="group"
              aria-label="Device type"
              className="grid grid-cols-2 gap-2"
            >
              <button
                type="button"
                onClick={() => void requestPairingCode('caregiver')}
                className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors ${
                  pairingModal.role === 'caregiver'
                    ? 'border-[#0F766E] bg-[#E6F4F1] text-[#0D5F59]'
                    : 'border-[#E5E1D8] bg-white text-[#171C26] hover:bg-[#F8F7F4]'
                }`}
              >
                <Smartphone className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Caregiver phone</span>
              </button>
              <button
                type="button"
                onClick={() => void requestPairingCode('hub')}
                className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors ${
                  pairingModal.role === 'hub'
                    ? 'border-[#0F766E] bg-[#E6F4F1] text-[#0D5F59]'
                    : 'border-[#E5E1D8] bg-white text-[#171C26] hover:bg-[#F8F7F4]'
                }`}
              >
                <Monitor className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Home Hub</span>
              </button>
            </div>

            {pairingModal.data ? (
              <PairingCodeDisplay
                code={pairingModal.data.code}
                qr={pairingModal.data.qr}
                expiresAt={pairingModal.data.expiresAt}
                role={pairingModal.role}
                loading={pairingModal.loading}
                onRegenerate={() => void requestPairingCode(pairingModal.role)}
              />
            ) : (
              <div className="rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4] py-10 text-center text-sm text-[#525D70]">
                {pairingModal.loading
                  ? 'Generating single-use code…'
                  : 'Unable to create a pairing code right now.'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Remove Member ConfirmDialog */}
      <ConfirmDialog
        open={Boolean(removeMemberTarget)}
        title="Remove device or member?"
        description={`Remove "${removeMemberTarget?.displayName || removeMemberTarget?.id || 'this device'}" from this home? They will lose access immediately.`}
        confirmLabel="Remove"
        destructive
        busy={removingMember}
        onConfirm={handleConfirmRemoveMember}
        onCancel={() => {
          if (!removingMember) setRemoveMemberTarget(null);
        }}
      />

      {/* Delete Home ConfirmDialog */}
      <ConfirmDialog
        open={deleteHomeOpen}
        title="Delete this home?"
        description="This permanently deletes all alerts, notes, rules, contacts, and settings for this home. This cannot be undone."
        confirmLabel="Delete this home"
        destructive
        confirmMatchText={home?.name ?? ''}
        confirmMatchLabel={`Type "${home?.name ?? ''}" to confirm deletion`}
        busy={deletingHome}
        onConfirm={handleConfirmDeleteHome}
        onCancel={() => {
          if (!deletingHome) setDeleteHomeOpen(false);
        }}
      />
    </div>
  );
}

export default SettingsPage;
