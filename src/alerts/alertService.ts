/**
 * Alert lifecycle & notification coordinator for Lookout (§10, §29.3 Rule A, CONTRACT §6).
 *
 * Key invariants:
 *  - Rule A (§1.5, §29.3): fall, help, and absence alerts NEVER depend on or
 *    get silently suppressed by AI availability, latency, or disagreement.
 *  - A4: One episode always maps to ONE alert document updated in place.
 *  - Alert images upload ONLY via the trusted `uploadAlertImage` callable and ONLY
 *    when `alertImagesEnabled && !strictLocal && !privacy.active()`.
 *  - Review Focus #5: `isSentLate(detectedAt, serverAtMs)` flags offline-queued
 *    alerts whose server arrival lagged detection by > 120 seconds.
 */
import type {
  AlertDoc,
  Decision,
  HomeDoc,
  RouteStep,
  Severity,
} from '@contract/types';
import {
  systemClock,
  type Clock,
  type DetectorEvent,
  type Episode,
  type FallVerdict,
  type PrivacyController,
  type RuleMatch,
} from '@/types/app';
import { alertCopy } from '@/alerts/copy';
import type { LookoutRepos, WithId } from '@/data/repos';
import { formatHomeTime } from '@/timeline/timeParse';

export const SENT_LATE_THRESHOLD_MS = 120_000;

/**
 * Returns true if the alert reached Firestore more than 2 minutes (120,000 ms)
 * after local detection (e.g. Hub was offline and queued the write).
 */
export function isSentLate(detectedAt: number, serverAtMs: number): boolean {
  if (!Number.isFinite(detectedAt) || !Number.isFinite(serverAtMs)) return false;
  return serverAtMs - detectedAt > SENT_LATE_THRESHOLD_MS;
}

/**
 * Displays a local browser Notification if supported and already granted.
 * Safe no-op in unsupported environments, SSR, or when permission is not granted.
 */
export function sendBrowserNotification(
  title: string,
  body: string,
  tag?: string,
): boolean {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return false;
  }
  if (Notification.permission !== 'granted') {
    return false;
  }
  try {
    new Notification(title, { body, tag });
    return true;
  } catch {
    return false;
  }
}

export interface AlertServiceDeps {
  repos: LookoutRepos;
  homeId: string;
  camera?: { id: string; name: string };
  getSettings: () => HomeDoc['settings'];
  privacy: PrivacyController;
  grabFrame?: () => Promise<string | null> | string | null;
  clock?: Clock;
  onAlertCreated?: (alert: WithId<Omit<AlertDoc, 'serverAt'>>) => void;
  onSyncState?: (alertId: string, state: 'pending' | 'saved' | 'failed') => void;
  claimSharedIncident?: (
    incident: {
      cameraId: string;
      zone: string;
      type: 'fall' | 'help';
      detectedAt: number;
      severity?: Severity;
    },
    create: () => Promise<string>,
  ) => Promise<{ id: string; created: boolean }>;
  notifyBrowser?: boolean;
}

export interface AlertService {
  onFallImmediate(episode: Episode, initialDecision?: Decision): Promise<string>;
  onFallEnriched(
    episode: Episode,
    verdict: FallVerdict,
    frameBase64?: string | null,
  ): Promise<string | null>;
  onFallBackstop(
    episode: Episode,
    decision: 'backstop_2min' | 'no_movement_60s' | 'lost_sight_after_drop',
    steps?: RouteStep[],
  ): Promise<string>;
  onHelp(event: DetectorEvent): Promise<string>;
  onAbsence(event: DetectorEvent, timezone: string): Promise<string>;
  onStill(event: DetectorEvent): Promise<string>;
  onRuleMatch(
    match: RuleMatch,
    aiReason?: string,
    steps?: RouteStep[],
  ): Promise<string>;
  resolveEpisode(episodeId: string, reason: string): Promise<boolean>;
  getAlertIdForEpisode(episodeId: string): string | undefined;
}

async function safeGrabFrame(
  grabFrame?: () => Promise<string | null> | string | null,
): Promise<string | null> {
  if (!grabFrame) return null;
  try {
    return (await grabFrame()) ?? null;
  } catch {
    return null;
  }
}

