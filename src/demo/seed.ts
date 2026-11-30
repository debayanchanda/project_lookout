/**
 * Guided demo & dev home seed data generator for Lookout (§17.2, CONTRACT §12).
 *
 * Generates a full simulated day (07:10–19:30) with:
 *  - 5 zones: kitchen, sofa, bed, doorway, hallway (exit)
 *  - Built-in safety rules + 1 custom overnight doorway rule
 *  - 44 kind, realistic activity notes (including morning tea, reading,
 *    lunch prep, "eating at the table" 12:35–12:58 in kitchen,
 *    "taking a nap" 14:10–15:00 in sofa, afternoon stretch,
 *    "No one in view" 16:20–16:55)
 *  - 13 hourly rollups (`yyyymmddHH`)
 *  - 3 alerts covering all 3 key statuses: open, acknowledged (Priya / real),
 *    and auto_resolved ("Got up at 11:18")
 */
import type {
  AckOutcome,
  AlertDoc,
  Concern,
  HomeDoc,
  HubStatusDoc,
  InferenceRoute,
  NoteDoc,
  Posture,
  RollupDoc,
  Zone,
} from '@contract/types';
import type { RuleDoc } from '@/types/app';
import { LOCAL_DEMO_UID, signInDemo } from '@/data/auth';
import { firebaseConfigured } from '@/data/firebase';
import {
  createMemoryRepos,
  msToTimestamp,
  type LookoutRepos,
} from '@/data/repos';
import { BUILT_IN_RULES } from '@/rules/engine';
import { ALL_DAYS } from '@/rules/schedule';
import {
  formatRollupKey,
  getHomeDateParts,
  homeWallClockToEpochMs,
} from '@/timeline/timeParse';

export const DEMO_SESSION_KEY = 'lookout_observed_home_v2_id';

export interface DemoSeedOptions {
  simulatedDay?: string; // YYYY-MM-DD
  tz?: string;
  ownerUid: string;
  homeName?: string;
  demo?: boolean;
}

/** Empty runtime session. Synthetic history is reserved for explicit dev fixtures. */
export function createEmptySessionData(opts: DemoSeedOptions): DemoSeedData {
  const tz = opts.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const now = Date.now();
  return {
    tz, simulatedDay: parseSimulatedDay(opts.simulatedDay, tz).label,
    home: {name: opts.homeName ?? 'My home', timezone: tz, ownerUid: opts.ownerUid,
      demo: opts.demo ?? true, createdAt: msToTimestamp(now), privacyUntil: null, zones: [],
      settings: {cloudFramesAllowed: false, alertImagesEnabled: false, strictLocal: true}},
    zones: [], rules: BUILT_IN_RULES.map(r=>({...r})), notes: [], rollups: [], alerts: [],
    hubStatus: {hubId:'not-connected',state:'offline',camera:'offline',ai:{text:'unavailable',image:'unavailable'},fps:0,version:'0.1.0'},
  };
}

export interface DemoAlertSeed {
  id: string;
  doc: AlertDoc;
  createInput: Omit<AlertDoc, 'serverAt'>;
  ack?: { uid: string; name: string; outcome: AckOutcome; note?: string };
  resolve?: { status: 'auto_resolved' | 'resolved'; resolvedAt: number; resolvedReason: string };
}

export interface DemoSeedData {
  tz: string;
  simulatedDay: string;
  home: HomeDoc;
  zones: Zone[];
  rules: RuleDoc[];
  notes: NoteDoc[];
  rollups: Array<{ key: string; doc: RollupDoc }>;
  alerts: DemoAlertSeed[];
  hubStatus: Omit<HubStatusDoc, 'lastBeatAt'>;
}

interface RawNoteSpec {
  startH: number;
  startM: number;
  endH: number;
  endM: number;
  zone?: string;
  activity: string;
  posture: Posture;
  concern?: Concern;
  summary: string;
  source?: InferenceRoute;
}

