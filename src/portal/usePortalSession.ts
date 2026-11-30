import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useParams } from 'react-router-dom';
import type {
  AlertDoc,
  ContactDoc,
  HomeDoc,
  HubState,
  HubStatusDoc,
  MemberDoc,
  NoteDoc,
  RollupDoc,
} from '@contract/types';
import type { AppConfig, RuleDoc } from '@/types/app';
import { getAvailability } from '@/ai/availability';
import { createModelPorts } from '@/ai/hybridClient';
import { createHybridRouter, type HybridRouter } from '@/ai/router';
import { telemetry } from '@/ai/telemetry';
import { LOCAL_DEMO_UID, registerWebPushToken, watchAuth, type AuthUser } from '@/data/auth';
import { cloneDefaults, loadConfig } from '@/data/config';
import { ai } from '@/data/firebase';
import { reserveCloudUsage } from '@/data/aiBudget';
import {
  createMemoryRepos,
  firestoreRepos,
  msToTimestamp,
  sortAlertsOpenFirst,
  timestampToMs,
  type LookoutRepos,
  type WithId,
} from '@/data/repos';
import {
  DEMO_SESSION_KEY,
  createDemoSeedData,
  ensureDemoHome,
} from '@/demo/seed';

/** Per CONTRACT §10: Hub is offline if lastBeatAt is older than 2 minutes. */
export const HUB_OFFLINE_THRESHOLD_MS = 2 * 60_000;

export function isHubStatusOffline(
  hubStatus: HubStatusDoc | null,
  nowEpochMs: number = Date.now(),
): boolean {
  if (!hubStatus) return true;
  if (hubStatus.state === 'offline') return true;
  const lastBeatMs = timestampToMs(hubStatus.lastBeatAt);
  if (lastBeatMs === undefined) return true;
  return nowEpochMs - lastBeatMs > HUB_OFFLINE_THRESHOLD_MS;
}

export function formatRelativeAge(
  epochMs: number | undefined,
  nowEpochMs: number = Date.now(),
): string {
  if (epochMs === undefined) return 'Never';
  const diffSec = Math.max(0, Math.floor((nowEpochMs - epochMs) / 1000));
  if (diffSec < 45) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin === 1) return '1 min ago';
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours === 1) return '1 hr ago';
  return `${diffHours} hrs ago`;
}

export interface PortalSessionValue {
  /** Resolved Firestore or in-memory home ID. */
  homeId: string;
  /** Route parameter `:homeId` (e.g. "demo" or actual homeId) for building portal links. */
  routeHomeId: string;
  home: WithId<HomeDoc> | null;
  alerts: WithId<AlertDoc>[];
  openAlerts: WithId<AlertDoc>[];
  urgentOpenAlerts: WithId<AlertDoc>[];
  notes: WithId<NoteDoc>[];
  rollups: WithId<RollupDoc>[];
  rules: RuleDoc[];
  contacts: WithId<ContactDoc>[];
  members: WithId<MemberDoc>[];
  hubStatus: HubStatusDoc | null;
  hubOffline: boolean;
  effectiveHubState: HubState;
  privacyUntilMs: number | null;
  privacyActive: boolean;
  privacyPending: boolean;
  isOwner: boolean;
  currentUid: string;
  displayName: string;
  authUser: AuthUser | null;
  repos: LookoutRepos;
  router: HybridRouter;
  config: AppConfig;
  isDemo: boolean;
  tz: string;
  loading: boolean;
  error: string | null;
  nowEpochMs: number;
  localThumbnailsEnabled: boolean;
  setLocalThumbnailsEnabled: (enabled: boolean) => void;
  triggerPrivacy: (minutes: 0 | 15 | 30 | 60) => Promise<{ pending: boolean }>;
  refreshRollups: () => Promise<void>;
}

export const PortalSessionContext = createContext<PortalSessionValue | null>(null);

export interface PortalSessionProviderProps {
  homeId?: string;
  repos?: LookoutRepos;
  router?: HybridRouter;
  children: ReactNode;
}

function getActiveDemoSessionId(): string | null {
  try {
    return typeof sessionStorage !== 'undefined'
      ? sessionStorage.getItem(DEMO_SESSION_KEY)
      : null;
  } catch {
    return null;
  }
}

