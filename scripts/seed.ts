/**
 * Dev & mobile teammate seed CLI for Lookout (CONTRACT.md §12).
 *
 * Usage:
 *   npm run seed -- --home dev --uid <caregiverUid>
 *   npm run seed -- --home dev --uid <caregiverUid> --emulator
 *   npm run seed -- --home dev --dry-run
 *
 * Behavior:
 *  - When `FIRESTORE_EMULATOR_HOST` is set (or `--emulator` is passed), writes
 *    directly to the local Firestore Emulator REST API with admin owner token
 *    (bypasses client security rules cleanly with zero extra credentials).
 *  - Otherwise uses `firebase-admin` (resolved from root or `functions/node_modules`)
 *    with Application Default Credentials / `GOOGLE_APPLICATION_CREDENTIALS`.
 *  - Seeds `homes/{homeId}`, owner + optional caregiver member (`--uid`),
 *    `users/{uid}.homes`, zones, built-in + custom rules, 44 notes, hourly rollups,
 *    3 alerts (open, acknowledged, auto_resolved), and `hubStatus/current`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createDemoSeedData } from '../src/demo/seed.ts';

interface CliArgs {
  homeId: string;
  caregiverUid?: string;
  ownerUid: string;
  tz: string;
  simulatedDay?: string;
  projectId: string;
  emulator: boolean;
  dryRun: boolean;
}

function readDefaultProjectId(): string {
  try {
    const rcPath = path.resolve(process.cwd(), '.firebaserc');
    if (existsSync(rcPath)) {
      const parsed = JSON.parse(readFileSync(rcPath, 'utf8')) as {
        projects?: { default?: string };
      };
      if (parsed.projects?.default) return parsed.projects.default;
    }
  } catch {
    // ignore
  }
  return process.env.GCLOUD_PROJECT || process.env.VITE_FIREBASE_PROJECT_ID || 'demo-lookout';
}

function parseArgs(argv: string[]): CliArgs {
  const getFlag = (name: string): string | undefined => {
    const idx = argv.indexOf(name);
    if (idx !== -1 && idx + 1 < argv.length) {
      return argv[idx + 1];
    }
    const eq = argv.find((a) => a.startsWith(`${name}=`));
    return eq ? eq.slice(name.length + 1) : undefined;
  };

  return {
    homeId: getFlag('--home') ?? 'dev',
    caregiverUid: getFlag('--uid'),
    ownerUid: getFlag('--owner') ?? 'seed-owner',
    tz: getFlag('--tz') ?? 'Asia/Kolkata',
    simulatedDay: getFlag('--day'),
    projectId: getFlag('--project') ?? readDefaultProjectId(),
    emulator: argv.includes('--emulator') || Boolean(process.env.FIRESTORE_EMULATOR_HOST),
    dryRun: argv.includes('--dry-run'),
  };
}

// ---------- Firestore REST Encoder (for Emulator mode) ----------

type FsValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { stringValue: string }
  | { timestampValue: string }
  | { arrayValue: { values?: FsValue[] } }
  | { mapValue: { fields?: Record<string, FsValue> } };

function isContractTimestamp(val: unknown): val is { seconds: number; nanoseconds: number } {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const keys = Object.keys(val);
  return (
    keys.length === 2 &&
    keys.includes('seconds') &&
    keys.includes('nanoseconds') &&
    typeof (val as { seconds: unknown }).seconds === 'number' &&
    typeof (val as { nanoseconds: unknown }).nanoseconds === 'number'
  );
}

function toFsValue(val: unknown): FsValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (isContractTimestamp(val)) {
    const iso = new Date(val.seconds * 1000 + Math.floor(val.nanoseconds / 1_000_000)).toISOString();
    return { timestampValue: iso };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFsValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FsValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFsValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFsDoc(obj: Record<string, unknown>): { fields: Record<string, FsValue> } {
  const fields: Record<string, FsValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFsValue(v);
    }
  }
  return { fields };
}

async function putEmulatorDoc(
  emulatorHost: string,
  projectId: string,
  docPath: string,
  data: Record<string, unknown>,
): Promise<void> {
  const url = `http://${emulatorHost}/v1/projects/${projectId}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer owner',
    },
    body: JSON.stringify(toFsDoc(data)),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Emulator write failed for ${docPath} (${res.status}): ${body}`);
  }
}

async function seedViaEmulator(args: CliArgs): Promise<void> {
  const host = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
  const seed = createDemoSeedData({
    ownerUid: args.ownerUid,
    tz: args.tz,
    simulatedDay: args.simulatedDay,
    homeName: `Dev Home (${args.homeId})`,
    demo: false,
  });

  const nowTs = { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 };
  const put = (docPath: string, data: Record<string, unknown>) =>
    putEmulatorDoc(host, args.projectId, docPath, data);

  await put(`homes/${args.homeId}`, seed.home as unknown as Record<string, unknown>);
  await put(`homes/${args.homeId}/members/${args.ownerUid}`, {
    role: 'owner',
    displayName: 'Dev Owner',
    fcmTokens: [],
    joinedAt: nowTs,
  });
  await put(`users/${args.ownerUid}`, {
    displayName: 'Dev Owner',
    homes: [args.homeId],
    createdAt: nowTs,
  });

  if (args.caregiverUid && args.caregiverUid !== args.ownerUid) {
    await put(`homes/${args.homeId}/members/${args.caregiverUid}`, {
      role: 'caregiver',
      displayName: 'Priya',
      fcmTokens: [],
      joinedAt: nowTs,
    });
    await put(`users/${args.caregiverUid}`, {
      displayName: 'Priya',
      homes: [args.homeId],
      createdAt: nowTs,
    });
  }

  for (const rule of seed.rules) {
    await put(`homes/${args.homeId}/rules/${rule.id}`, rule as unknown as Record<string, unknown>);
  }

  for (let i = 0; i < seed.notes.length; i++) {
    const note = seed.notes[i]!;
    await put(
      `homes/${args.homeId}/notes/seed-note-${String(i + 1).padStart(3, '0')}`,
      note as unknown as Record<string, unknown>,
    );
  }

  for (const { key, doc } of seed.rollups) {
    await put(`homes/${args.homeId}/rollups/${key}`, doc as unknown as Record<string, unknown>);
  }

  for (const item of seed.alerts) {
    await put(`homes/${args.homeId}/alerts/${item.id}`, item.doc as unknown as Record<string, unknown>);
  }

  await put(`homes/${args.homeId}/hubStatus/current`, {
    ...seed.hubStatus,
    lastBeatAt: nowTs,
  });

  console.log(
    `[seed] Seeded emulator (${host}) project=${args.projectId} home=${args.homeId}: ` +
      `${seed.zones.length} zones, ${seed.rules.length} rules, ${seed.notes.length} notes, ` +
      `${seed.rollups.length} rollups, ${seed.alerts.length} alerts` +
      (args.caregiverUid ? `, caregiver=${args.caregiverUid}` : ''),
  );
}

// ---------- Firebase Admin SDK Seeding ----------

interface AdminModule {
  apps: unknown[];
  initializeApp(opts?: Record<string, unknown>): unknown;
  firestore: {
    (): {
      doc(p: string): { set(data: Record<string, unknown>, opts?: { merge?: boolean }): Promise<unknown> };
    };
    Timestamp: {
      fromMillis(ms: number): unknown;
      now(): unknown;
    };
    FieldValue: {
      arrayUnion(...elements: unknown[]): unknown;
    };
  };
}

function loadFirebaseAdmin(): AdminModule | null {
  const req = createRequire(import.meta.url);
  const candidates = [
    'firebase-admin',
    path.resolve(process.cwd(), 'functions', 'node_modules', 'firebase-admin'),
  ];
  for (const modPath of candidates) {
    try {
      return req(modPath) as AdminModule;
    } catch {
      // try next
    }
  }
  return null;
}

function convertTimestampsForAdmin(
  value: unknown,
  TimestampCtor: AdminModule['firestore']['Timestamp'],
): unknown {
  if (value === null || value === undefined) return value;
  if (isContractTimestamp(value)) {
    return TimestampCtor.fromMillis(value.seconds * 1000 + Math.floor(value.nanoseconds / 1_000_000));
  }
  if (Array.isArray(value)) {
    return value.map((item) => convertTimestampsForAdmin(item, TimestampCtor));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = convertTimestampsForAdmin(v, TimestampCtor);
      }
    }
    return out;
  }
  return value;
}

async function seedViaAdmin(args: CliArgs): Promise<void> {
  const admin = loadFirebaseAdmin();
  if (!admin) {
    throw new Error(
      'firebase-admin is not installed in root or functions/node_modules. ' +
        'Run with --emulator (or set FIRESTORE_EMULATOR_HOST=127.0.0.1:8080) or install firebase-admin.',
    );
  }

  if (admin.apps.length === 0) {
    admin.initializeApp({ projectId: args.projectId });
  }
  const db = admin.firestore();
  const Ts = admin.firestore.Timestamp;
  const FV = admin.firestore.FieldValue;

  const seed = createDemoSeedData({
    ownerUid: args.ownerUid,
    tz: args.tz,
    simulatedDay: args.simulatedDay,
    homeName: `Dev Home (${args.homeId})`,
    demo: false,
  });

  const conv = (obj: unknown) =>
    convertTimestampsForAdmin(obj, Ts) as Record<string, unknown>;

  await db.doc(`homes/${args.homeId}`).set(conv(seed.home));
  await db.doc(`homes/${args.homeId}/members/${args.ownerUid}`).set({
    role: 'owner',
    displayName: 'Dev Owner',
    fcmTokens: [],
    joinedAt: Ts.now(),
  });
  await db.doc(`users/${args.ownerUid}`).set(
    {
      displayName: 'Dev Owner',
      homes: FV.arrayUnion(args.homeId),
      createdAt: Ts.now(),
    },
    { merge: true },
  );

  if (args.caregiverUid && args.caregiverUid !== args.ownerUid) {
    await db.doc(`homes/${args.homeId}/members/${args.caregiverUid}`).set({
      role: 'caregiver',
      displayName: 'Priya',
      fcmTokens: [],
      joinedAt: Ts.now(),
    });
    await db.doc(`users/${args.caregiverUid}`).set(
      {
        displayName: 'Priya',
        homes: FV.arrayUnion(args.homeId),
        createdAt: Ts.now(),
      },
      { merge: true },
    );
  }

  for (const rule of seed.rules) {
    await db.doc(`homes/${args.homeId}/rules/${rule.id}`).set(conv(rule));
  }
  for (let i = 0; i < seed.notes.length; i++) {
    await db
      .doc(`homes/${args.homeId}/notes/seed-note-${String(i + 1).padStart(3, '0')}`)
      .set(conv(seed.notes[i]!));
  }
  for (const { key, doc } of seed.rollups) {
    await db.doc(`homes/${args.homeId}/rollups/${key}`).set(conv(doc));
  }
  for (const item of seed.alerts) {
    await db.doc(`homes/${args.homeId}/alerts/${item.id}`).set(conv(item.doc));
  }
  await db.doc(`homes/${args.homeId}/hubStatus/current`).set({
    ...seed.hubStatus,
    lastBeatAt: Ts.now(),
  });

  console.log(
    `[seed] Seeded Firebase Admin project=${args.projectId} home=${args.homeId}: ` +
      `${seed.zones.length} zones, ${seed.rules.length} rules, ${seed.notes.length} notes, ` +
      `${seed.rollups.length} rollups, ${seed.alerts.length} alerts` +
      (args.caregiverUid ? `, caregiver=${args.caregiverUid}` : ''),
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.dryRun) {
    const seed = createDemoSeedData({
      ownerUid: args.ownerUid,
      tz: args.tz,
      simulatedDay: args.simulatedDay,
      homeName: `Dev Home (${args.homeId})`,
      demo: false,
    });
    console.log(
      JSON.stringify(
        {
          mode: 'dry-run',
          projectId: args.projectId,
          homeId: args.homeId,
          caregiverUid: args.caregiverUid ?? null,
          zones: seed.zones.length,
          rules: seed.rules.length,
          notes: seed.notes.length,
          rollups: seed.rollups.length,
          alerts: seed.alerts.map((a) => ({ id: a.id, status: a.doc.status })),
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.emulator) {
    await seedViaEmulator(args);
  } else {
    await seedViaAdmin(args);
  }
}

main().catch((err) => {
  console.error('[seed] Failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