const DEMO_ZONES: Zone[] = [
  {
    id: 'zone-kitchen',
    name: 'kitchen',
    type: 'normal',
    points: [
      [0.04, 0.44],
      [0.72, 0.44],
      [0.72, 0.96],
      [0.04, 0.96],
    ],
  },
  {
    id: 'zone-sofa',
    name: 'sofa',
    type: 'sofa',
    points: [
      [0.75, 0.46],
      [0.99, 0.46],
      [0.99, 0.76],
      [0.75, 0.76],
    ],
  },
  {
    id: 'zone-bed',
    name: 'bed',
    type: 'bed',
    points: [
      [0.82, 0.78],
      [0.99, 0.78],
      [0.99, 0.98],
      [0.82, 0.98],
    ],
  },
  {
    id: 'zone-doorway',
    name: 'doorway',
    type: 'normal',
    points: [
      [0.67, 0.16],
      [0.75, 0.16],
      [0.75, 0.56],
      [0.67, 0.56],
    ],
  },
  {
    id: 'zone-hallway',
    name: 'hallway',
    type: 'exit',
    points: [
      [0.55, 0.16],
      [0.66, 0.16],
      [0.66, 0.50],
      [0.55, 0.50],
    ],
  },
];

const RAW_DAY_NOTES: RawNoteSpec[] = [
  // 07:00 hour
  { startH: 7, startM: 10, endH: 7, endM: 16, zone: 'bed', activity: 'sitting up on bed', posture: 'sitting', summary: 'Sat up slowly on the side of the bed.' },
  { startH: 7, startM: 18, endH: 7, endM: 25, zone: 'hallway', activity: 'walking to kitchen', posture: 'walking', summary: 'Walked steadily down the hallway toward the kitchen.' },
  { startH: 7, startM: 26, endH: 7, endM: 42, zone: 'kitchen', activity: 'making morning tea', posture: 'standing', summary: 'Prepared morning tea at the kitchen counter.' },
  { startH: 7, startM: 44, endH: 7, endM: 58, zone: 'sofa', activity: 'drinking morning tea', posture: 'sitting', summary: 'Sat on the sofa enjoying a cup of morning tea.' },
  // 08:00 hour
  { startH: 8, startM: 2, endH: 8, endM: 18, zone: 'kitchen', activity: 'preparing breakfast', posture: 'standing', summary: 'Prepared a light breakfast at the kitchen counter.' },
  { startH: 8, startM: 20, endH: 8, endM: 42, zone: 'kitchen', activity: 'eating breakfast at table', posture: 'sitting', summary: 'Ate breakfast calmly at the kitchen table.' },
  { startH: 8, startM: 44, endH: 8, endM: 54, zone: 'kitchen', activity: 'rinsing breakfast dishes', posture: 'standing', summary: 'Cleared the table and rinsed dishes at the sink.' },
  // 09:00 hour
  { startH: 9, startM: 0, endH: 9, endM: 12, zone: 'doorway', activity: 'collecting the newspaper', posture: 'standing', summary: 'Stepped briefly to the doorway to pick up the paper.' },
  { startH: 9, startM: 15, endH: 9, endM: 45, zone: 'sofa', activity: 'reading the morning paper', posture: 'sitting', summary: 'Sat comfortably on the sofa reading the morning newspaper.' },
  { startH: 9, startM: 48, endH: 9, endM: 58, zone: 'hallway', activity: 'gentle morning walk', posture: 'walking', summary: 'Walked lightly around the living room and hallway.' },
  // 10:00 hour
  { startH: 10, startM: 2, endH: 10, endM: 15, zone: 'kitchen', activity: 'pouring a glass of water', posture: 'standing', summary: 'Filled a glass of water in the kitchen.' },
  { startH: 10, startM: 18, endH: 10, endM: 36, zone: 'sofa', activity: 'chatting on the phone', posture: 'sitting', summary: 'Sat on the sofa holding a phone call.' },
  { startH: 10, startM: 40, endH: 10, endM: 55, zone: 'sofa', activity: 'reading a book', posture: 'sitting', summary: 'Continued reading quietly on the sofa.' },
  // 11:00 hour (includes brief slip near sofa that auto-resolved at 11:18)
  { startH: 11, startM: 2, endH: 11, endM: 12, zone: 'kitchen', activity: 'chopping vegetables for lunch', posture: 'standing', summary: 'Started preparing vegetables on the counter.' },
  { startH: 11, startM: 15, endH: 11, endM: 18, zone: 'sofa', activity: 'low on floor near sofa', posture: 'lying', concern: 'high', summary: 'Lowered onto the floor beside the sofa; stood back up at 11:18.', source: 'in_cloud' },
  { startH: 11, startM: 19, endH: 11, endM: 35, zone: 'sofa', activity: 'resting seated on sofa', posture: 'sitting', summary: 'Sat upright on the sofa catching breath.' },
  { startH: 11, startM: 38, endH: 11, endM: 56, zone: 'kitchen', activity: 'lunch prep at counter', posture: 'standing', summary: 'Resumed lunch prep calmly at the kitchen counter.' },
  // 12:00 hour (explicitly includes "eating at the table" 12:35–12:58 in kitchen)
  { startH: 12, startM: 0, endH: 12, endM: 18, zone: 'kitchen', activity: 'cooking warm lunch', posture: 'standing', summary: 'Stirred a pot and finished cooking lunch.' },
  { startH: 12, startM: 20, endH: 12, endM: 32, zone: 'kitchen', activity: 'setting the lunch table', posture: 'walking', summary: 'Carried plates and a water jug to the table.' },
  { startH: 12, startM: 35, endH: 12, endM: 58, zone: 'kitchen', activity: 'eating at the table', posture: 'sitting', summary: 'Ate lunch at the kitchen table.' },
  // 13:00 hour
  { startH: 13, startM: 2, endH: 13, endM: 14, zone: 'kitchen', activity: 'tidying up after lunch', posture: 'standing', summary: 'Put away dishes and wiped the kitchen counter.' },
  { startH: 13, startM: 16, endH: 13, endM: 28, zone: 'hallway', activity: 'short post-lunch walk', posture: 'walking', summary: 'Took a gentle stroll through the hallway.' },
  { startH: 13, startM: 30, endH: 13, endM: 58, zone: 'sofa', activity: 'sitting, watching TV', posture: 'sitting', summary: 'Relaxed on the sofa watching afternoon television.' },
  // 14:00 hour (explicitly includes "taking a nap" 14:10–15:00 in sofa)
  { startH: 14, startM: 0, endH: 14, endM: 8, zone: 'sofa', activity: 'adjusting cushions on sofa', posture: 'sitting', summary: 'Arranged pillows comfortably on the sofa.' },
  { startH: 14, startM: 10, endH: 15, endM: 0, zone: 'sofa', activity: 'taking a nap', posture: 'lying', summary: 'Took a peaceful afternoon nap on the sofa.' },
  // 15:00 hour
  { startH: 15, startM: 4, endH: 15, endM: 12, zone: 'sofa', activity: 'waking up from nap', posture: 'sitting', summary: 'Sat up slowly on the sofa after resting.' },
  { startH: 15, startM: 15, endH: 15, endM: 26, zone: 'sofa', activity: 'afternoon stretch', posture: 'standing', summary: 'Did a gentle afternoon stretch beside the sofa.' },
  { startH: 15, startM: 30, endH: 15, endM: 44, zone: 'kitchen', activity: 'making afternoon tea', posture: 'standing', summary: 'Put the kettle on and prepared afternoon tea.' },
  { startH: 15, startM: 46, endH: 15, endM: 58, zone: 'kitchen', activity: 'having tea and biscuits', posture: 'sitting', summary: 'Enjoyed tea and a light snack at the table.' },
  // 16:00 hour (explicitly includes "No one in view" 16:20–16:55)
  { startH: 16, startM: 2, endH: 16, endM: 12, zone: 'sofa', activity: 'folding light laundry', posture: 'sitting', summary: 'Folded a small basket of laundry on the sofa.' },
  { startH: 16, startM: 14, endH: 16, endM: 19, zone: 'hallway', activity: 'stepping into hallway', posture: 'walking', summary: 'Walked out through the hallway toward another room.' },
  { startH: 16, startM: 20, endH: 16, endM: 55, zone: 'hallway', activity: 'No one in view', posture: 'unclear', summary: 'No one in view (last seen near hallway).', source: 'pose_only' },
  { startH: 16, startM: 56, endH: 16, endM: 59, zone: 'hallway', activity: 'returning to living room', posture: 'walking', summary: 'Returned into view from the hallway.' },
  // 17:00 hour
  { startH: 17, startM: 2, endH: 17, endM: 15, zone: 'kitchen', activity: 'watering indoor plants', posture: 'standing', summary: 'Watered the potted herbs near the kitchen window.' },
  { startH: 17, startM: 18, endH: 17, endM: 32, zone: 'doorway', activity: 'chatting at the doorway', posture: 'standing', summary: 'Exchanged a friendly wave near the doorway.' },
  { startH: 17, startM: 35, endH: 17, endM: 56, zone: 'sofa', activity: 'reading a magazine', posture: 'sitting', summary: 'Sat on the sofa flipping through a magazine.' },
  // 18:00 hour
  { startH: 18, startM: 2, endH: 18, endM: 18, zone: 'kitchen', activity: 'starting dinner prep', posture: 'standing', summary: 'Gathered ingredients for a simple evening meal.' },
  { startH: 18, startM: 20, endH: 18, endM: 38, zone: 'kitchen', activity: 'cooking evening soup', posture: 'standing', summary: 'Warmed soup and prepared toast in the kitchen.' },
  { startH: 18, startM: 40, endH: 18, endM: 58, zone: 'kitchen', activity: 'eating dinner at table', posture: 'sitting', summary: 'Had a calm evening meal at the kitchen table.' },
  // 19:00 hour
  { startH: 19, startM: 0, endH: 19, endM: 8, zone: 'kitchen', activity: 'clearing dinner dishes', posture: 'standing', summary: 'Tidied the kitchen table after dinner.' },
  { startH: 19, startM: 10, endH: 19, endM: 16, zone: 'doorway', activity: 'checking the doorway lock', posture: 'standing', summary: 'Checked that the doorway was securely shut.' },
  { startH: 19, startM: 18, endH: 19, endM: 24, zone: 'sofa', activity: 'listening to evening music', posture: 'sitting', summary: 'Relaxed on the sofa listening to quiet music.' },
  { startH: 19, startM: 25, endH: 19, endM: 28, zone: 'kitchen', activity: 'getting warm milk', posture: 'standing', summary: 'Picked up a warm mug from the kitchen counter.' },
  { startH: 19, startM: 29, endH: 19, endM: 30, zone: 'sofa', activity: 'settling in for evening', posture: 'sitting', summary: 'Settled comfortably on the sofa for the evening.' },
];