function readLocalThumbnailsPref(homeId: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(`lookout_hub_thumbnails_${homeId}`) === 'true';
  } catch {
    return false;
  }
}

function writeLocalThumbnailsPref(homeId: string, enabled: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(`lookout_hub_thumbnails_${homeId}`, enabled ? 'true' : 'false');
    }
  } catch {
    // Ignore storage restriction
  }
}

async function seedDemoPortalExtras(
  repos: LookoutRepos,
  homeId: string,
  ownerUid: string,
): Promise<void> {
  // Add realistic demo contacts & paired hub member only if none exist yet
  let hasContacts = false;
  const unsubContacts = repos.contacts.watch(homeId, (list) => {
    hasContacts = list.length > 0;
  });
  unsubContacts();

  if (!hasContacts) {
    try {
      await repos.contacts.upsert(homeId, 'contact-demo-main', {
        name: 'Priya',
        role: 'main',
        channels: {
          email: 'priya@example.com',
          telegramChatId: 'demo-chat-priya',
          pushUid: ownerUid,
        },
        verified: { email: true, telegram: true },
      });
      await repos.contacts.upsert(homeId, 'contact-demo-backup', {
        name: 'Arjun',
        role: 'backup',
        channels: {
          email: 'arjun@example.com',
        },
        verified: { email: true, telegram: false },
      });
    } catch {
      // Ignore if rules block demo contact writes
    }
  }

  // Ensure a paired Hub member shows up in Settings -> Devices for local memory demos
  if ('seedRaw' in repos && typeof (repos as { seedRaw?: unknown }).seedRaw === 'function') {
    const existingMembers = await repos.members.list(homeId);
    if (!existingMembers.some((m) => m.role === 'hub')) {
      (
        repos as LookoutRepos & {
          seedRaw: (data: {
            members: Record<string, Record<string, MemberDoc>>;
          }) => void;
        }
      ).seedRaw({
        members: {
          [homeId]: {
            'demo-hub-device': {
              role: 'hub',
              displayName: 'Living room laptop (Demo Hub)',
              fcmTokens: [],
              joinedAt: msToTimestamp(Date.now() - 86_400_000),
            },
          },
        },
      });
    }
  }
}

