/**
 * Contract-compliant typed repositories for Lookout (§11, CONTRACT.md v1.0, firestore.rules).
 *
 * Exposes `LookoutRepos` implemented by BOTH:
 *  - `firestoreRepos`: live Firebase Firestore + Functions callables + Storage
 *  - `createMemoryRepos()`: reactive in-memory store with identical semantics for
 *    unit tests and offline/unconfigured demo fallback sessions.
 */
import {
  Timestamp as FirestoreTimestamp,
  addDoc,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  where,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import { httpsCallable, type Functions } from 'firebase/functions';
import { getBytes, ref, type FirebaseStorage } from 'firebase/storage';
import type {
  AckOutcome,
  AlertDoc,
  AnswerDoc,
  CommandDoc,
  ContactDoc,
  HomeDoc,
  HubStatusDoc,
  MemberDoc,
  NoteDoc,
  NoteDetails,
  Role,
  RollupDoc,
  RouteStep,
  Timestamp,
  UserDoc,
  Zone,
} from '@contract/types';
import type { RuleDoc } from '@/types/app';
import { db as defaultDb, functions as defaultFunctions, storage as defaultStorage } from '@/data/firebase';
import { normalizeCameras, type CameraConfig, type CameraState } from './cameraCatalog';
export type { CameraConfig, CameraState } from './cameraCatalog';

export type WithId<T> = T & { id: string };

export type CommandCreateInput =
  | Omit<Extract<CommandDoc, { kind: 'ask' }>, 'serverAt'>
  | Omit<Extract<CommandDoc, { kind: 'privacy' }>, 'serverAt'>;

export interface CreateHomeInput {
  name: string;
  timezone: string;
  consentConfirmed?: boolean;
  settings?: Partial<HomeDoc['settings']>;
}

export interface CreateDemoHomeInput {
  name?: string;
  timezone?: string;
}

export interface HomeMetaPatch {
  name?: string;
  timezone?: string;
  consentConfirmedAt?: Timestamp;
}

export type AlertHubPatch = Partial<
  Pick<
    AlertDoc,
    | 'status'
    | 'contextLine'
    | 'decision'
    | 'route'
    | 'hasImage'
    | 'resolvedAt'
    | 'resolvedReason'
    | 'sentLate'
  >
>;

export type NoteExtendPatch = Partial<
  Pick<NoteDoc, 'summary' | 'concern' | 'posture' | 'source' | 'latencyMs' | 'details' | 'personId' | 'personName'>
>;

const NOTE_TRIGGERS = new Set(['arrived', 'zone_entry', 'zone_exit', 'posture_change', 'activity', 'heartbeat', 'safety_event', 'absence', 'empty', 'rule_count']);

/** Clamps note details to the bounds the Firestore rules accept; drops anything else. */
export function sanitizeNoteDetails(d: NoteDetails | undefined): NoteDetails | undefined {
  if (!d) return undefined;
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const list = (v: unknown, n: number, max: number) => Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, n).map(x => x.trim().slice(0, max))
    : undefined;
  const postureSec: Record<string, number> = {};
  for (const [k, v] of Object.entries(d.postureSec ?? {}).slice(0, 9)) {
    if (/^[a-z_]{1,20}$/.test(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
      postureSec[k] = Math.min(86_400, Math.round(v));
    }
  }
  const out: NoteDetails = stripUndefined({
    trigger: d.trigger && NOTE_TRIGGERS.has(d.trigger) ? d.trigger : undefined,
    stance: str(d.stance, 20),
    activityKind: str(d.activityKind, 40),
    confidence: d.confidence === 'likely' || d.confidence === 'possible' ? d.confidence : undefined,
    evidence: list(d.evidence, 4, 80),
    objects: list(d.objects, 6, 24),
    motion: d.motion === 'still' || d.motion === 'light' || d.motion === 'active' ? d.motion : undefined,
    peopleInView: typeof d.peopleInView === 'number' && Number.isFinite(d.peopleInView)
      ? Math.max(0, Math.min(10, Math.round(d.peopleInView))) : undefined,
    postureSec: Object.keys(postureSec).length ? postureSec : undefined,
    updates: typeof d.updates === 'number' && Number.isFinite(d.updates)
      ? Math.max(0, Math.min(100_000, Math.round(d.updates))) : undefined,
  }) as NoteDetails;
  if (out.evidence?.length === 0) delete out.evidence;
  if (out.objects?.length === 0) delete out.objects;
  return Object.keys(out).length ? out : undefined;
}

/** Set once deployed security rules reject note details (see notes.create). */
let noteDetailsRejected = false;

function isPermissionDenied(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code ?? '';
  return code === 'permission-denied' || /permission/i.test(String((err as Error)?.message ?? ''));
}

export interface AcknowledgeResult {
  alreadyAcked: boolean;
  ackByName?: string;
  ackAtMs?: number;
}

export interface LookoutRepos {
  cameras: {
    list(homeId: string): Promise<CameraConfig[]>;
    replace(homeId: string, cameras: CameraConfig[]): Promise<void>;
    setState(homeId: string, cameraId: string, state: CameraState): Promise<void>;
    watchRemoteAccess(homeId: string, cb: (enabled: boolean) => void): Unsubscribe;
    setRemoteAccess(homeId: string, enabled: boolean): Promise<void>;
  };
  homes: {
    get(homeId: string): Promise<WithId<HomeDoc> | null>;
    watch(homeId: string, cb: (home: WithId<HomeDoc> | null) => void): Unsubscribe;
    create(input: CreateHomeInput): Promise<{ homeId: string }>;
    createDemo(input?: CreateDemoHomeInput): Promise<{ homeId: string }>;
    updateSettings(homeId: string, settings: Partial<HomeDoc['settings']>): Promise<void>;
    updateZones(homeId: string, zones: Zone[]): Promise<void>;
    updateMeta(homeId: string, patch: HomeMetaPatch): Promise<void>;
    setPrivacyUntil(homeId: string, untilMs: number | null): Promise<void>;
    deleteHome(homeId: string): Promise<void>;
  };
  users: {
    get(uid: string): Promise<WithId<UserDoc> | null>;
    ensureProfile(uid: string, displayName: string): Promise<void>;
  };
  members: {
    list(homeId: string): Promise<WithId<MemberDoc>[]>;
    watch(homeId: string, cb: (members: WithId<MemberDoc>[]) => void): Unsubscribe;
    addFcmToken(homeId: string, uid: string, token: string): Promise<void>;
    removeMember(homeId: string, uid: string): Promise<void>;
  };
  contacts: {
    watch(homeId: string, cb: (contacts: WithId<ContactDoc>[]) => void): Unsubscribe;
    upsert(homeId: string, contactId: string | null, data: ContactDoc): Promise<string>;
    remove(homeId: string, contactId: string): Promise<void>;
  };
  rules: {
    watch(homeId: string, cb: (rules: RuleDoc[]) => void): Unsubscribe;
    upsert(homeId: string, rule: RuleDoc): Promise<string>;
    remove(homeId: string, ruleId: string): Promise<void>;
  };
  alerts: {
    create(homeId: string, alert: Omit<AlertDoc, 'serverAt'>, alertId?: string): Promise<string>;
    update(homeId: string, alertId: string, patch: AlertHubPatch): Promise<void>;
    watch(
      homeId: string,
      cb: (alerts: WithId<AlertDoc>[]) => void,
      limitCount?: number,
    ): Unsubscribe;
    get(homeId: string, alertId: string): Promise<WithId<AlertDoc> | null>;
    acknowledge(
      homeId: string,
      alertId: string,
      uid: string,
      name: string,
      outcome?: AckOutcome,
      note?: string,
    ): Promise<AcknowledgeResult>;
  };
  notes: {
    create(homeId: string, note: Omit<NoteDoc, 'serverAt'>): Promise<string>;
    extend(
      homeId: string,
      noteId: string,
      untilAt: number,
      patch?: NoteExtendPatch,
    ): Promise<void>;
    watchRange(
      homeId: string,
      fromMs: number,
      toMs: number,
      cb: (notes: WithId<NoteDoc>[]) => void,
    ): Unsubscribe;
  };
  rollups: {
    put(homeId: string, key: string, rollup: RollupDoc): Promise<void>;
    list(homeId: string, fromMs?: number, toMs?: number): Promise<WithId<RollupDoc>[]>;
  };
  commands: {
    create(homeId: string, cmd: CommandCreateInput): Promise<string>;
    watchPending(homeId: string, cb: (cmds: WithId<CommandDoc>[]) => void): Unsubscribe;
    markDone(homeId: string, id: string, status: 'done' | 'failed'): Promise<void>;
  };
  answers: {
    put(homeId: string, commandId: string, ans: AnswerDoc): Promise<void>;
    watch(homeId: string, commandId: string, cb: (ans: AnswerDoc | null) => void): Unsubscribe;
  };
  hubStatus: {
    beat(homeId: string, status: Omit<HubStatusDoc, 'lastBeatAt'>): Promise<void>;
    watch(homeId: string, cb: (status: HubStatusDoc | null) => void): Unsubscribe;
  };
  storage: {
    uploadAlertImage(homeId: string, alertId: string, base64Jpeg: string): Promise<boolean>;
    getAlertImageUrl(homeId: string, alertId: string): Promise<string | null>;
  };
  pairing: {
    createCode(
      homeId: string,
      role: 'caregiver' | 'hub',
    ): Promise<{ code: string; expiresAt: number; qr: string }>;
    claimCode(
      code: string,
      deviceName?: string,
    ): Promise<{ homeId: string; homeName: string; role: Role }>;
    createTelegramLink(
      homeId: string,
      contactId: string,
    ): Promise<{ url: string; expiresAt: number }>;
    sendTestAlert(homeId: string, contactId: string): Promise<{ ok: boolean }>;
  };
}

// ---------- Shared Helpers ----------

export function msToTimestamp(ms: number): Timestamp {
  const seconds = Math.floor(ms / 1000);
  const nanoseconds = Math.floor((ms - seconds * 1000) * 1_000_000);
  return { seconds, nanoseconds };
}

export function timestampToMs(
  ts:
    | Timestamp
    | { toMillis?: () => number; seconds?: number; nanoseconds?: number }
    | number
    | null
    | undefined,
): number | undefined {
  if (ts === null || ts === undefined) return undefined;
  if (typeof ts === 'number') return ts;
  if (typeof (ts as { toMillis?: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (typeof ts.seconds === 'number') {
    return ts.seconds * 1000 + Math.floor((ts.nanoseconds ?? 0) / 1_000_000);
  }
  return undefined;
}

/**
 * Helper for portal/mobile UIs: puts `open` alerts first, preserving newest-first order within each group.
 */
export function sortAlertsOpenFirst(alerts: WithId<AlertDoc>[]): WithId<AlertDoc>[] {
  return [...alerts].sort((a, b) => {
    const aOpen = a.status === 'open' ? 0 : 1;
    const bOpen = b.status === 'open' ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    const aTime = timestampToMs(a.serverAt) ?? a.detectedAt;
    const bTime = timestampToMs(b.serverAt) ?? b.detectedAt;
    return bTime - aTime;
  });
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function sanitizeStep(step: RouteStep): RouteStep {
  return stripUndefined({
    task: step.task,
    route: step.route,
    reason: step.reason,
    result: step.result !== undefined ? String(step.result).slice(0, 500) : undefined,
    latencyMs:
      step.latencyMs !== undefined
        ? Math.max(0, Math.min(3_600_000, Math.round(step.latencyMs)))
        : undefined,
    imageBytes:
      step.imageBytes !== undefined
        ? Math.max(0, Math.min(1_048_576, Math.round(step.imageBytes)))
        : undefined,
    at: step.at,
  }) as unknown as RouteStep;
}

function sanitizeRoute(route: AlertDoc['route'] | undefined): { steps: RouteStep[] } {
  const rawSteps = Array.isArray(route?.steps) ? route.steps : [];
  return {
    steps: rawSteps.slice(-10).map(sanitizeStep),
  };
}

/**
 * Builds a create-safe alert payload matching `firestore.rules` allowlist:
 *  - Never includes ack*, notifiedAt, notifyErrors, nextEscalationAt, resolved*, alsoSeenBy
 *  - Forces status = 'open', escalationLevel = 0
 *  - Strips undefined keys and bounds array/string sizes
 */
function buildAlertCreatePayload(alert: Omit<AlertDoc, 'serverAt'>): Record<string, unknown> {
  return stripUndefined({
    type: alert.type,
    severity: alert.severity,
    status: 'open',
    title: (alert.title || 'Safety alert').slice(0, 160),
    contextLine: (alert.contextLine ?? '').slice(0, 500),
    zone: alert.zone ? alert.zone.slice(0, 100) : undefined,
    cameraId: alert.cameraId,
    cameraName: alert.cameraName?.slice(0, 80),
    detectedAt: alert.detectedAt,
    decision: alert.decision,
    matchedRuleIds:
      alert.matchedRuleIds && alert.matchedRuleIds.length > 0
        ? alert.matchedRuleIds.slice(0, 10).map((id) => id.slice(0, 128))
        : undefined,
    episodeId: alert.episodeId ? alert.episodeId.slice(0, 128) : undefined,
    route: sanitizeRoute(alert.route),
    hasImage: Boolean(alert.hasImage),
    escalationLevel: 0,
    sentLate: alert.sentLate,
  });
}

function buildAlertUpdatePayload(patch: AlertHubPatch): Record<string, unknown> {
  return stripUndefined({
    status: patch.status,
    contextLine:
      patch.contextLine !== undefined ? patch.contextLine.slice(0, 500) : undefined,
    decision: patch.decision,
    route: patch.route !== undefined ? sanitizeRoute(patch.route) : undefined,
    hasImage: patch.hasImage,
    resolvedAt: patch.resolvedAt,
    resolvedReason:
      patch.resolvedReason !== undefined ? patch.resolvedReason.slice(0, 280) : undefined,
    sentLate: patch.sentLate,
  });
}

function buildNoteCreatePayload(note: Omit<NoteDoc, 'serverAt'>): Record<string, unknown> {
  const detectedAt = note.detectedAt;
  const untilAt = Math.max(detectedAt, note.untilAt);
  return stripUndefined({
    detectedAt,
    untilAt,
    activity: (note.activity || 'Activity noted').slice(0, 160),
    posture: note.posture,
    zone: note.zone ? note.zone.slice(0, 100) : undefined,
    concern: note.concern,
    summary: (note.summary ?? '').slice(0, 500),
    source: note.source,
    latencyMs:
      note.latencyMs !== undefined
        ? Math.max(0, Math.min(3_600_000, Math.round(note.latencyMs)))
        : undefined,
    simulated: note.simulated,
    trackId: note.trackId,
    details: sanitizeNoteDetails(note.details),
    personId: note.personId ? note.personId.slice(0, 128) : undefined,
    personName: note.personName ? note.personName.trim().slice(0, 60) : undefined,
  });
}

/** Fields older deployed security rules do not know; dropped if those rules refuse them. */
const NEWER_NOTE_FIELDS = ['details', 'personId', 'personName'] as const;
function withoutNewerFields<T extends Record<string, unknown>>(data: T): T {
  const copy = { ...data };
  for (const k of NEWER_NOTE_FIELDS) delete copy[k];
  return copy;
}
const hasNewerFields = (data: Record<string, unknown>) => NEWER_NOTE_FIELDS.some(k => data[k] !== undefined);

function buildAnswerPayload(ans: AnswerDoc): AnswerDoc {
  return {
    answer: (ans.answer ?? '').slice(0, 2000),
    noteTimes: (ans.noteTimes ?? [])
      .filter((t) => typeof t === 'string' && t.length > 0 && t.length <= 5)
      .slice(0, 10),
    confidence: ans.confidence,
    source: ans.source,
    latencyMs: Math.max(0, Math.min(3_600_000, Math.round(ans.latencyMs ?? 0))),
    at: ans.at,
  };
}

// ---------- Live Firestore Implementation ----------

function requireDb(db: Firestore | null): Firestore {
  if (!db) {
    throw new Error('Firestore is not configured.');
  }
  return db;
}

function requireFunctions(fns: Functions | null): Functions {
  if (!fns) {
    throw new Error('Firebase Functions is not configured.');
  }
  return fns;
}

export function createFirestoreRepos(
  db: Firestore | null = defaultDb,
  fns: Functions | null = defaultFunctions,
  storage: FirebaseStorage | null = defaultStorage,
): LookoutRepos {
  return {
    cameras: {
      async list(homeId) {
        const snap = await getDocs(collection(requireDb(db), 'homes', homeId, 'cameras'));
        return snap.docs.map((item) => ({ ...(item.data() as Omit<CameraConfig, 'id'>), id: item.id }));
      },
      async replace(homeId, cameras) {
        const firestore = requireDb(db);
        const path = collection(firestore, 'homes', homeId, 'cameras');
        const entries = normalizeCameras(cameras);
        const ids = new Set(entries.map(({ id }) => id));
        const existing = await getDocs(path);
        const batch = writeBatch(firestore);
        for (const { id, ...camera } of entries) batch.set(doc(path, id), camera);
        for (const item of existing.docs) {
          if (!ids.has(item.id)) batch.delete(item.ref);
        }
        await batch.commit();
      },
      async setState(homeId, cameraId, state) {
        await setDoc(doc(requireDb(db), 'homes', homeId, 'cameraStatus', cameraId), {
          state,
          updatedAt: serverTimestamp(),
        });
      },
      watchRemoteAccess(homeId, cb) {
        if (!db) {
          cb(false);
          return () => {};
        }
        return onSnapshot(doc(db, 'homes', homeId, 'cameraAccess', 'settings'),
          (snapshot) => cb(snapshot.data()?.remoteEnabled === true), () => cb(false));
      },
      async setRemoteAccess(homeId, remoteEnabled) {
        await setDoc(doc(requireDb(db), 'homes', homeId, 'cameraAccess', 'settings'), { remoteEnabled });
      },
    },
    homes: {
      async get(homeId) {
        const snap = await getDoc(doc(requireDb(db), 'homes', homeId));
        if (!snap.exists()) return null;
        return { id: snap.id, ...(snap.data() as HomeDoc) };
      },
      watch(homeId, cb) {
        if (!db) {
          cb(null);
          return () => {};
        }
        return onSnapshot(doc(db, 'homes', homeId), (snap) => {
          cb(snap.exists() ? { id: snap.id, ...(snap.data() as HomeDoc) } : null);
        });
      },
      async create(input) {
        const fn = httpsCallable<CreateHomeInput, { homeId: string }>(
          requireFunctions(fns),
          'createHome',
        );
        const res = await fn(input);
        return res.data;
      },
      async createDemo(input = {}) {
        const fn = httpsCallable<CreateDemoHomeInput, { homeId: string }>(
          requireFunctions(fns),
          'createDemoHome',
        );
        const res = await fn(input);
        return res.data;
      },
      async updateSettings(homeId, settings) {
        const patch: Record<string, unknown> = {};
        if (settings.cloudFramesAllowed !== undefined) {
          patch['settings.cloudFramesAllowed'] = settings.cloudFramesAllowed;
        }
        if (settings.alertImagesEnabled !== undefined) {
          patch['settings.alertImagesEnabled'] = settings.alertImagesEnabled;
        }
        if (settings.strictLocal !== undefined) {
          patch['settings.strictLocal'] = settings.strictLocal;
        }
        if (Object.keys(patch).length > 0) {
          await updateDoc(doc(requireDb(db), 'homes', homeId), patch);
        }
      },
      async updateZones(homeId, zones) {
        await updateDoc(doc(requireDb(db), 'homes', homeId), { zones });
      },
      async updateMeta(homeId, patch) {
        const clean = stripUndefined(patch as Record<string, unknown>);
        if (Object.keys(clean).length > 0) {
          await updateDoc(doc(requireDb(db), 'homes', homeId), clean);
        }
      },
      async setPrivacyUntil(homeId, untilMs) {
        const value = untilMs === null ? null : FirestoreTimestamp.fromMillis(untilMs);
        await updateDoc(doc(requireDb(db), 'homes', homeId), { privacyUntil: value });
      },
      async deleteHome(homeId) {
        const fn = httpsCallable<{ homeId: string }, { ok: boolean }>(
          requireFunctions(fns),
          'deleteHome',
        );
        await fn({ homeId });
      },
    },

    users: {
      async get(uid) {
        const snap = await getDoc(doc(requireDb(db), 'users', uid));
        if (!snap.exists()) return null;
        return { id: snap.id, ...(snap.data() as UserDoc) };
      },
      async ensureProfile(uid, displayName) {
        const firestore = requireDb(db);
        const userRef = doc(firestore, 'users', uid);
        const snap = await getDoc(userRef);
        const safeName = (displayName || 'Caregiver').slice(0, 100);
        if (!snap.exists()) {
          await setDoc(userRef, {
            displayName: safeName,
            homes: [],
            createdAt: serverTimestamp(),
          });
        } else if (safeName && snap.data().displayName !== safeName) {
          await updateDoc(userRef, { displayName: safeName });
        }
      },
    },

    members: {
      async list(homeId) {
        const snap = await getDocs(collection(requireDb(db), 'homes', homeId, 'members'));
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as MemberDoc) }));
      },
      watch(homeId, cb) {
        if (!db) {
          cb([]);
          return () => {};
        }
        return onSnapshot(collection(db, 'homes', homeId, 'members'), (snap) => {
          cb(snap.docs.map((d) => ({ id: d.id, ...(d.data() as MemberDoc) })));
        });
      },
      async addFcmToken(homeId, uid, token) {
        if (!token) return;
        await updateDoc(doc(requireDb(db), 'homes', homeId, 'members', uid), {
          fcmTokens: arrayUnion(token),
        });
      },
      async removeMember(homeId, uid) {
        if (!fns) throw new Error('Firebase Functions is not configured.');
        await httpsCallable(fns, 'removeMember')({ homeId, targetUid: uid });
      },
    },

    contacts: {
      watch(homeId, cb) {
        if (!db) {
          cb([]);
          return () => {};
        }
        return onSnapshot(collection(db, 'homes', homeId, 'contacts'), (snap) => {
          cb(snap.docs.map((d) => ({ id: d.id, ...(d.data() as ContactDoc) })));
        });
      },
      async upsert(homeId, contactId, data) {
        const firestore = requireDb(db);
        const payload = stripUndefined({
          name: data.name.slice(0, 100),
          role: data.role,
          channels: stripUndefined(data.channels as Record<string, unknown>),
          verified: data.verified,
        });
        if (contactId) {
          await setDoc(doc(firestore, 'homes', homeId, 'contacts', contactId), payload, {
            merge: true,
          });
          return contactId;
        }
        const refDoc = await addDoc(collection(firestore, 'homes', homeId, 'contacts'), payload);
        return refDoc.id;
      },
      async remove(homeId, contactId) {
        await deleteDoc(doc(requireDb(db), 'homes', homeId, 'contacts', contactId));
      },
    },

    rules: {
      watch(homeId, cb) {
        if (!db) {
          cb([]);
          return () => {};
        }
        return onSnapshot(collection(db, 'homes', homeId, 'rules'), (snap) => {
          cb(snap.docs.map((d) => ({ ...(d.data() as RuleDoc), id: d.id })));
        });
      },
      async upsert(homeId, rule) {
        const firestore = requireDb(db);
        const payload = stripUndefined(rule as unknown as Record<string, unknown>);
        if (rule.id) {
          await setDoc(doc(firestore, 'homes', homeId, 'rules', rule.id), payload);
          return rule.id;
        }
        const refDoc = await addDoc(collection(firestore, 'homes', homeId, 'rules'), payload);
        return refDoc.id;
      },
      async remove(homeId, ruleId) {
        await deleteDoc(doc(requireDb(db), 'homes', homeId, 'rules', ruleId));
      },
    },

    alerts: {
      async create(homeId, alert, alertId) {
        const firestore = requireDb(db);
        const payload = {
          ...buildAlertCreatePayload(alert),
          serverAt: serverTimestamp(),
        };
        const refDoc = alertId
          ? doc(firestore, 'homes', homeId, 'alerts', alertId)
          : doc(collection(firestore, 'homes', homeId, 'alerts'));
        await setDoc(refDoc, payload);
        return refDoc.id;
      },
      async update(homeId, alertId, patch) {
        const payload = buildAlertUpdatePayload(patch);
        if (Object.keys(payload).length === 0) return;
        await updateDoc(doc(requireDb(db), 'homes', homeId, 'alerts', alertId), payload);
      },
      watch(homeId, cb, limitCount = 50) {
        if (!db) {
          cb([]);
          return () => {};
        }
        const q = query(
          collection(db, 'homes', homeId, 'alerts'),
          orderBy('serverAt', 'desc'),
          limit(limitCount),
        );
        return onSnapshot(q, (snap) => {
          cb(snap.docs.map((d) => ({ id: d.id, ...(d.data() as AlertDoc) })));
        });
      },
      async get(homeId, alertId) {
        const snap = await getDoc(doc(requireDb(db), 'homes', homeId, 'alerts', alertId));
        if (!snap.exists()) return null;
        return { id: snap.id, ...(snap.data() as AlertDoc) };
      },
      async acknowledge(homeId, alertId, uid, name, outcome, note) {
        const firestore = requireDb(db);
        const alertRef = doc(firestore, 'homes', homeId, 'alerts', alertId);
        const safeName = (name || 'Caregiver').slice(0, 100);
        const safeNote = note !== undefined ? note.slice(0, 280) : undefined;

        return runTransaction(firestore, async (tx) => {
          const snap = await tx.get(alertRef);
          if (!snap.exists()) {
            throw new Error(`Alert ${alertId} not found.`);
          }
          const data = snap.data() as AlertDoc;

          // Case 1: first acknowledgement wins
          if (!data.ackBy) {
            const updatePayload: Record<string, unknown> = {
              status: 'acknowledged',
              ackBy: uid,
              ackByName: safeName,
              ackAt: serverTimestamp(),
            };
            if (outcome !== undefined) updatePayload.ackOutcome = outcome;
            if (safeNote !== undefined) updatePayload.ackNote = safeNote;
            tx.update(alertRef, updatePayload);
            return { alreadyAcked: false };
          }

          // Case 2: same caregiver updating outcome / note only
          if (data.ackBy === uid) {
            const patch: Record<string, unknown> = {};
            if (outcome !== undefined) patch.ackOutcome = outcome;
            if (safeNote !== undefined) patch.ackNote = safeNote;
            if (Object.keys(patch).length > 0) {
              tx.update(alertRef, patch);
            }
            return {
              alreadyAcked: false,
              ackByName: data.ackByName,
              ackAtMs: timestampToMs(data.ackAt),
            };
          }

          // Case 3: already acknowledged by someone else -> append to alsoSeenBy
          const existingSeen = Array.isArray(data.alsoSeenBy) ? data.alsoSeenBy : [];
          const alreadyLogged = existingSeen.some((entry) => entry.uid === uid);
          if (!alreadyLogged && existingSeen.length < 20) {
            tx.update(alertRef, {
              alsoSeenBy: [...existingSeen, { uid, name: safeName, at: Date.now() }],
            });
          }

          return {
            alreadyAcked: true,
            ackByName: data.ackByName,
            ackAtMs: timestampToMs(data.ackAt),
          };
        });
      },
    },

    notes: {
      async create(homeId, note) {
        const firestore = requireDb(db);
        const base = buildNoteCreatePayload(note);
        const write = (data: Record<string, unknown>) =>
          addDoc(collection(firestore, 'homes', homeId, 'notes'), { ...data, serverAt: serverTimestamp() });
        if (hasNewerFields(base) && !noteDetailsRejected) {
          try {
            return (await write(base)).id;
          } catch (err) {
            // Security rules deployed before these fields existed reject them.
            // Keep the timeline working: drop them for the rest of this session.
            if (!isPermissionDenied(err)) throw err;
            noteDetailsRejected = true;
          }
        }
        return (await write(withoutNewerFields(base))).id;
      },
      async extend(homeId, noteId, untilAt, patch = {}) {
        const payload = stripUndefined({
          untilAt,
          summary: patch.summary !== undefined ? patch.summary.slice(0, 500) : undefined,
          concern: patch.concern,
          posture: patch.posture,
          source: patch.source,
          latencyMs:
            patch.latencyMs !== undefined
              ? Math.max(0, Math.min(3_600_000, Math.round(patch.latencyMs)))
              : undefined,
          details: noteDetailsRejected ? undefined : sanitizeNoteDetails(patch.details),
          personId: noteDetailsRejected || !patch.personId ? undefined : patch.personId.slice(0, 128),
          personName: noteDetailsRejected || !patch.personName ? undefined : patch.personName.trim().slice(0, 60),
        });
        const ref = doc(requireDb(db), 'homes', homeId, 'notes', noteId);
        try {
          await updateDoc(ref, payload);
        } catch (err) {
          if (!hasNewerFields(payload) || !isPermissionDenied(err)) throw err;
          noteDetailsRejected = true;
          await updateDoc(ref, withoutNewerFields(payload));
          return;
        }
      },
      watchRange(homeId, fromMs, toMs, cb) {
        if (!db) {
          cb([]);
          return () => {};
        }
        const q = query(
          collection(db, 'homes', homeId, 'notes'),
          where('detectedAt', '>=', fromMs),
          where('detectedAt', '<=', toMs),
          orderBy('detectedAt', 'asc'),
        );
        return onSnapshot(q, (snap) => {
          cb(snap.docs.map((d) => ({ id: d.id, ...(d.data() as NoteDoc) })));
        });
      },
    },

    rollups: {
      async put(homeId, key, rollup) {
        await setDoc(doc(requireDb(db), 'homes', homeId, 'rollups', key), {
          hourStart: rollup.hourStart,
          text: (rollup.text ?? '').slice(0, 200),
          source: rollup.source,
        });
      },
      async list(homeId, fromMs, toMs) {
        const firestore = requireDb(db);
        const constraints = [];
        if (fromMs !== undefined) constraints.push(where('hourStart', '>=', fromMs));
        if (toMs !== undefined) constraints.push(where('hourStart', '<=', toMs));
        constraints.push(orderBy('hourStart', 'asc'));

        const q = query(collection(firestore, 'homes', homeId, 'rollups'), ...constraints);
        const snap = await getDocs(q);
        return snap.docs.map((d) => ({ id: d.id, ...(d.data() as RollupDoc) }));
      },
    },

    commands: {
      async create(homeId, cmd) {
        const firestore = requireDb(db);
        const payload =
          cmd.kind === 'ask'
            ? {
                kind: 'ask',
                from: cmd.from,
                detectedAt: cmd.detectedAt,
                serverAt: serverTimestamp(),
                payload: stripUndefined({
                  question: cmd.payload.question.slice(0, 1000),
                  rangeStart: cmd.payload.rangeStart,
                  rangeEnd: cmd.payload.rangeEnd,
                }),
                status: 'pending',
              }
            : {
                kind: 'privacy',
                from: cmd.from,
                detectedAt: cmd.detectedAt,
                serverAt: serverTimestamp(),
                payload: { minutes: cmd.payload.minutes },
                status: 'pending',
              };

        const refDoc = await addDoc(collection(firestore, 'homes', homeId, 'commands'), payload);
        return refDoc.id;
      },
      watchPending(homeId, cb) {
        if (!db) {
          cb([]);
          return () => {};
        }
        const q = query(
          collection(db, 'homes', homeId, 'commands'),
          where('status', '==', 'pending'),
          orderBy('serverAt', 'asc'),
        );
        return onSnapshot(q, (snap) => {
          cb(snap.docs.map((d) => ({ id: d.id, ...(d.data() as CommandDoc) })));
        });
      },
      async markDone(homeId, id, status) {
        await updateDoc(doc(requireDb(db), 'homes', homeId, 'commands', id), { status });
      },
    },

    answers: {
      async put(homeId, commandId, ans) {
        await setDoc(
          doc(requireDb(db), 'homes', homeId, 'answers', commandId),
          buildAnswerPayload(ans),
        );
      },
      watch(homeId, commandId, cb) {
        if (!db) {
          cb(null);
          return () => {};
        }
        return onSnapshot(doc(db, 'homes', homeId, 'answers', commandId), (snap) => {
          cb(snap.exists() ? (snap.data() as AnswerDoc) : null);
        });
      },
    },

    hubStatus: {
      async beat(homeId, status) {
        await setDoc(doc(requireDb(db), 'homes', homeId, 'hubStatus', 'current'), {
          ...status,
          lastBeatAt: serverTimestamp(),
        });
      },
      watch(homeId, cb) {
        if (!db) {
          cb(null);
          return () => {};
        }
        return onSnapshot(doc(db, 'homes', homeId, 'hubStatus', 'current'), (snap) => {
          cb(snap.exists() ? (snap.data() as HubStatusDoc) : null);
        });
      },
    },

    storage: {
      async uploadAlertImage(homeId, alertId, base64Jpeg) {
        if (!fns) return false;
        try {
          const fn = httpsCallable<
            { homeId: string; alertId: string; imageBase64: string },
            { path: string; bytes: number; hasImage: boolean }
          >(fns, 'uploadAlertImage');
          const res = await fn({ homeId, alertId, imageBase64: base64Jpeg });
          return res.data?.hasImage === true;
        } catch {
          return false;
        }
      },
      async getAlertImageUrl(homeId, alertId) {
        if (!storage) return null;
        try {
          const storageRef = ref(storage, `homes/${homeId}/alerts/${alertId}.jpg`);
          const bytes = await getBytes(storageRef);
          const blob = new Blob([bytes], { type: 'image/jpeg' });
          return URL.createObjectURL(blob);
        } catch {
          return null;
        }
      },
    },

    pairing: {
      async createCode(homeId, role) {
        const fn = httpsCallable<
          { homeId: string; role: 'caregiver' | 'hub' },
          { code: string; expiresAt: number; qr: string }
        >(requireFunctions(fns), 'createPairingCode');
        const res = await fn({ homeId, role });
        return res.data;
      },
      async claimCode(code, deviceName) {
        const fn = httpsCallable<
          { code: string; deviceName?: string },
          { homeId: string; homeName: string; role: Role }
        >(requireFunctions(fns), 'claimPairingCode');
        const res = await fn(deviceName ? { code, deviceName } : { code });
        return res.data;
      },
      async createTelegramLink(homeId, contactId) {
        const fn = httpsCallable<
          { homeId: string; contactId: string },
          { url: string; expiresAt: number }
        >(requireFunctions(fns), 'createTelegramLink');
        const res = await fn({ homeId, contactId });
        return res.data;
      },
      async sendTestAlert(homeId, contactId) {
        const fn = httpsCallable<{ homeId: string; contactId: string }, { ok: boolean }>(
          requireFunctions(fns),
          'sendTestAlert',
        );
        const res = await fn({ homeId, contactId });
        return res.data;
      },
    },
  };
}

export const firestoreRepos: LookoutRepos = createFirestoreRepos();

// ---------- Reactive In-Memory Implementation ----------

export interface MemorySeedInput {
  users?: Record<string, UserDoc>;
  homes?: Record<string, HomeDoc>;
  members?: Record<string, Record<string, MemberDoc>>;
  contacts?: Record<string, Record<string, ContactDoc>>;
  rules?: Record<string, Record<string, RuleDoc>>;
  alerts?: Record<string, Record<string, AlertDoc>>;
  notes?: Record<string, Record<string, NoteDoc>>;
  rollups?: Record<string, Record<string, RollupDoc>>;
  commands?: Record<string, Record<string, CommandDoc>>;
  answers?: Record<string, Record<string, AnswerDoc>>;
  hubStatus?: Record<string, HubStatusDoc>;
}

export interface MemoryLookoutRepos extends LookoutRepos {
  seedRaw(data: MemorySeedInput): void;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function createMemoryRepos(): MemoryLookoutRepos {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}_${seq++}`;

  const users = new Map<string, UserDoc>();
  const homes = new Map<string, HomeDoc>();
  const cameras = new Map<string, CameraConfig[]>();
  const remoteAccess = new Map<string, boolean>();
  const members = new Map<string, Map<string, MemberDoc>>();
  const contacts = new Map<string, Map<string, ContactDoc>>();
  const rules = new Map<string, Map<string, RuleDoc>>();
  const alerts = new Map<string, Map<string, AlertDoc>>();
  const notes = new Map<string, Map<string, NoteDoc>>();
  const rollups = new Map<string, Map<string, RollupDoc>>();
  const commands = new Map<string, Map<string, CommandDoc>>();
  const answers = new Map<string, Map<string, AnswerDoc>>();
  const hubStatuses = new Map<string, HubStatusDoc>();
  const alertImages = new Map<string, string>();
  const pairingCodes = new Map<
    string,
    { homeId: string; role: 'caregiver' | 'hub'; expiresAt: number; used: boolean }
  >();

  const listeners = new Map<string, Set<() => void>>();

  const subMap = <T>(root: Map<string, Map<string, T>>, homeId: string): Map<string, T> => {
    let m = root.get(homeId);
    if (!m) {
      m = new Map<string, T>();
      root.set(homeId, m);
    }
    return m;
  };

  const subscribe = (channel: string, fn: () => void): Unsubscribe => {
    let set = listeners.get(channel);
    if (!set) {
      set = new Set();
      listeners.set(channel, set);
    }
    set.add(fn);
    fn();
    return () => {
      set?.delete(fn);
    };
  };

  const emit = (channel: string) => {
    const set = listeners.get(channel);
    if (!set) return;
    for (const fn of [...set]) {
      fn();
    }
  };

  const repos: MemoryLookoutRepos = {
    cameras: {
      async list(homeId) {
        return clone(cameras.get(homeId) ?? []);
      },
      async replace(homeId, entries) {
        cameras.set(homeId, normalizeCameras(entries));
      },
      async setState() {
        // Local demo status is held by the running Hub.
      },
      watchRemoteAccess(homeId, cb) {
        return subscribe(`cameraAccess:${homeId}`, () => cb(remoteAccess.get(homeId) === true));
      },
      async setRemoteAccess(homeId, enabled) {
        remoteAccess.set(homeId, enabled);
        emit(`cameraAccess:${homeId}`);
      },
    },
    seedRaw(data) {
      if (data.users) {
        for (const [uid, docData] of Object.entries(data.users)) {
          users.set(uid, clone(docData));
        }
      }
      if (data.homes) {
        for (const [homeId, docData] of Object.entries(data.homes)) {
          homes.set(homeId, clone(docData));
          emit(`home:${homeId}`);
        }
      }
      if (data.members) {
        for (const [homeId, entries] of Object.entries(data.members)) {
          const map = subMap(members, homeId);
          for (const [id, v] of Object.entries(entries)) map.set(id, clone(v));
          emit(`members:${homeId}`);
        }
      }
      if (data.contacts) {
        for (const [homeId, entries] of Object.entries(data.contacts)) {
          const map = subMap(contacts, homeId);
          for (const [id, v] of Object.entries(entries)) map.set(id, clone(v));
          emit(`contacts:${homeId}`);
        }
      }
      if (data.rules) {
        for (const [homeId, entries] of Object.entries(data.rules)) {
          const map = subMap(rules, homeId);
          for (const [id, v] of Object.entries(entries)) map.set(id, clone(v));
          emit(`rules:${homeId}`);
        }
      }
      if (data.alerts) {
        for (const [homeId, entries] of Object.entries(data.alerts)) {
          const map = subMap(alerts, homeId);
          for (const [id, v] of Object.entries(entries)) map.set(id, clone(v));
          emit(`alerts:${homeId}`);
        }
      }
      if (data.notes) {
        for (const [homeId, entries] of Object.entries(data.notes)) {
          const map = subMap(notes, homeId);
          for (const [id, v] of Object.entries(entries)) map.set(id, clone(v));
          emit(`notes:${homeId}`);
        }
      }
      if (data.rollups) {
        for (const [homeId, entries] of Object.entries(data.rollups)) {
          const map = subMap(rollups, homeId);
          for (const [id, v] of Object.entries(entries)) map.set(id, clone(v));
        }
      }
      if (data.commands) {
        for (const [homeId, entries] of Object.entries(data.commands)) {
          const map = subMap(commands, homeId);
          for (const [id, v] of Object.entries(entries)) map.set(id, clone(v));
          emit(`commands:${homeId}`);
        }
      }
      if (data.answers) {
        for (const [homeId, entries] of Object.entries(data.answers)) {
          const map = subMap(answers, homeId);
          for (const [id, v] of Object.entries(entries)) {
            map.set(id, clone(v));
            emit(`answer:${homeId}:${id}`);
          }
        }
      }
      if (data.hubStatus) {
        for (const [homeId, v] of Object.entries(data.hubStatus)) {
          hubStatuses.set(homeId, clone(v));
          emit(`hubStatus:${homeId}`);
        }
      }
    },

    homes: {
      async get(homeId) {
        const h = homes.get(homeId);
        return h ? { id: homeId, ...clone(h) } : null;
      },
      watch(homeId, cb) {
        return subscribe(`home:${homeId}`, () => {
          const h = homes.get(homeId);
          cb(h ? { id: homeId, ...clone(h) } : null);
        });
      },
      async create(input) {
        const homeId = nextId('home');
        const nowTs = msToTimestamp(Date.now());
        homes.set(homeId, {
          name: input.name,
          timezone: input.timezone,
          ownerUid: 'local-owner',
          demo: false,
          createdAt: nowTs,
          settings: {
            cloudFramesAllowed: input.settings?.cloudFramesAllowed ?? true,
            alertImagesEnabled: input.settings?.alertImagesEnabled ?? false,
            strictLocal: input.settings?.strictLocal ?? false,
          },
          privacyUntil: null,
          zones: [],
          ...(input.consentConfirmed ? { consentConfirmedAt: nowTs } : {}),
        });
        emit(`home:${homeId}`);
        return { homeId };
      },
      async createDemo(input = {}) {
        const homeId = nextId('demo');
        const nowTs = msToTimestamp(Date.now());
        homes.set(homeId, {
          name: input.name ?? "Mum's flat (Demo)",
          timezone: input.timezone ?? 'Asia/Kolkata',
          ownerUid: 'local-demo-visitor',
          demo: true,
          createdAt: nowTs,
          settings: {
            cloudFramesAllowed: true,
            alertImagesEnabled: false,
            strictLocal: false,
          },
          privacyUntil: null,
          zones: [],
        });
        emit(`home:${homeId}`);
        return { homeId };
      },
      async updateSettings(homeId, settings) {
        const h = homes.get(homeId);
        if (!h) throw new Error(`Home ${homeId} not found.`);
        h.settings = { ...h.settings, ...settings };
        emit(`home:${homeId}`);
      },
      async updateZones(homeId, zones) {
        const h = homes.get(homeId);
        if (!h) throw new Error(`Home ${homeId} not found.`);
        h.zones = clone(zones);
        emit(`home:${homeId}`);
      },
      async updateMeta(homeId, patch) {
        const h = homes.get(homeId);
        if (!h) throw new Error(`Home ${homeId} not found.`);
        if (patch.name !== undefined) h.name = patch.name;
        if (patch.timezone !== undefined) h.timezone = patch.timezone;
        if (patch.consentConfirmedAt !== undefined) {
          h.consentConfirmedAt = clone(patch.consentConfirmedAt);
        }
        emit(`home:${homeId}`);
      },
      async setPrivacyUntil(homeId, untilMs) {
        const h = homes.get(homeId);
        if (!h) throw new Error(`Home ${homeId} not found.`);
        h.privacyUntil = untilMs === null ? null : msToTimestamp(untilMs);
        emit(`home:${homeId}`);
      },
      async deleteHome(homeId) {
        homes.delete(homeId);
        members.delete(homeId);
        contacts.delete(homeId);
        rules.delete(homeId);
        alerts.delete(homeId);
        notes.delete(homeId);
        rollups.delete(homeId);
        commands.delete(homeId);
        answers.delete(homeId);
        hubStatuses.delete(homeId);
        emit(`home:${homeId}`);
      },
    },

    users: {
      async get(uid) {
        const u = users.get(uid);
        return u ? { id: uid, ...clone(u) } : null;
      },
      async ensureProfile(uid, displayName) {
        const existing = users.get(uid);
        const safeName = (displayName || 'Caregiver').slice(0, 100);
        if (!existing) {
          users.set(uid, {
            displayName: safeName,
            homes: [],
            createdAt: msToTimestamp(Date.now()),
          });
        } else {
          existing.displayName = safeName;
        }
      },
    },

    members: {
      async list(homeId) {
        return [...subMap(members, homeId).entries()].map(([id, m]) => ({ id, ...clone(m) }));
      },
      watch(homeId, cb) {
        return subscribe(`members:${homeId}`, () => {
          cb([...subMap(members, homeId).entries()].map(([id, m]) => ({ id, ...clone(m) })));
        });
      },
      async addFcmToken(homeId, uid, token) {
        const m = subMap(members, homeId).get(uid);
        if (!m || !token) return;
        if (!m.fcmTokens.includes(token)) {
          m.fcmTokens.push(token);
          emit(`members:${homeId}`);
        }
      },
      async removeMember(homeId, uid) {
        subMap(members, homeId).delete(uid);
        emit(`members:${homeId}`);
      },
    },

    contacts: {
      watch(homeId, cb) {
        return subscribe(`contacts:${homeId}`, () => {
          cb([...subMap(contacts, homeId).entries()].map(([id, c]) => ({ id, ...clone(c) })));
        });
      },
      async upsert(homeId, contactId, data) {
        const id = contactId ?? nextId('contact');
        subMap(contacts, homeId).set(id, clone(data));
        emit(`contacts:${homeId}`);
        return id;
      },
      async remove(homeId, contactId) {
        subMap(contacts, homeId).delete(contactId);
        emit(`contacts:${homeId}`);
      },
    },

    rules: {
      watch(homeId, cb) {
        return subscribe(`rules:${homeId}`, () => {
          cb([...subMap(rules, homeId).values()].map((r) => clone(r)));
        });
      },
      async upsert(homeId, rule) {
        const id = rule.id || nextId('rule');
        subMap(rules, homeId).set(id, clone({ ...rule, id }));
        emit(`rules:${homeId}`);
        return id;
      },
      async remove(homeId, ruleId) {
        subMap(rules, homeId).delete(ruleId);
        emit(`rules:${homeId}`);
      },
    },

    alerts: {
      async create(homeId, alert, alertId) {
        const id = alertId ?? nextId('alert');
        const payload = {
          ...buildAlertCreatePayload(alert),
          serverAt: msToTimestamp(Date.now()),
        } as unknown as AlertDoc;
        subMap(alerts, homeId).set(id, clone(payload));
        emit(`alerts:${homeId}`);
        return id;
      },
      async update(homeId, alertId, patch) {
        const existing = subMap(alerts, homeId).get(alertId);
        if (!existing) throw new Error(`Alert ${alertId} not found.`);
        const clean = buildAlertUpdatePayload(patch);
        Object.assign(existing, clone(clean));
        emit(`alerts:${homeId}`);
      },
      watch(homeId, cb, limitCount = 50) {
        return subscribe(`alerts:${homeId}`, () => {
          const list = [...subMap(alerts, homeId).entries()]
            .map(([id, a]) => ({ id, ...clone(a) }))
            .sort((a, b) => {
              const aMs = timestampToMs(a.serverAt) ?? a.detectedAt;
              const bMs = timestampToMs(b.serverAt) ?? b.detectedAt;
              return bMs - aMs;
            })
            .slice(0, limitCount);
          cb(list);
        });
      },
      async get(homeId, alertId) {
        const a = subMap(alerts, homeId).get(alertId);
        return a ? { id: alertId, ...clone(a) } : null;
      },
      async acknowledge(homeId, alertId, uid, name, outcome, note) {
        const existing = subMap(alerts, homeId).get(alertId);
        if (!existing) {
          throw new Error(`Alert ${alertId} not found.`);
        }
        const safeName = (name || 'Caregiver').slice(0, 100);
        const safeNote = note !== undefined ? note.slice(0, 280) : undefined;

        if (!existing.ackBy) {
          existing.status = 'acknowledged';
          existing.ackBy = uid;
          existing.ackByName = safeName;
          existing.ackAt = msToTimestamp(Date.now());
          if (outcome !== undefined) existing.ackOutcome = outcome;
          if (safeNote !== undefined) existing.ackNote = safeNote;
          emit(`alerts:${homeId}`);
          return { alreadyAcked: false };
        }

        if (existing.ackBy === uid) {
          if (outcome !== undefined) existing.ackOutcome = outcome;
          if (safeNote !== undefined) existing.ackNote = safeNote;
          emit(`alerts:${homeId}`);
          return {
            alreadyAcked: false,
            ackByName: existing.ackByName,
            ackAtMs: timestampToMs(existing.ackAt),
          };
        }

        const seen = existing.alsoSeenBy ?? [];
        if (!seen.some((e) => e.uid === uid) && seen.length < 20) {
          existing.alsoSeenBy = [...seen, { uid, name: safeName, at: Date.now() }];
          emit(`alerts:${homeId}`);
        }
        return {
          alreadyAcked: true,
          ackByName: existing.ackByName,
          ackAtMs: timestampToMs(existing.ackAt),
        };
      },
    },

    notes: {
      async create(homeId, note) {
        const id = nextId('note');
        const payload = {
          ...buildNoteCreatePayload(note),
          serverAt: msToTimestamp(Date.now()),
        } as unknown as NoteDoc;
        subMap(notes, homeId).set(id, clone(payload));
        emit(`notes:${homeId}`);
        return id;
      },
      async extend(homeId, noteId, untilAt, patch = {}) {
        const existing = subMap(notes, homeId).get(noteId);
        if (!existing) throw new Error(`Note ${noteId} not found.`);
        existing.untilAt = Math.max(existing.detectedAt, untilAt);
        if (patch.summary !== undefined) existing.summary = patch.summary.slice(0, 500);
        if (patch.concern !== undefined) existing.concern = patch.concern;
        if (patch.posture !== undefined) existing.posture = patch.posture;
        if (patch.source !== undefined) existing.source = patch.source;
        if (patch.latencyMs !== undefined) existing.latencyMs = patch.latencyMs;
        const details = sanitizeNoteDetails(patch.details);
        if (details) existing.details = details;
        if (patch.personId) existing.personId = patch.personId;
        if (patch.personName) existing.personName = patch.personName;
        emit(`notes:${homeId}`);
      },
      watchRange(homeId, fromMs, toMs, cb) {
        return subscribe(`notes:${homeId}`, () => {
          const list = [...subMap(notes, homeId).entries()]
            .filter(([, n]) => n.detectedAt >= fromMs && n.detectedAt <= toMs)
            .map(([id, n]) => ({ id, ...clone(n) }))
            .sort((a, b) => a.detectedAt - b.detectedAt);
          cb(list);
        });
      },
    },

    rollups: {
      async put(homeId, key, rollup) {
        subMap(rollups, homeId).set(key, {
          hourStart: rollup.hourStart,
          text: (rollup.text ?? '').slice(0, 200),
          source: rollup.source,
        });
      },
      async list(homeId, fromMs, toMs) {
        return [...subMap(rollups, homeId).entries()]
          .filter(([, r]) => {
            if (fromMs !== undefined && r.hourStart < fromMs) return false;
            if (toMs !== undefined && r.hourStart > toMs) return false;
            return true;
          })
          .map(([id, r]) => ({ id, ...clone(r) }))
          .sort((a, b) => a.hourStart - b.hourStart);
      },
    },

    commands: {
      async create(homeId, cmd) {
        const id = nextId('cmd');
        const full = {
          ...clone(cmd),
          status: 'pending',
          serverAt: msToTimestamp(Date.now()),
        } as CommandDoc;
        subMap(commands, homeId).set(id, full);
        emit(`commands:${homeId}`);
        return id;
      },
      watchPending(homeId, cb) {
        return subscribe(`commands:${homeId}`, () => {
          const list = [...subMap(commands, homeId).entries()]
            .filter(([, c]) => c.status === 'pending')
            .map(([id, c]) => ({ id, ...clone(c) }))
            .sort((a, b) => {
              const aMs = timestampToMs(a.serverAt) ?? a.detectedAt;
              const bMs = timestampToMs(b.serverAt) ?? b.detectedAt;
              return aMs - bMs;
            });
          cb(list);
        });
      },
      async markDone(homeId, id, status) {
        const cmd = subMap(commands, homeId).get(id);
        if (!cmd) return;
        cmd.status = status;
        emit(`commands:${homeId}`);
      },
    },

    answers: {
      async put(homeId, commandId, ans) {
        subMap(answers, homeId).set(commandId, clone(buildAnswerPayload(ans)));
        emit(`answer:${homeId}:${commandId}`);
      },
      watch(homeId, commandId, cb) {
        return subscribe(`answer:${homeId}:${commandId}`, () => {
          const a = subMap(answers, homeId).get(commandId);
          cb(a ? clone(a) : null);
        });
      },
    },

    hubStatus: {
      async beat(homeId, status) {
        hubStatuses.set(homeId, {
          ...clone(status),
          lastBeatAt: msToTimestamp(Date.now()),
        });
        emit(`hubStatus:${homeId}`);
      },
      watch(homeId, cb) {
        return subscribe(`hubStatus:${homeId}`, () => {
          const s = hubStatuses.get(homeId);
          cb(s ? clone(s) : null);
        });
      },
    },

    storage: {
      async uploadAlertImage(homeId, alertId, base64Jpeg) {
        if (!base64Jpeg) return false;
        alertImages.set(`${homeId}/${alertId}`, base64Jpeg);
        const existing = subMap(alerts, homeId).get(alertId);
        if (existing) {
          existing.hasImage = true;
          emit(`alerts:${homeId}`);
        }
        return true;
      },
      async getAlertImageUrl(homeId, alertId) {
        const b64 = alertImages.get(`${homeId}/${alertId}`);
        if (!b64) return null;
        return b64.startsWith('data:') ? b64 : `data:image/jpeg;base64,${b64}`;
      },
    },

    pairing: {
      async createCode(homeId, role) {
        const code = String(Math.floor(100000 + Math.random() * 900000));
        const expiresAt = Date.now() + 15 * 60_000;
        pairingCodes.set(code, { homeId, role, expiresAt, used: false });
        return { code, expiresAt, qr: `fsm://pair?code=${code}` };
      },
      async claimCode(code) {
        const rec = pairingCodes.get(code);
        if (!rec) throw new Error('not-found');
        if (rec.used) throw new Error('already-exists');
        if (Date.now() > rec.expiresAt) throw new Error('deadline-exceeded');
        rec.used = true;
        const home = homes.get(rec.homeId);
        return {
          homeId: rec.homeId,
          homeName: home?.name ?? 'Home',
          role: rec.role,
        };
      },
      async createTelegramLink(homeId, contactId) {
        const token = `${homeId}_${contactId}_${Date.now()}`;
        return {
          url: `https://t.me/LookoutSafetyBot?start=${token}`,
          expiresAt: Date.now() + 15 * 60_000,
        };
      },
      async sendTestAlert() {
        return { ok: true };
      },
    },
  };

  return repos;
}