const HOURLY_ROLLUP_TEXTS: Array<{ hour: number; text: string }> = [
  { hour: 7, text: 'Woke up around 07:10, made morning tea, and sat comfortably on the sofa.' },
  { hour: 8, text: 'Prepared and ate breakfast at the kitchen table, then rinsed the dishes.' },
  { hour: 9, text: 'Collected the newspaper at the doorway, read on the sofa, and took a short walk.' },
  { hour: 10, text: 'Had water in the kitchen, chatted on the phone, and read a book on the sofa.' },
  { hour: 11, text: 'Brief low-posture alert beside the sofa (got up at 11:18); resumed lunch prep.' },
  { hour: 12, text: 'Cooked warm lunch and ate at the kitchen table from 12:35 to 12:58.' },
  { hour: 13, text: 'Tidied up after lunch, took a gentle hallway walk, and watched TV on the sofa.' },
  { hour: 14, text: 'Took a restful afternoon nap on the sofa from 14:10 to 15:00.' },
  { hour: 15, text: 'Did an afternoon stretch after the nap and enjoyed tea with biscuits.' },
  { hour: 16, text: 'Folded light laundry; no one in view from 16:20 to 16:55 before returning.' },
  { hour: 17, text: 'Watered indoor plants, waved near the doorway, and read a magazine.' },
  { hour: 18, text: 'Prepared a light soup dinner and ate calmly at the kitchen table.' },
  { hour: 19, text: 'Cleared dishes, checked the doorway, and settled on the sofa for the evening.' },
];