export function createAlertService(deps: AlertServiceDeps): AlertService {
  const {
    repos,
    homeId,
    camera,
    getSettings,
    privacy,
    grabFrame,
    clock = systemClock,
    onAlertCreated,
    notifyBrowser = true,
  } = deps;

  type EpisodeAlert = { alertId: string; owned: boolean };
  const episodeAlerts = new Map<string, EpisodeAlert>();
  const inflightEpisodeCreate = new Map<string, Promise<EpisodeAlert>>();
  const uploadedAlertImages = new Set<string>();
  const inflightImageUploads = new Map<string, Promise<boolean>>();
  const cameraMetadata = camera ? { cameraId: camera.id, cameraName: camera.name } : undefined;
  const locationForCopy = (zone?: string) => zone?.trim() ? zone : cameraMetadata?.cameraName ?? zone;

  async function createAndNotify(
    alert: Omit<AlertDoc, 'serverAt'>,
  ): Promise<string> {
    const payload = cameraMetadata ? { ...alert, ...cameraMetadata } : alert;
    // Allocate the durable ID before the network write. Local safety signalling
    // must work even while Firestore is waiting to sync its persistent queue.
    const alertId = crypto.randomUUID();
    if (notifyBrowser) {
      sendBrowserNotification(payload.title, payload.contextLine, alertId);
    }
    onAlertCreated?.({ id: alertId, ...payload });
    deps.onSyncState?.(alertId, 'pending');
    try {
      await repos.alerts.create(homeId, payload, alertId);
      deps.onSyncState?.(alertId, 'saved');
      return alertId;
    } catch (error) {
      deps.onSyncState?.(alertId, 'failed');
      throw error;
    }
  }

  async function createCameraIncident(alert: Omit<AlertDoc, 'serverAt'>) {
    const create = () => createAndNotify(alert);
    if (deps.claimSharedIncident && cameraMetadata && alert.zone &&
        (alert.type === 'fall' || alert.type === 'help')) {
      return deps.claimSharedIncident({
        cameraId: cameraMetadata.cameraId,
        zone: alert.zone,
        type: alert.type,
        detectedAt: alert.detectedAt,
        severity: alert.severity,
      }, create);
    }
    return { id: await create(), created: true };
  }

  async function ensureEpisodeAlert(
    episode: Episode,
    builder: () => Omit<AlertDoc, 'serverAt'>,
  ): Promise<EpisodeAlert & { created: boolean }> {
    const existing = episodeAlerts.get(episode.id);
    if (existing) {
      return { ...existing, created: false };
    }

    const inflight = inflightEpisodeCreate.get(episode.id);
    if (inflight) {
      return { ...await inflight, created: false };
    }

    const promise = createCameraIncident(builder()).then(({ id, created }) => {
      const result = { alertId: id, owned: created };
      episodeAlerts.set(episode.id, result);
      episode.alertId = id;
      return result;
    });
    inflightEpisodeCreate.set(episode.id, promise);

    try {
      const result = await promise;
      return { ...result, created: result.owned };
    } finally {
      inflightEpisodeCreate.delete(episode.id);
    }
  }

  async function maybeUploadAlertImage(
    alertId: string,
    frameBase64?: string | null,
  ): Promise<boolean> {
    if (uploadedAlertImages.has(alertId)) return true;
    const inflight = inflightImageUploads.get(alertId);
    if (inflight) return inflight;

    const settings = getSettings();
    if (!settings.alertImagesEnabled || settings.strictLocal || privacy.active()) {
      return false;
    }

    const promise = (async () => {
      const frame = frameBase64 ?? (await safeGrabFrame(grabFrame));
      if (!frame) return false;

      try {
        const ok = await repos.storage.uploadAlertImage(homeId, alertId, frame);
        if (ok) {
          uploadedAlertImages.add(alertId);
          try {
            await repos.alerts.update(homeId, alertId, { hasImage: true });
          } catch {
            // Callable may already update hasImage or offline queue may apply later
          }
        }
        return ok;
      } catch {
        return false;
      }
    })();

    inflightImageUploads.set(alertId, promise);
    try {
      return await promise;
    } finally {
      inflightImageUploads.delete(alertId);
    }
  }

  return {
    getAlertIdForEpisode(episodeId) {
      return episodeAlerts.get(episodeId)?.alertId;
    },

    async onFallImmediate(episode, initialDecision: Decision = 'unconfirmed') {
      const copy = alertCopy('fall', initialDecision, { zone: locationForCopy(episode.zone) });
      const { alertId, created, owned } = await ensureEpisodeAlert(episode, () => ({
        type: 'fall',
        severity: initialDecision === 'check_in' ? 'check_in' : 'urgent',
        status: 'open',
        title: copy.title,
        contextLine: copy.contextLine,
        zone: episode.zone,
        detectedAt: episode.detectedAt,
        decision: initialDecision,
        episodeId: episode.id,
        route: { steps: [] },
        hasImage: false,
        escalationLevel: 0,
      }));
      if (created && owned) {
        void maybeUploadAlertImage(alertId);
      }
      return alertId;
    },

    async onFallEnriched(episode, verdict, frameBase64) {
      const existing = episodeAlerts.get(episode.id);

      // If watching and no alert has been raised yet, stay watching (backstops remain armed).
      // If an immediate alert already exists (Rule A), NEVER suppress/close it — only enrich it.
      if (verdict.action === 'watch' && !existing && !inflightEpisodeCreate.has(episode.id)) {
        return null;
      }

      const decision: Decision =
        verdict.decision ?? (verdict.action === 'watch' ? 'check_in' : 'unconfirmed');
      const severity: Severity = decision === 'check_in' ? 'check_in' : 'urgent';
      const copy = alertCopy('fall', decision, {
        zone: locationForCopy(episode.zone),
        aiReason: verdict.reasonText,
      });

      const { alertId, created, owned } = await ensureEpisodeAlert(episode, () => ({
        type: 'fall',
        severity,
        status: 'open',
        title: copy.title,
        contextLine: copy.contextLine,
        zone: episode.zone,
        detectedAt: episode.detectedAt,
        decision,
        episodeId: episode.id,
        route: { steps: verdict.steps },
        hasImage: false,
        escalationLevel: 0,
      }));

      if (!owned) return alertId;
      if (!created) {
        await repos.alerts.update(homeId, alertId, {
          decision,
          contextLine: copy.contextLine,
          route: { steps: verdict.steps },
        });
      }

      await maybeUploadAlertImage(alertId, frameBase64);
      return alertId;
    },

    async onFallBackstop(episode, decision, steps = []) {
      const copy = alertCopy('fall', decision, { zone: locationForCopy(episode.zone) });
      const { alertId, created, owned } = await ensureEpisodeAlert(episode, () => ({
        type: 'fall',
        severity: 'urgent',
        status: 'open',
        title: copy.title,
        contextLine: copy.contextLine,
        zone: episode.zone,
        detectedAt: episode.detectedAt,
        decision,
        episodeId: episode.id,
        route: { steps },
        hasImage: false,
        escalationLevel: 0,
      }));

      if (owned && !created) {
        await repos.alerts.update(homeId, alertId, {
          decision,
          contextLine: copy.contextLine,
          ...(steps.length > 0 ? { route: { steps } } : {}),
        });
        if (notifyBrowser) {
          sendBrowserNotification(copy.title, copy.contextLine, alertId);
        }
      }

      if (owned) {
        void maybeUploadAlertImage(alertId);
      }

      return alertId;
    },

    async onHelp(event) {
      const copy = alertCopy('help', 'pose_only', { zone: locationForCopy(event.zone) });
      const incident = await createCameraIncident({
        type: 'help',
        severity: 'urgent',
        status: 'open',
        title: copy.title,
        contextLine: copy.contextLine,
        zone: event.zone,
        detectedAt: event.detectedAt ?? clock.epochMs(),
        decision: 'pose_only',
        route: { steps: [] },
        hasImage: false,
        escalationLevel: 0,
      });
      if (incident.created) {
        void maybeUploadAlertImage(incident.id);
      }
      return incident.id;
    },

    async onAbsence(event, timezone) {
      const lastSeenTime = event.lastSeenAt
        ? formatHomeTime(event.lastSeenAt, timezone)
        : undefined;
      const copy = alertCopy('absence', 'pose_only', {
        zone: event.zone,
        absenceMin: event.absenceMin,
        lastSeenTime,
      });
      const alertId = await createAndNotify({
        type: 'absence',
        severity: 'check_in',
        status: 'open',
        title: copy.title,
        contextLine: copy.contextLine,
        zone: event.zone,
        detectedAt: event.detectedAt ?? clock.epochMs(),
        decision: 'pose_only',
        route: { steps: [] },
        hasImage: false,
        escalationLevel: 0,
      });
      void maybeUploadAlertImage(alertId);
      return alertId;
    },

    async onStill(event) {
      const copy = alertCopy('still', 'pose_only', {
        zone: event.zone,
        stillMin: event.stillMin,
      });
      const alertId = await createAndNotify({
        type: 'still',
        severity: 'check_in',
        status: 'open',
        title: copy.title,
        contextLine: copy.contextLine,
        zone: event.zone,
        detectedAt: event.detectedAt ?? clock.epochMs(),
        decision: 'pose_only',
        route: { steps: [] },
        hasImage: false,
        escalationLevel: 0,
      });
      void maybeUploadAlertImage(alertId);
      return alertId;
    },

    async onRuleMatch(match, aiReason, steps = []) {
      const copy = alertCopy('rule', undefined, {
        zone: match.event.zone,
        ruleSummary: match.summary,
        aiReason,
      });
      const alertId = await createAndNotify({
        type: 'rule',
        severity: match.urgent ? 'urgent' : 'info',
        status: 'open',
        title: copy.title,
        contextLine: copy.contextLine,
        zone: match.event.zone,
        detectedAt: match.event.detectedAt ?? clock.epochMs(),
        decision: steps.length > 0 ? undefined : 'pose_only',
        matchedRuleIds: match.matchedRuleIds,
        route: { steps },
        hasImage: false,
        escalationLevel: 0,
      });
      void maybeUploadAlertImage(alertId);
      return alertId;
    },

    async resolveEpisode(episodeId, reason) {
      const episodeAlert = episodeAlerts.get(episodeId)
        ?? await inflightEpisodeCreate.get(episodeId);
      if (!episodeAlert?.owned) return false;
      const { alertId } = episodeAlert;

      const current = await repos.alerts.get(homeId, alertId);
      if (!current) return false;

      if (current.status === 'open') {
        await repos.alerts.update(homeId, alertId, {
          status: 'auto_resolved',
          resolvedAt: clock.epochMs(),
          resolvedReason: reason,
        });
        return true;
      }

      if (current.status === 'acknowledged') {
        await repos.alerts.update(homeId, alertId, {
          status: 'resolved',
          resolvedAt: clock.epochMs(),
          resolvedReason: reason,
        });
        return true;
      }

      return false;
    },
  };
}
