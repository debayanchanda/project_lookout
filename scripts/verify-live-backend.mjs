// Creates only a disposable QA demo home and anonymous test identities, then removes them.
// Does not register push tokens or contact real caregivers.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { initializeAppCheck, CustomProvider } from 'firebase/app-check';
import { getAuth, signInAnonymously, deleteUser } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getFirestore, doc, setDoc, updateDoc, getDoc, getDocs, collection, serverTimestamp, terminate } from 'firebase/firestore';
import { getStorage, ref, getBytes } from 'firebase/storage';

const config = JSON.parse(fs.readFileSync('.firebase/web-config.json', 'utf8'));
assert.equal(config.projectId, 'project-lookout-11c52');
const debugToken = JSON.parse(fs.readFileSync('.firebase/web-appcheck-token.local.json', 'utf8')).result;
const apps = [];
let owner;
let homeId;
const report = {};
async function client(label) {
  const app = initializeApp(config, `live-check-${label}-${Date.now()}`);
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
async function eventually(label, check) {
  for (let i = 0; i < 15; i++) {
    if (await check()) { report[label] = true; console.log(`${label}: PASS`); return; }
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  throw new Error(`${label}: timed out`);
}
try {
  owner = await client('owner');
  await assert.rejects(owner.call('createHome', { name: 'QA', timezone: 'UTC', consentConfirmed: true }), error => error.code === 'functions/permission-denied');
  report.anonymousRealHomeRejected = true;
  ({ homeId } = await owner.call('createDemoHome', { name: 'Disposable live integration QA', timezone: 'UTC' }));
  assert.ok(homeId);
  report.createDemoHome = true;
  const code = await owner.call('createPairingCode', { homeId, role: 'hub' });
  const hub = await client('hub');
  const paired = await hub.call('claimPairingCode', { code: code.code, deviceName: 'Disposable QA Hub' });
  assert.equal(paired.homeId, homeId);
  assert.equal(paired.role, 'hub');
  report.pairHub = true;
  await assert.rejects(hub.call('claimPairingCode', { code: code.code, deviceName: 'Reuse test' }));
  report.pairingCodeSingleUse = true;

  const homeRef = doc(owner.db, 'homes', homeId);
  await updateDoc(homeRef, { 'settings.cloudFramesAllowed': true, 'settings.alertImagesEnabled': true });
  const alertId = 'qa-alert';
  const alertRef = doc(hub.db, 'homes', homeId, 'alerts', alertId);
  await setDoc(alertRef, { type: 'help', severity: 'check_in', status: 'open', title: 'Disposable QA alert',
    contextLine: 'Synthetic integration check; no real person.', detectedAt: Date.now(), serverAt: serverTimestamp(),
    route: { steps: [] }, hasImage: false, escalationLevel: 0 });
  report.liveAlertWrite = true;
  await eventually('alertTrigger', async () => Boolean((await getDoc(alertRef)).data()?.nextEscalationAt));
  const jpeg = Buffer.from([255,216,255,224,0,4,0,0,255,192,0,9,8,0,1,0,1,1,17,255,217]).toString('base64');
  const upload = await hub.call('uploadAlertImage', { homeId, alertId, imageBase64: jpeg });
  assert.equal(upload.hasImage, true);
  const bytes = await getBytes(ref(getStorage(owner.app), upload.path));
  assert.equal(bytes.byteLength, upload.bytes);
  report.privateImageUploadAndRead = true;
  await updateDoc(doc(owner.db, 'homes', homeId, 'alerts', alertId), {
    status: 'acknowledged', ackBy: owner.auth.currentUser.uid, ackByName: 'QA', ackAt: serverTimestamp(), ackOutcome: 'false_alarm',
  });
  await eventually('ackCancelsEscalation', async () => (await getDoc(alertRef)).data()?.nextEscalationAt == null);

  await setDoc(doc(hub.db, 'homes', homeId, 'notes', 'qa-note'), {
    detectedAt: Date.now(), untilAt: Date.now(), serverAt: serverTimestamp(),
    activity: 'standing', posture: 'standing', concern: 'none', summary: 'Synthetic pose note.', source: 'pose_only',
  });
  await eventually('liveHourlyRollup', async () => !(await getDocs(collection(owner.db, 'homes', homeId, 'rollups'))).empty);
  const reservation = await hub.call('reserveAiBudget', { homeId, frames: 1 });
  assert.equal(reservation.allowed, true);
  report.dailyBudgetReservation = true;
  await owner.call('applyPrivacyMode', { homeId, minutes: 15 });
  await assert.rejects(hub.call('uploadAlertImage', { homeId, alertId, imageBase64: jpeg }));
  report.privacyBlocksUploads = true;
  await owner.call('removeMember', { homeId, targetUid: hub.auth.currentUser.uid });
  await assert.rejects(hub.call('reserveAiBudget', { homeId, frames: 0 }), error => error.code === 'functions/permission-denied');
  report.removeMemberRevokesAccess = true;
} catch (error) {
  report.error = error.code ?? error.message;
  console.error('Live check failed:', report.error);
  process.exitCode = 1;
} finally {
  if (homeId && owner) {
    try { await owner.call('deleteHome', { homeId }); report.disposableHomeRemoved = true; }
    catch (error) { report.cleanupError = error.code ?? 'cleanup-failed'; report.remainingQaHomeId = homeId; process.exitCode = 1; }
  }
  for (const app of apps) {
    try { if (getAuth(app).currentUser) await deleteUser(getAuth(app).currentUser); } catch { /* No private profile is stored. */ }
    await terminate(getFirestore(app));
    await deleteApp(app);
  }
  fs.mkdirSync('.artifacts/live-2026-11-29', { recursive: true });
  fs.writeFileSync('.artifacts/live-2026-11-29/backend-check.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