function parseSimulatedDay(
  simulatedDay: string | undefined,
  tz: string,
): { year: number; month: number; day: number; label: string } {
  if (simulatedDay && /^\d{4}-\d{2}-\d{2}$/.test(simulatedDay)) {
    const [y, m, d] = simulatedDay.split('-').map(Number);
    return { year: y!, month: m!, day: d!, label: simulatedDay };
  }
  const nowParts = getHomeDateParts(Date.now(), tz);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year: nowParts.year,
    month: nowParts.month,
    day: nowParts.day,
    label: `${nowParts.year}-${pad(nowParts.month)}-${pad(nowParts.day)}`,
  };
}

/**
 * Generates deterministic, realistic, kind seed data for a demo or dev home.
 */
export function createDemoSeedData(opts: DemoSeedOptions): DemoSeedData {
  const tz = opts.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const day = parseSimulatedDay(opts.simulatedDay, tz);
  const at = (h: number, m: number) =>
    homeWallClockToEpochMs(day.year, day.month, day.day, h, m, 0, tz);

  const zones: Zone[] = DEMO_ZONES.map((z) => ({
    ...z,
    points: z.points.map(([x, y]) => [x, y] as [number, number]),
  }));

  const customDoorwayRule: RuleDoc = {
    id: 'rule-demo-doorway-night',
    text: 'Alert when someone enters the doorway between 22:00 and 06:00',
    compiled: {
      clauses: [
        {
          event_type: 'zone_entry',
          zone_name: 'doorway',
          schedule: {
            all_day: false,
            start_hhmm: '22:00',
            end_hhmm: '06:00',
            days: ALL_DAYS,
          },
          duration_min: null,
          visual_question: null,
        },
      ],
      ambiguities: [],
      unsupported: [],
      human_summary: 'Alert when someone enters the doorway between 22:00 and 06:00.',
    },
    state: 'active',
    cooldownMin: 10,
    urgent: false,
    builtIn: false,
    locked: false,
    createdBy: opts.ownerUid,
    updatedAt: at(7, 0),
    version: 1,
  };

  const rules: RuleDoc[] = [
    ...BUILT_IN_RULES.map((r) => ({ ...r, updatedAt: at(7, 0) })),
    customDoorwayRule,
  ];

  const notes: NoteDoc[] = RAW_DAY_NOTES.map((n) => {
    const detectedAt = at(n.startH, n.startM);
    const untilAt = at(n.endH, n.endM);
    return {
      detectedAt,
      untilAt,
      serverAt: msToTimestamp(detectedAt),
      activity: n.activity,
      posture: n.posture,
      ...(n.zone ? { zone: n.zone } : {}),
      concern: n.concern ?? 'none',
      summary: n.summary,
      source: n.source ?? 'on_device',
      ...(n.source !== 'pose_only' ? { latencyMs: 640 } : {}),
      simulated: true,
    };
  });

  const rollups = HOURLY_ROLLUP_TEXTS.map(({ hour, text }) => {
    const hourStart = at(hour, 0);
    return {
      key: formatRollupKey(hourStart, tz),
      doc: {
        hourStart,
        text,
        source: 'on_device' as const,
      },
    };
  });

  // 3 alerts covering all 3 statuses: open, acknowledged, auto_resolved
  const openAt = at(16, 50);
  const openCreate: Omit<AlertDoc, 'serverAt'> = {
    type: 'absence',
    severity: 'check_in',
    status: 'open',
    title: 'Not seen for 30 min',
    contextLine: "Haven't seen anyone for 30 min. Last seen near the hallway at 16:20.",
    zone: 'hallway',
    detectedAt: openAt,
    decision: 'pose_only',
    route: { steps: [] },
    hasImage: false,
    escalationLevel: 0,
  };

  const ackDetectedAt = at(14, 2);
  const ackAtMs = at(14, 3);
  const ackCreate: Omit<AlertDoc, 'serverAt'> = {
    type: 'fall',
    severity: 'urgent',
    status: 'open',
    title: 'Possible fall in the kitchen',
    contextLine: 'On the floor beside the table · Confirmed by cloud AI (second opinion)',
    zone: 'kitchen',
    detectedAt: ackDetectedAt,
    decision: 'confirmed_in_cloud',
    episodeId: 'ep-demo-ack',
    route: {
      steps: [
        {
          task: 'fall_check',
          route: 'on_device',
          reason: 'unclear',
          result: 'unclear',
          latencyMs: 840,
          at: ackDetectedAt + 1500,
        },
        {
          task: 'fall_check',
          route: 'in_cloud',
          reason: 'unclear',
          result: 'fallen',
          latencyMs: 1180,
          imageBytes: 41_200,
          at: ackDetectedAt + 2800,
        },
      ],
    },
    hasImage: false,
    escalationLevel: 0,
  };

  const autoResDetectedAt = at(11, 15);
  const autoResResolvedAt = at(11, 18);
  const autoResCreate: Omit<AlertDoc, 'serverAt'> = {
    type: 'fall',
    severity: 'check_in',
    status: 'open',
    title: 'Possible fall in the sofa',
    contextLine: 'Possible fall. AI thinks she may be sitting. Please check.',
    zone: 'sofa',
    detectedAt: autoResDetectedAt,
    decision: 'check_in',
    episodeId: 'ep-demo-autoresolved',
    route: {
      steps: [
        {
          task: 'fall_check',
          route: 'on_device',
          reason: 'disagrees_with_pose',
          result: 'sat_down_on_purpose',
          latencyMs: 790,
          at: autoResDetectedAt + 1200,
        },
        {
          task: 'fall_check',
          route: 'in_cloud',
          reason: 'disagrees_with_pose',
          result: 'sat_down_on_purpose',
          latencyMs: 1090,
          imageBytes: 38_400,
          at: autoResDetectedAt + 2500,
        },
      ],
    },
    hasImage: false,
    escalationLevel: 0,
  };

  const alerts: DemoAlertSeed[] = [
    {
      id: 'alert-demo-open',
      createInput: openCreate,
      doc: {
        ...openCreate,
        serverAt: msToTimestamp(openAt),
      },
    },
    {
      id: 'alert-demo-acknowledged',
      createInput: ackCreate,
      ack: {
        uid: 'caregiver-priya',
        name: 'Priya',
        outcome: 'real',
        note: 'Spoke with Mum right away — minor slip, she is resting comfortably.',
      },
      doc: {
        ...ackCreate,
        status: 'acknowledged',
        serverAt: msToTimestamp(ackDetectedAt),
        ackBy: 'caregiver-priya',
        ackByName: 'Priya',
        ackAt: msToTimestamp(ackAtMs),
        ackOutcome: 'real',
        ackNote: 'Spoke with Mum right away — minor slip, she is resting comfortably.',
      },
    },
    {
      id: 'alert-demo-auto-resolved',
      createInput: autoResCreate,
      resolve: {
        status: 'auto_resolved',
        resolvedAt: autoResResolvedAt,
        resolvedReason: 'Got up at 11:18',
      },
      doc: {
        ...autoResCreate,
        status: 'auto_resolved',
        serverAt: msToTimestamp(autoResDetectedAt),
        resolvedAt: autoResResolvedAt,
        resolvedReason: 'Got up at 11:18',
      },
    },
  ];

  const home: HomeDoc = {
    name: opts.homeName ?? "Mum's flat (Demo)",
    timezone: tz,
    ownerUid: opts.ownerUid,
    demo: opts.demo ?? true,
    createdAt: msToTimestamp(at(7, 0)),
    settings: {
      cloudFramesAllowed: true,
      alertImagesEnabled: false,
      strictLocal: false,
    },
    privacyUntil: null,
    zones,
  };

  const hubStatus: Omit<HubStatusDoc, 'lastBeatAt'> = {
    hubId: 'demo-hub',
    state: 'monitoring',
    camera: 'ok',
    ai: { text: 'ready', image: 'ready' },
    fps: 15,
    version: '0.1.0',
  };

  return {
    tz,
    simulatedDay: day.label,
    home,
    zones,
    rules,
    notes,
    rollups,
    alerts,
    hubStatus,
  };
}