export function PortalSessionProvider({
  homeId: homeIdProp,
  repos: reposProp,
  router: routerProp,
  children,
}: PortalSessionProviderProps) {
  const params = useParams<{ homeId?: string }>();
  const routeHomeId = homeIdProp ?? params.homeId ?? 'demo';

  const [config, setConfig] = useState<AppConfig>(() => cloneDefaults());
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);

  const [activeRepos, setActiveRepos] = useState<LookoutRepos>(
    () => reposProp ?? firestoreRepos,
  );
  const [resolvedHomeId, setResolvedHomeId] = useState<string>(routeHomeId);
  const [demoUid, setDemoUid] = useState<string>(LOCAL_DEMO_UID);
  const [isDemo, setIsDemo] = useState<boolean>(routeHomeId === 'demo');

  const [home, setHome] = useState<WithId<HomeDoc> | null>(null);
  const [alerts, setAlerts] = useState<WithId<AlertDoc>[]>([]);
  const [notes, setNotes] = useState<WithId<NoteDoc>[]>([]);
  const [rollups, setRollups] = useState<WithId<RollupDoc>[]>([]);
  const [rules, setRules] = useState<RuleDoc[]>([]);
  const [contacts, setContacts] = useState<WithId<ContactDoc>[]>([]);
  const [members, setMembers] = useState<WithId<MemberDoc>[]>([]);
  const [hubStatus, setHubStatus] = useState<HubStatusDoc | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [privacyPending, setPrivacyPending] = useState<boolean>(false);
  const [nowEpochMs, setNowEpochMs] = useState<number>(() => Date.now());
  const [localThumbnailsEnabled, setLocalThumbnailsEnabledState] = useState<boolean>(() =>
    readLocalThumbnailsPref(routeHomeId),
  );

  // Load Remote Config once
  useEffect(() => {
    let active = true;
    void loadConfig().then((loaded) => {
      if (active) setConfig(loaded);
    });
    return () => {
      active = false;
    };
  }, []);

  // Watch auth changes
  useEffect(() => {
    return watchAuth((u) => {
      setAuthUser(u);
    });
  }, []);

  // Periodic wall-clock tick (15s) to re-evaluate Hub offline > 2 min & privacy expiry
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowEpochMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  // Build HybridRouter (respecting injected router for tests)
  const router = useMemo<HybridRouter>(() => {
    if (routerProp) return routerProp;
    const ports = createModelPorts(ai, config);
    return createHybridRouter({
      ports,
      getAvailability,
      config,
      telemetry,
      reserveCloudUsage: (frames) => isDemo
        ? Promise.resolve(true) : reserveCloudUsage(resolvedHomeId, frames),
    });
  }, [routerProp, config, isDemo, resolvedHomeId]);

  // Resolve demo vs real home session and subscribe to all live listeners
  const unsubsRef = useRef<Array<() => void>>([]);

  useEffect(() => {
    let active = true;

    const cleanupListeners = () => {
      for (const unsub of unsubsRef.current) {
        try {
          unsub();
        } catch {
          // ignore listener cleanup errors
        }
      }
      unsubsRef.current = [];
    };

    cleanupListeners();
    setLoading(true);
    setError(null);
    setPrivacyPending(false);
    setLocalThumbnailsEnabledState(readLocalThumbnailsPref(routeHomeId));

    const storedDemoId = getActiveDemoSessionId();
    const shouldUseDemo =
      !reposProp &&
      (routeHomeId === 'demo' ||
        routeHomeId === 'demo-local-home' ||
        (Boolean(storedDemoId) && routeHomeId === storedDemoId));

    const startSubscriptions = async (
      repos: LookoutRepos,
      targetHomeId: string,
      demoMode: boolean,
    ) => {
      if (!active) return;

      const now = Date.now();
      const sevenDaysAgo = now - 7 * 86_400_000;
      const tomorrowEnd = now + 86_400_000;

      const uHome = repos.homes.watch(targetHomeId, (h) => {
        if (!active) return;
        setHome(h);
        if (h?.demo) setIsDemo(true);
        setLoading(false);
      });

      const uAlerts = repos.alerts.watch(
        targetHomeId,
        (list) => {
          if (!active) return;
          setAlerts(sortAlertsOpenFirst(list));
        },
        50,
      );

      const uNotes = repos.notes.watchRange(
        targetHomeId,
        sevenDaysAgo,
        tomorrowEnd,
        (list) => {
          if (!active) return;
          setNotes(list);
        },
      );

      const uRules = repos.rules.watch(targetHomeId, (list) => {
        if (!active) return;
        setRules(list);
      });

      const uContacts = repos.contacts.watch(targetHomeId, (list) => {
        if (!active) return;
        setContacts(list);
      });

      const uMembers = repos.members.watch(targetHomeId, (list) => {
        if (!active) return;
        setMembers(list);
      });

      const uHub = repos.hubStatus.watch(targetHomeId, (status) => {
        if (!active) return;
        setHubStatus(status);
        setNowEpochMs(Date.now());
      });

      unsubsRef.current = [uHome, uAlerts, uNotes, uRules, uContacts, uMembers, uHub];

      try {
        const rollupList = await repos.rollups.list(targetHomeId);
        if (active) setRollups(rollupList);
      } catch {
        if (active) setRollups([]);
      }

      if (demoMode && active) {
        setLoading(false);
      }
    };

    const boot = async () => {
      try {
        if (reposProp) {
          setActiveRepos(reposProp);
          setResolvedHomeId(routeHomeId);
          setIsDemo(routeHomeId === 'demo' || routeHomeId.startsWith('demo'));
          await startSubscriptions(reposProp, routeHomeId, routeHomeId === 'demo');
          return;
        }

        if (shouldUseDemo) {
          const buildLocalDemoFallback = () => {
            const mem = createMemoryRepos();
            const fallbackHomeId = 'demo-local-home';
            const seedData = createDemoSeedData({
              ownerUid: LOCAL_DEMO_UID,
              tz: 'Asia/Kolkata',
            });
            mem.seedRaw({
              homes: { [fallbackHomeId]: seedData.home },
              members: {
                [fallbackHomeId]: {
                  [LOCAL_DEMO_UID]: {
                    role: 'owner',
                    displayName: 'Demo visitor',
                    fcmTokens: [],
                    joinedAt: seedData.home.createdAt,
                  },
                },
              },
              rules: {
                [fallbackHomeId]: Object.fromEntries(seedData.rules.map((r) => [r.id, r])),
              },
              alerts: {
                [fallbackHomeId]: Object.fromEntries(seedData.alerts.map((a) => [a.id, a.doc])),
              },
              notes: {
                [fallbackHomeId]: Object.fromEntries(
                  seedData.notes.map((n, idx) => [`note-${idx + 1}`, n]),
                ),
              },
              rollups: {
                [fallbackHomeId]: Object.fromEntries(seedData.rollups.map((r) => [r.key, r.doc])),
              },
              hubStatus: {
                [fallbackHomeId]: { ...seedData.hubStatus, lastBeatAt: msToTimestamp(Date.now()) },
              },
            });
            return {
              homeId: fallbackHomeId,
              uid: LOCAL_DEMO_UID,
              repos: mem,
              seedData,
              offlineFallback: true,
            };
          };

          let demoTimer: ReturnType<typeof setTimeout> | undefined;
          const demoRes = await Promise.race([
            ensureDemoHome(firestoreRepos).finally(() => {
              if (demoTimer !== undefined) clearTimeout(demoTimer);
            }),
            new Promise<ReturnType<typeof buildLocalDemoFallback>>((resolve) => {
              demoTimer = setTimeout(() => resolve(buildLocalDemoFallback()), 2_500);
            }),
          ]);
          if (!active) return;
          await seedDemoPortalExtras(demoRes.repos, demoRes.homeId, demoRes.uid);
          if (!active) return;
          setActiveRepos(demoRes.repos);
          setResolvedHomeId(demoRes.homeId);
          setDemoUid(demoRes.uid);
          setIsDemo(true);
          await startSubscriptions(demoRes.repos, demoRes.homeId, true);
          return;
        }

        setActiveRepos(firestoreRepos);
        setResolvedHomeId(routeHomeId);
        setIsDemo(false);
        await startSubscriptions(firestoreRepos, routeHomeId, false);
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load this home right now.',
        );
        setLoading(false);
      }
    };

    void boot();

    return () => {
      active = false;
      cleanupListeners();
    };
  }, [routeHomeId, reposProp]);

  const currentUid = authUser?.uid ?? (isDemo ? demoUid : LOCAL_DEMO_UID);
  const isPushMember = members.some((m) => m.id === authUser?.uid);
  useEffect(() => {
    if (!isDemo && authUser && isPushMember) {
      // Refresh an already-granted token; permission prompts require an explicit click.
      void registerWebPushToken(resolvedHomeId, authUser.uid);
    }
  }, [isDemo, resolvedHomeId, authUser?.uid, isPushMember]);
  const displayName =
    authUser?.displayName?.trim() ||
    members.find((m) => m.id === currentUid)?.displayName ||
    (isDemo ? 'Demo caregiver' : 'Caregiver');

  const isOwner = useMemo(() => {
    if (isDemo) return true;
    if (home?.ownerUid && home.ownerUid === currentUid) return true;
    const me = members.find((m) => m.id === currentUid);
    return me?.role === 'owner';
  }, [isDemo, home?.ownerUid, currentUid, members]);

  const hubOffline = useMemo(
    () => isHubStatusOffline(hubStatus, nowEpochMs),
    [hubStatus, nowEpochMs],
  );

  const privacyUntilMs = useMemo(() => {
    const ms = timestampToMs(home?.privacyUntil);
    if (ms === undefined) return null;
    return ms > nowEpochMs ? ms : null;
  }, [home?.privacyUntil, nowEpochMs]);

  const privacyActive = privacyUntilMs !== null;

  const effectiveHubState: HubState = useMemo(() => {
    if (hubOffline) return 'offline';
    if (privacyActive) return 'privacy';
    return hubStatus?.state ?? 'offline';
  }, [hubOffline, privacyActive, hubStatus?.state]);

  // Clear pending flag once Hub comes back online and applies privacy change
  useEffect(() => {
    if (!hubOffline && privacyPending) {
      setPrivacyPending(false);
    }
  }, [hubOffline, privacyPending]);

  const openAlerts = useMemo(
    () => alerts.filter((a) => a.status === 'open'),
    [alerts],
  );

  const urgentOpenAlerts = useMemo(
    () => openAlerts.filter((a) => a.severity === 'urgent'),
    [openAlerts],
  );

  const tz = home?.timezone || 'UTC';

  const setLocalThumbnailsEnabled = useCallback(
    (enabled: boolean) => {
      setLocalThumbnailsEnabledState(enabled);
      writeLocalThumbnailsPref(routeHomeId, enabled);
    },
    [routeHomeId],
  );

  const refreshRollups = useCallback(async () => {
    try {
      const list = await activeRepos.rollups.list(resolvedHomeId);
      setRollups(list);
    } catch {
      // Keep existing rollups on refresh failure
    }
  }, [activeRepos, resolvedHomeId]);

  const triggerPrivacy = useCallback(
    async (minutes: 0 | 15 | 30 | 60): Promise<{ pending: boolean }> => {
      const now = Date.now();
      await activeRepos.commands.create(resolvedHomeId, {
        kind: 'privacy',
        from: currentUid,
        detectedAt: now,
        payload: { minutes },
        status: 'pending',
      });

      if (hubOffline) {
        setPrivacyPending(true);
        return { pending: true };
      }

      // In demo preview mode (no live Hub process listening to commands), apply immediately for instant feedback
      if (isDemo) {
        const untilMs = minutes === 0 ? null : now + minutes * 60_000;
        await activeRepos.homes.setPrivacyUntil(resolvedHomeId, untilMs);
        if (hubStatus) {
          const { lastBeatAt: _lb, ...rest } = hubStatus;
          await activeRepos.hubStatus.beat(resolvedHomeId, {
            ...rest,
            state: minutes === 0 ? 'monitoring' : 'privacy',
          });
        }
        setNowEpochMs(Date.now());
      }

      setPrivacyPending(false);
      return { pending: false };
    },
    [activeRepos, resolvedHomeId, currentUid, hubOffline, isDemo, hubStatus],
  );

  const value = useMemo<PortalSessionValue>(
    () => ({
      homeId: resolvedHomeId,
      routeHomeId,
      home,
      alerts,
      openAlerts,
      urgentOpenAlerts,
      notes,
      rollups,
      rules,
      contacts,
      members,
      hubStatus,
      hubOffline,
      effectiveHubState,
      privacyUntilMs,
      privacyActive,
      privacyPending,
      isOwner,
      currentUid,
      displayName,
      authUser,
      repos: activeRepos,
      router,
      config,
      isDemo,
      tz,
      loading,
      error,
      nowEpochMs,
      localThumbnailsEnabled,
      setLocalThumbnailsEnabled,
      triggerPrivacy,
      refreshRollups,
    }),
    [
      resolvedHomeId,
      routeHomeId,
      home,
      alerts,
      openAlerts,
      urgentOpenAlerts,
      notes,
      rollups,
      rules,
      contacts,
      members,
      hubStatus,
      hubOffline,
      effectiveHubState,
      privacyUntilMs,
      privacyActive,
      privacyPending,
      isOwner,
      currentUid,
      displayName,
      authUser,
      activeRepos,
      router,
      config,
      isDemo,
      tz,
      loading,
      error,
      nowEpochMs,
      localThumbnailsEnabled,
      setLocalThumbnailsEnabled,
      triggerPrivacy,
      refreshRollups,
    ],
  );

  return createElement(PortalSessionContext.Provider, { value }, children);
}

export function usePortalSession(): PortalSessionValue {
  const ctx = useContext(PortalSessionContext);
  if (!ctx) {
    throw new Error('usePortalSession must be used within a PortalSessionProvider');
  }
  return ctx;
}
