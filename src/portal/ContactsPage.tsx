import { useEffect, useId, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  ExternalLink,
  Loader2,
  Mail,
  MessageSquare,
  Plus,
  QrCode,
  Send,
  Smartphone,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type { ContactDoc } from '@contract/types';
import { DEMO_PREVIEW_BANNER } from '@/alerts/copy';
import type { WithId } from '@/data/repos';
import { ConfirmDialog, EmptyState, Toast, type ToastVariant } from '@/ui';
import { usePortalSession } from './usePortalSession';

interface ContactFormState {
  id: string | null;
  name: string;
  role: 'main' | 'backup';
  email: string;
  pushUid: string;
  telegramChatId: string;
  verifiedEmail: boolean;
  verifiedTelegram: boolean;
}

const EMPTY_FORM: ContactFormState = {
  id: null,
  name: '',
  role: 'main',
  email: '',
  pushUid: '',
  telegramChatId: '',
  verifiedEmail: false,
  verifiedTelegram: false,
};

export function ContactsPage() {
  const { homeId, contacts, members, isOwner, isDemo, repos } = usePortalSession();

  const nameId = useId();
  const roleId = useId();
  const emailId = useId();
  const phoneAppId = useId();

  const [sheetOpen, setSheetOpen] = useState(false);
  const [form, setForm] = useState<ContactFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const [botLink, setBotLink] = useState<{ url: string; expiresAt: number } | null>(null);
  const [botQrUrl, setBotQrUrl] = useState<string | null>(null);
  const [botLoading, setBotLoading] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<WithId<ContactDoc> | null>(null);
  const [removing, setRemoving] = useState(false);

  const [toast, setToast] = useState<{
    open: boolean;
    message: string;
    variant: ToastVariant;
  }>({ open: false, message: '', variant: 'info' });

  const caregiverMembers = useMemo(
    () => members.filter((m) => m.role !== 'hub'),
    [members],
  );

  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members) {
      map.set(m.id, m.displayName || (m.role === 'owner' ? 'Home owner' : 'Caregiver'));
    }
    return map;
  }, [members]);

  // Keep modal's verifiedTelegram state in sync live with Firestore / memory updates
  const liveEditingContact = useMemo(
    () => (form.id ? contacts.find((c) => c.id === form.id) ?? null : null),
    [contacts, form.id],
  );

  useEffect(() => {
    if (liveEditingContact && liveEditingContact.verified.telegram && !form.verifiedTelegram) {
      setForm((prev) => ({
        ...prev,
        telegramChatId: liveEditingContact.channels.telegramChatId ?? prev.telegramChatId,
        verifiedTelegram: true,
      }));
    }
  }, [liveEditingContact, form.verifiedTelegram]);

  // Render QR for messaging bot link without any third-party logo
  useEffect(() => {
    let active = true;
    if (!botLink?.url) {
      setBotQrUrl(null);
      return;
    }
    QRCode.toDataURL(botLink.url, {
      width: 176,
      margin: 1,
      color: { dark: '#171C26', light: '#FFFFFF' },
    })
      .then((dataUrl) => {
        if (active) setBotQrUrl(dataUrl);
      })
      .catch(() => {
        if (active) setBotQrUrl(null);
      });
    return () => {
      active = false;
    };
  }, [botLink?.url]);

  // Close sheet on Escape
  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) setSheetOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen, saving]);

  const hasBackup = contacts.some((c) => c.role === 'backup');
  const hasExternalChannel = contacts.some(
    (c) =>
      Boolean(c.channels.email) ||
      Boolean(c.channels.telegramChatId) ||
      Boolean(c.channels.pushUid),
  );
  const showWarningBanner = !hasBackup || !hasExternalChannel;

  const openAddSheet = () => {
    setForm({
      ...EMPTY_FORM,
      role: contacts.some((c) => c.role === 'main') ? 'backup' : 'main',
    });
    setBotLink(null);
    setBotQrUrl(null);
    setSheetOpen(true);
  };

  const openEditSheet = (contact: WithId<ContactDoc>) => {
    setForm({
      id: contact.id,
      name: contact.name,
      role: contact.role,
      email: contact.channels.email ?? '',
      pushUid: contact.channels.pushUid ?? '',
      telegramChatId: contact.channels.telegramChatId ?? '',
      verifiedEmail: contact.verified.email,
      verifiedTelegram: contact.verified.telegram,
    });
    setBotLink(null);
    setBotQrUrl(null);
    setSheetOpen(true);
  };

  const buildContactPayload = (state: ContactFormState): ContactDoc => {
    const email = state.email.trim();
    const pushUid = state.pushUid.trim();
    const telegramChatId = state.telegramChatId.trim();
    return {
      name: state.name.trim(),
      role: state.role,
      channels: {
        ...(email ? { email } : {}),
        ...(pushUid ? { pushUid } : {}),
        ...(telegramChatId ? { telegramChatId } : {}),
      },
      verified: {
        email: Boolean(email) && (state.verifiedEmail || isDemo),
        telegram: Boolean(telegramChatId) || state.verifiedTelegram,
      },
    };
  };

  const handleConnectMessagingBot = async () => {
    if (botLoading) return;
    const trimmedName = form.name.trim();
    if (!trimmedName) {
      setToast({
        open: true,
        variant: 'warning',
        message: 'Enter a contact name first before connecting the messaging bot.',
      });
      return;
    }

    setBotLoading(true);
    try {
      let targetId = form.id;
      if (!targetId) {
        targetId = await repos.contacts.upsert(homeId, null, buildContactPayload(form));
        setForm((prev) => ({ ...prev, id: targetId }));
      }
      const res = await repos.pairing.createTelegramLink(homeId, targetId);
      setBotLink(res);
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not generate messaging link right now.',
      });
    } finally {
      setBotLoading(false);
    }
  };

  const handleSimulateDemoLinkVerified = async () => {
    if (!isDemo || !form.id) return;
    const updated: ContactFormState = {
      ...form,
      telegramChatId: `demo-chat-${form.id}`,
      verifiedTelegram: true,
    };
    setForm(updated);
    await repos.contacts.upsert(homeId, form.id, buildContactPayload(updated));
    setToast({
      open: true,
      variant: 'success',
      message: 'Messaging bot connected for preview contact.',
    });
  };

  const handleCopyBotLink = async () => {
    if (!botLink?.url) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(botLink.url);
      }
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      setCopiedLink(false);
    }
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !form.name.trim()) return;
    setSaving(true);
    try {
      await repos.contacts.upsert(homeId, form.id, buildContactPayload(form));
      setSheetOpen(false);
      setToast({
        open: true,
        variant: 'success',
        message: form.id ? 'Contact updated.' : 'Contact added.',
      });
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: 'Could not save contact. Please try again.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSendTestAlert = async (contact: WithId<ContactDoc>) => {
    if (testingId) return;
    setTestingId(contact.id);
    try {
      const res = await repos.pairing.sendTestAlert(homeId, contact.id);
      setToast({
        open: true,
        variant: res.ok ? 'success' : 'warning',
        message: isDemo
          ? `Test alert previewed for ${contact.name}. ${DEMO_PREVIEW_BANNER}`
          : res.ok
            ? `Test alert sent to ${contact.name}.`
            : `Could not reach ${contact.name}. Check their verified channels.`,
      });
    } catch {
      setToast({
        open: true,
        variant: 'error',
        message: `Could not send test alert to ${contact.name}.`,
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleConfirmRemove = async () => {
    if (!removeTarget) return;
    setRemoving(true);
    try {
      await repos.contacts.remove(homeId, removeTarget.id);
      setRemoveTarget(null);
      setToast({ open: true, variant: 'info', message: 'Contact removed.' });
    } catch {
      setToast({ open: true, variant: 'error', message: 'Could not remove contact.' });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#171C26]">
            Alert contacts
          </h1>
          <p className="mt-0.5 text-sm text-[#525D70]">
            Main contacts hear immediately; backup contacts are reached if nobody acknowledges within 5 minutes.
          </p>
        </div>

        {isOwner && (
          <button
            type="button"
            onClick={openAddSheet}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59]"
          >
            <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Add contact</span>
          </button>
        )}
      </div>

      <Toast
        open={toast.open}
        message={toast.message}
        variant={toast.variant}
        durationMs={5000}
        onDismiss={() => setToast((t) => ({ ...t, open: false }))}
      />

      {/* Warning banner when no backup contact OR only browser notifications exist */}
      {showWarningBanner && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <AlertTriangle
            className="mt-0.5 h-5 w-5 shrink-0 text-amber-700"
            aria-hidden="true"
          />
          <div className="space-y-1">
            {!hasExternalChannel && (
              <p className="font-semibold">
                Push alerts are available. Add a paired
                phone app so alerts reach you reliably even when this tab is closed.
              </p>
            )}
            {!hasBackup && (
              <p className={!hasExternalChannel ? 'text-xs' : 'font-semibold'}>
                No backup contact is set. Add at least one Backup contact so urgent alerts can
                escalate if the Main caregiver cannot answer.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Contacts List */}
      {contacts.length === 0 ? (
        <EmptyState
          title="No contacts added yet"
          description="Add a primary caregiver and a backup family member to receive safety alerts."
          icon={<UserPlus className="h-6 w-6" aria-hidden="true" />}
          actionLabel={isOwner ? 'Add contact' : undefined}
          onAction={isOwner ? openAddSheet : undefined}
        />
      ) : (
        <div className="grid gap-3">
          {contacts.map((contact) => {
            const isMain = contact.role === 'main';
            const pushLabel = contact.channels.pushUid
              ? memberNameById.get(contact.channels.pushUid) ?? 'Paired phone app'
              : null;

            return (
              <article
                key={contact.id}
                className="rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs sm:p-5"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold text-[#171C26]">
                        {contact.name}
                      </h2>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                          isMain
                            ? 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]'
                            : 'border-[#D6D1C4] bg-[#F1EFE9] text-[#334155]'
                        }`}
                      >
                        <Bell className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>{isMain ? 'Main' : 'Backup'}</span>
                      </span>
                    </div>

                    {/* Channel chips with verified ticks */}
                    <div className="flex flex-wrap items-center gap-2">
                      {contact.channels.email && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-[#F8F7F4] px-3 py-1 text-xs font-medium text-[#171C26]">
                          <Mail className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                          <span>{contact.channels.email}</span>
                          {contact.verified.email && (
                            <CheckCircle2
                              aria-label="Email verified"
                              className="h-3.5 w-3.5 shrink-0 text-emerald-700"
                            />
                          )}
                        </span>
                      )}

                      {(contact.channels.telegramChatId || contact.verified.telegram) && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-[#F8F7F4] px-3 py-1 text-xs font-medium text-[#171C26]">
                          <MessageSquare
                            className="h-3.5 w-3.5 shrink-0 text-[#0F766E]"
                            aria-hidden="true"
                          />
                          <span>Messaging chat</span>
                          {contact.verified.telegram && (
                            <CheckCircle2
                              aria-label="Messaging chat verified"
                              className="h-3.5 w-3.5 shrink-0 text-emerald-700"
                            />
                          )}
                        </span>
                      )}

                      {pushLabel && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-[#F8F7F4] px-3 py-1 text-xs font-medium text-[#171C26]">
                          <Smartphone
                            className="h-3.5 w-3.5 shrink-0 text-[#0F766E]"
                            aria-hidden="true"
                          />
                          <span>Phone app ({pushLabel})</span>
                          <CheckCircle2
                            aria-label="Phone app paired"
                            className="h-3.5 w-3.5 shrink-0 text-emerald-700"
                          />
                        </span>
                      )}

                      {!contact.channels.email &&
                        !contact.channels.telegramChatId &&
                        !contact.channels.pushUid && (
                          <span className="text-xs text-[#525D70]">
                            No alert channels configured yet
                          </span>
                        )}
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={testingId === contact.id}
                      onClick={() => void handleSendTestAlert(contact)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 text-xs font-semibold text-[#171C26] transition-colors hover:bg-[#E6F4F1]/50 disabled:opacity-50"
                    >
                      {testingId === contact.id ? (
                        <Loader2
                          className="h-3.5 w-3.5 motion-safe:animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Send className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                      )}
                      <span>Send test alert</span>
                    </button>

                    {isOwner && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditSheet(contact)}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3 text-xs font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4]"
                        >
                          <Edit3 className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" aria-hidden="true" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setRemoveTarget(contact)}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/50 px-3 text-xs font-semibold text-rose-800 transition-colors hover:bg-rose-100"
                        >
                          <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>Remove</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Add / Edit Contact Modal Sheet */}
      {sheetOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#171C26]/50 p-3 backdrop-blur-[2px] sm:items-center sm:p-4"
          onClick={() => {
            if (!saving) setSheetOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={form.id ? 'Edit contact' : 'Add contact'}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#E5E1D8] bg-white p-5 text-[#171C26] shadow-xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-[#171C26]">
                  {form.id ? 'Edit contact' : 'Add contact'}
                </h2>
                <p className="mt-0.5 text-xs text-[#525D70]">
                  Choose how this family member receives urgent and check-in alerts.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close dialog"
                disabled={saving}
                onClick={() => setSheetOpen(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#525D70] hover:bg-[#F1EFE9]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveContact(e)} className="mt-4 space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor={nameId} className="block text-sm font-semibold text-[#171C26]">
                    Name
                  </label>
                  <input
                    id={nameId}
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="e.g. Priya"
                    maxLength={100}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                  />
                </div>

                <div>
                  <label htmlFor={roleId} className="block text-sm font-semibold text-[#171C26]">
                    Role
                  </label>
                  <select
                    id={roleId}
                    value={form.role}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        role: e.target.value === 'backup' ? 'backup' : 'main',
                      }))
                    }
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                  >
                    <option value="main">Main (immediate)</option>
                    <option value="backup">Backup (after 5 min)</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor={emailId} className="block text-sm font-semibold text-[#171C26]">
                  Email address (not configured yet)
                </label>
                <input
                  id={emailId}
                  disabled={!isDemo}
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  placeholder="name@example.com"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3.5 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                />
              </div>

              <div>
                <label htmlFor={phoneAppId} className="block text-sm font-semibold text-[#171C26]">
                  Push recipient (paired member)
                </label>
                <select
                  id={phoneAppId}
                  value={form.pushUid}
                  onChange={(e) => setForm((f) => ({ ...f, pushUid: e.target.value }))}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3 text-sm text-[#171C26] focus:border-[#0F766E] focus:bg-white"
                >
                  <option value="">None selected</option>
                  {caregiverMembers.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.displayName || member.id} ({member.role})
                    </option>
                  ))}
                </select>
              </div>

              {/* Connect Messaging Bot section (zero third-party logos) */}
              <div className="rounded-2xl border border-[#E5E1D8] bg-[#F8F7F4]/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <MessageSquare
                      className="h-4 w-4 shrink-0 text-[#0F766E]"
                      aria-hidden="true"
                    />
                    <span className="text-sm font-semibold text-[#171C26]">
                      Messaging chat alerts
                    </span>
                  </div>
                  {form.verifiedTelegram && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Connected</span>
                    </span>
                  )}
                </div>

                {!form.verifiedTelegram && (
                  <button
                    type="button"
                    disabled={botLoading || !isDemo}
                    onClick={() => void handleConnectMessagingBot()}
                    className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#E6F4F1]/60 disabled:opacity-50"
                  >
                    {botLoading ? (
                      <Loader2
                        className="h-4 w-4 motion-safe:animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <QrCode className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                    )}
                    <span>{isDemo ? 'Connect messaging bot' : 'Telegram is not configured yet'}</span>
                  </button>
                )}

                {botLink && !form.verifiedTelegram && (
                  <div className="rounded-xl border border-[#E5E1D8] bg-white p-3.5 space-y-3">
                    <p className="text-xs leading-relaxed text-[#525D70]">
                      Scan this QR code or open the link below and press Start. Verification
                      updates automatically.
                    </p>
                    <div className="flex flex-col items-center gap-3 sm:flex-row">
                      {botQrUrl ? (
                        <img
                          src={botQrUrl}
                          alt="QR code to connect messaging bot"
                          className="h-36 w-36 rounded-xl border border-[#E5E1D8] bg-white p-1.5"
                        />
                      ) : (
                        <div className="flex h-36 w-36 items-center justify-center rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] text-xs text-[#525D70]">
                          Generating QR…
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-2">
                        <a
                          href={botLink.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 break-all font-mono text-xs font-semibold text-[#0F766E] hover:underline"
                        >
                          <span>{botLink.url}</span>
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        </a>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void handleCopyBotLink()}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3 text-xs font-semibold text-[#171C26] hover:bg-[#F8F7F4]"
                          >
                            {copiedLink ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5 text-[#0F766E]" aria-hidden="true" />
                                <span>Copy link</span>
                              </>
                            )}
                          </button>

                          {isDemo && (
                            <button
                              type="button"
                              onClick={() => void handleSimulateDemoLinkVerified()}
                              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-[#E6F4F1] px-3 text-xs font-semibold text-[#0D5F59] hover:bg-[#99D5C9]/40"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Confirm in preview</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[#E5E1D8] pt-4">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setSheetOpen(false)}
                  className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] hover:bg-[#F8F7F4]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || !form.name.trim()}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{saving ? 'Saving…' : 'Save contact'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Remove confirmation dialog */}
      <ConfirmDialog
        open={Boolean(removeTarget)}
        title="Remove contact?"
        description={`${removeTarget?.name ?? 'This contact'} will stop receiving safety alerts for this home.`}
        confirmLabel="Remove"
        destructive
        busy={removing}
        onConfirm={handleConfirmRemove}
        onCancel={() => {
          if (!removing) setRemoveTarget(null);
        }}
      />
    </div>
  );
}

export default ContactsPage;