/**
 * Seeds a home with zones, rules, notes, hourly rollups, hubStatus, and the 3 sample alerts
 * through the `LookoutRepos` contract (compatible with both Firestore rules and in-memory repos).
 */
export async function seedDemoHome(
  repos: LookoutRepos,
  homeId: string,
  opts: DemoSeedOptions,
): Promise<DemoSeedData> {
  const data = createDemoSeedData(opts);

  try {
    await repos.homes.updateZones(homeId, data.zones);
  } catch {
    // In Firestore setups where zones are set server-side by createDemoHome, continue seeding subcollections
  }

  for (const rule of data.rules) {
    try {
      await repos.rules.upsert(homeId, rule);
    } catch {
      // Rules writes may be restricted depending on current rules phase
    }
  }

  for (const note of data.notes) {
    const { serverAt: _s, ...noteInput } = note;
    await repos.notes.create(homeId, noteInput);
  }

  for (const { key, doc } of data.rollups) {
    await repos.rollups.put(homeId, key, doc);
  }

  for (const item of data.alerts) {
    const alertId = await repos.alerts.create(homeId, item.createInput);
    if (item.ack) {
      await repos.alerts.acknowledge(
        homeId,
        alertId,
        item.ack.uid,
        item.ack.name,
        item.ack.outcome,
        item.ack.note,
      );
    }
    if (item.resolve) {
      await repos.alerts.update(homeId, alertId, {
        status: item.resolve.status,
        resolvedAt: item.resolve.resolvedAt,
        resolvedReason: item.resolve.resolvedReason,
      });
    }
  }

  await repos.hubStatus.beat(homeId, data.hubStatus);
  return data;
}

