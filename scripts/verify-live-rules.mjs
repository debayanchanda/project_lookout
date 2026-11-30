// Checks that the DEPLOYED Firestore security rules accept the new note details and rule
// clause fields, and still reject malformed ones. Like verify-live-backend.mjs it creates
// only a disposable demo home and anonymous test identities, then removes them.
//
//   node scripts/verify-live-rules.mjs            (reads .firebase/ in the current folder)
//   LOOKOUT_FIREBASE_DIR=path/to/.firebase node scripts/verify-live-rules.mjs
import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, deleteApp } from 'firebase/app';
import { initializeAppCheck, CustomProvider } from 'firebase/app-check';
import { getAuth, signInAnonymously, deleteUser } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getFirestore, doc, setDoc, serverTimestamp, terminate } from 'firebase/firestore';

const dir = process.env.LOOKOUT_FIREBASE_DIR ?? '.firebase';
const config = JSON.parse(fs.readFileSync(path.join(dir, 'web-config.json'), 'utf8'));
const debugToken = JSON.parse(fs.readFileSync(path.join(dir, 'web-appcheck-token.local.json'), 'utf8')).result;
const apps = [];
const results = [];
let owner;
let homeId;

async function client(label) {
  const app = initializeApp(config, `rules-check-${label}-${Date.now()}`);
  apps.push(app);
  initializeAppCheck(app, { provider: new CustomProvider({ getToken: async () => {
    const response = await fetch(`https://firebaseappcheck.googleapis.com/v1/projects/${config.projectId}/apps/${config.appId}:exchangeDebugToken?key=${config.apiKey}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ debugToken }), signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`App Check exchange: ${response.status}`);
    const result = await response.json();
    return { token: result.token, expireTimeMillis: Date.now() + 3000000 };
  } }), isTokenAutoRefreshEnabled: false });
  const auth = getAuth(app);
  await signInAnonymously(auth);
  const functions = getFunctions(app, 'us-central1');
  return { app, auth, db: getFirestore(app), call: async (name, data) => (await httpsCallable(functions, name, { timeout: 60000 })(data)).data };
}

/** Runs a write and records whether the deployed rules allowed it as expected. */
async function expectWrite(label, shouldSucceed, write) {
  let ok;
  let detail = '';
  try {
    await write();
    ok = true;
  } catch (error) {
    ok = false;
    detail = error.code ?? error.message;
    if (shouldSucceed || !/permission/i.test(detail)) detail = `${detail}`;
  }
  const pass = ok === shouldSucceed && (shouldSucceed || /permission/i.test(detail));
  results.push({ check: label, expected: shouldSucceed ? 'allowed' : 'denied', actual: ok ? 'allowed' : `denied (${detail})`, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}  -> ${ok ? 'allowed' : `denied (${detail})`}`);
}

const ALL_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const schedule = { all_day: true, start_hhmm: null, end_hhmm: null, days: ALL_DAYS };
const night = { all_day: false, start_hhmm: '22:00', end_hhmm: '06:00', days: ALL_DAYS };
const baseClause = { event_type: 'zone_entry', zone_name: 'kitchen', schedule, duration_min: null, visual_question: null };

try {
  owner = await client('owner');
  ({ homeId } = await owner.call('createDemoHome', { name: 'Disposable rules QA', timezone: 'UTC' }));
  const { code } = await owner.call('createPairingCode', { homeId, role: 'hub' });
  const hub = await client('hub');
  await hub.call('claimPairingCode', { code, deviceName: 'Disposable rules QA hub' });
  console.log(`Disposable demo home ${homeId} created; hub paired.\n`);

  const note = (id, extra = {}) => setDoc(doc(hub.db, 'homes', homeId, 'notes', id), {
    detectedAt: Date.now(), untilAt: Date.now() + 60000, serverAt: serverTimestamp(),
    activity: 'eating or drinking', posture: 'sitting', concern: 'none',
    summary: 'Synthetic QA note.', source: 'pose_only', ...extra,
  });
  const details = {
    trigger: 'activity', stance: 'reclining', activityKind: 'eating_or_drinking', confidence: 'likely',
    evidence: ['cup in hand'], objects: ['cup'], motion: 'still', peopleInView: 1,
    postureSec: { sitting: 600, standing: 30 }, updates: 2,
  };

  // ---- Notes
  await expectWrite('note without details (old hubs keep working)', true, () => note('qa-plain'));
  await expectWrite('note with full details', true, () => note('qa-details', { details }));
  await expectWrite('count note (trigger rule_count)', true, () => note('qa-count', {
    activity: 'went through the bathroom door (3rd today)',
    details: { trigger: 'rule_count', evidence: ['count 3 today'] },
  }));
  await expectWrite('note with a recognized person (personName)', true, () => note('qa-person', { personId: 'person-1', personName: 'Mom', details }));
  await expectWrite('note with a 200-character personName', false, () => note('qa-bad-person', { personName: 'x'.repeat(200) }));
  await expectWrite('note details with an unknown key', false, () => note('qa-bad1', { details: { ...details, injected: 'x' } }));
  await expectWrite('note details with 5 evidence items', false, () => note('qa-bad2', { details: { ...details, evidence: ['a', 'b', 'c', 'd', 'e'] } }));
  await expectWrite('note details with peopleInView 99', false, () => note('qa-bad3', { details: { ...details, peopleInView: 99 } }));
  await expectWrite('note details with unknown trigger', false, () => note('qa-bad4', { details: { ...details, trigger: 'other' } }));

  // ---- Rules (written by the owner, a caregiver role)
  const rule = (id, clauses) => setDoc(doc(owner.db, 'homes', homeId, 'rules', id), {
    id, text: 'QA rule', state: 'active', cooldownMin: 10, urgent: false,
    createdBy: owner.auth.currentUser.uid, updatedAt: Date.now(), version: 1,
    compiled: { clauses, ambiguities: [], unsupported: [], human_summary: 'QA rule' },
  });
  await expectWrite('rule in the old format', true, () => rule('qa-old', [baseClause]));
  await expectWrite('counting rule: bathroom visits > 4 at night', true, () => rule('qa-count', [{
    ...baseClause, event_type: 'left_through', zone_name: 'bathroom door', schedule: night,
    activity_kind: null, posture: null, count: { op: 'more_than', n: 4 },
  }]));
  await expectWrite('rule: not back within 30 min', true, () => rule('qa-away', [{
    ...baseClause, event_type: 'left_through', zone_name: 'bathroom door', duration_min: 30,
    activity_kind: null, posture: null, count: null,
  }]));
  await expectWrite('rule: activity, fewer than 1 by window end', true, () => rule('qa-activity', [{
    ...baseClause, event_type: 'activity', zone_name: null, activity_kind: 'eating_or_drinking',
    posture: null, count: { op: 'fewer_than', n: 1 },
  }]));
  await expectWrite('rule: posture held 120 min, time in area', true, () => rule('qa-posture', [
    { ...baseClause, event_type: 'posture', zone_name: 'sofa', duration_min: 120, posture: 'lying', activity_kind: null, count: null },
    { ...baseClause, event_type: 'zone_dwell', duration_min: 45, posture: null, activity_kind: null, count: { op: 'track', n: null } },
  ]));
  await expectWrite('rule: counter unattended 10 min, AI-checked knitting', true, () => rule('qa-open', [
    { ...baseClause, event_type: 'zone_empty', zone_name: 'cashier counter', duration_min: 10, posture: null, activity_kind: null, count: null },
    { ...baseClause, event_type: 'visual_check', zone_name: null, visual_question: 'Is the person knitting?', activity_kind: 'knitting', posture: null, count: { op: 'track', n: null } },
  ]));
  await expectWrite('rule for one person: when Mom eats', true, () => rule('qa-person', [{
    ...baseClause, event_type: 'activity', zone_name: null, activity_kind: 'eating_or_drinking', posture: null, count: null, person: 'Mom',
  }]));
  await expectWrite('rule with unknown count op', false, () => rule('qa-bad5', [{ ...baseClause, count: { op: 'lots', n: 4 } }]));
  await expectWrite('rule with count n = 5000', false, () => rule('qa-bad6', [{ ...baseClause, count: { op: 'more_than', n: 5000 } }]));
  await expectWrite('rule with unknown event type', false, () => rule('qa-bad7', [{ ...baseClause, event_type: 'teleport' }]));
} catch (error) {
  console.error('Setup failed:', error.code ?? error.message);
  process.exitCode = 1;
} finally {
  if (homeId && owner) {
    try { await owner.call('deleteHome', { homeId }); console.log('\nDisposable home removed.'); }
    catch (error) { console.error(`Cleanup failed (${error.code ?? 'error'}); remaining QA home: ${homeId}`); process.exitCode = 1; }
  }
  for (const app of apps) {
    try { if (getAuth(app).currentUser) await deleteUser(getAuth(app).currentUser); } catch { /* anonymous test user */ }
    await terminate(getFirestore(app));
    await deleteApp(app);
  }
  const failed = results.filter(r => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length) process.exitCode = 1;
}