function safeSessionGet(key: string): string | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSessionSet(key: string, value: string): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota or sandboxed iframe restrictions
  }
}

export interface EnsureDemoHomeOptions {
  tz?: string;
  simulatedDay?: string;
  forceNew?: boolean;
}

export interface EnsureDemoHomeResult {
  homeId: string;
  uid: string;
  repos: LookoutRepos;
  seedData?: DemoSeedData;
  offlineFallback: boolean;
}

/**
 * Ensures an empty observation session exists once per browser session.
 * Signs in anonymously via Firebase Auth when available, and falls back cleanly
 * to an in-memory `createMemoryRepos()` session if Firebase is unconfigured or offline.
 */
let localSession: EnsureDemoHomeResult | null = null;
export async function ensureDemoHome(
  repos: LookoutRepos,
  opts: EnsureDemoHomeOptions = {},
): Promise<EnsureDemoHomeResult> {
  const tz = opts.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const uid = await signInDemo();
  const cachedHomeId = opts.forceNew ? null : safeSessionGet(DEMO_SESSION_KEY);

  // Attempt live repos when Firebase Auth returned a real anonymous uid
  if (firebaseConfigured && uid !== LOCAL_DEMO_UID) {
    try {
      if (cachedHomeId) {
        const existing = await repos.homes.get(cachedHomeId);
        if (existing) {
          return {
            homeId: cachedHomeId,
            uid,
            repos,
            offlineFallback: false,
          };
        }
      }

      const { homeId } = await repos.homes.createDemo({ timezone: tz });
      const seedData = createEmptySessionData({
        ownerUid: uid,
        tz,
        simulatedDay: opts.simulatedDay,
      });
      safeSessionSet(DEMO_SESSION_KEY, homeId);
      return {
        homeId,
        uid,
        repos,
        seedData,
        offlineFallback: false,
      };
    } catch {
      // Fall through cleanly to local in-memory demo session
    }
  }

  // Offline / unconfigured fallback: empty in-memory observation session
  if (!opts.forceNew && localSession?.uid === uid) return localSession;
  const mem = createMemoryRepos();
  const homeId = cachedHomeId || 'demo-local-home';
  const seedData = createEmptySessionData({
    ownerUid: uid,
    tz,
    simulatedDay: opts.simulatedDay,
  });

  mem.seedRaw({
    homes: { [homeId]: seedData.home },
    members: {
      [homeId]: {
        [uid]: {
          role: 'owner',
          displayName: 'Demo visitor',
          fcmTokens: [],
          joinedAt: seedData.home.createdAt,
        },
      },
    },
    rules: {
      [homeId]: Object.fromEntries(seedData.rules.map((r) => [r.id, r])),
    },
    alerts: {
      [homeId]: Object.fromEntries(seedData.alerts.map((a) => [a.id, a.doc])),
    },
    notes: {
      [homeId]: Object.fromEntries(seedData.notes.map((n, idx) => [`note-${idx + 1}`, n])),
    },
    rollups: {
      [homeId]: Object.fromEntries(seedData.rollups.map((r) => [r.key, r.doc])),
    },
    hubStatus: {
      [homeId]: { ...seedData.hubStatus, lastBeatAt: msToTimestamp(Date.now()) },
    },
  });

  safeSessionSet(DEMO_SESSION_KEY, homeId);
  localSession = {
    homeId,
    uid,
    repos: mem,
    seedData,
    offlineFallback: true,
  };
  return localSession;
}
