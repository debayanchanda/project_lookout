// @vitest-environment node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider, signInAnonymously, signInWithCredential } from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore, terminate } from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions } from 'firebase/functions';
import { expect, test } from 'vitest';
import { createFirestoreRepos } from '../src/data/repos';
import { startCommandHandler } from '../src/hub/commandHandler';
import type { HybridRouter } from '../src/ai/router';

const projectId = 'demo-lookout';

async function client(role: 'owner' | 'hub' | 'caregiver') {
  const app = initializeApp({ projectId, apiKey: 'demo-api-key' }, role);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const functions = getFunctions(app, 'us-central1');
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  try {
    const identity = `${role}-${Date.now()}`;
    const credential = role === 'hub'
      ? await signInAnonymously(auth)
      : await signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({
          sub: identity, email: `${identity}@example.test`, email_verified: true,
        })));
    return {
      uid: credential.user.uid,
      repos: createFirestoreRepos(db, functions),
      dispose: async () => { await terminate(db); await deleteApp(app); },
    };
  } catch (error) {
    await terminate(db);
    await deleteApp(app);
    throw error;
  }
}

test('web owner and Hub exchange alerts, Ask and privacy with a paired caregiver', async () => {
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error('Run npm run test:integration to start the isolated Firebase emulators.');
  }
  const cleanup: Array<() => Promise<void> | void> = [];
  try {
    const owner = await client('owner');
    cleanup.push(owner.dispose);
    const hub = await client('hub');
    cleanup.push(hub.dispose);
    const { homeId } = await owner.repos.homes.create({
      name: 'Disposable integration home', timezone: 'UTC', consentConfirmed: true,
    });
    const hubCode = await owner.repos.pairing.createCode(homeId, 'hub');
    await expect(hub.repos.pairing.claimCode(hubCode.code)).resolves.toMatchObject({ homeId, role: 'hub' });
    await expect(hub.repos.pairing.claimCode(hubCode.code)).rejects.toMatchObject({ code: 'functions/already-exists' });
    const { code } = await owner.repos.pairing.createCode(homeId, 'caregiver');

    await hub.repos.hubStatus.beat(homeId, {
      hubId: 'Integration Hub', state: 'monitoring', camera: 'ok',
      ai: { text: 'unavailable', image: 'unavailable' }, fps: 15, version: 'integration',
    });
    const now = Date.now();
    await hub.repos.notes.create(homeId, {
      detectedAt: now, untilAt: now, activity: 'standing', posture: 'standing',
      concern: 'none', summary: 'Synthetic pose note.', source: 'pose_only',
    });
    const alertId = await hub.repos.alerts.create(homeId, {
      type: 'help', severity: 'check_in', status: 'open', title: 'Synthetic integration alert',
      contextLine: 'Integration fixture.', detectedAt: now, route: { steps: [] },
      hasImage: false, escalationLevel: 0,
    });
    await expect.poll(async () => (await owner.repos.alerts.get(homeId, alertId))?.nextEscalationAt,
      { timeout: 20000 }).toBeTruthy();

    const router = {
      askText: async () => ({
        value: { answer: 'Observed standing.', noteTimes: [], confidence: 'found' },
        route: 'on_device', latencyMs: 1, steps: [],
      }),
    } as Pick<HybridRouter, 'askText'>;
    const handler = startCommandHandler({
      homeId, repos: hub.repos, router: router as HybridRouter,
      getHome: () => ({ timezone: 'UTC', zones: [] }),
      getNotesAndRollups: async () => ({ notes: [], rollups: [] }),
    });
    cleanup.push(handler.stop);

    const device = process.env.LOOKOUT_TEST_DEVICE;
    let caregiverUid: string | undefined;
    if (device) {
      const flutter = spawn('flutter', [
        'drive', '--driver=test_driver/integration_test.dart',
        '--target=integration_test/shared_home_test.dart', '-d', device,
        `--dart-define=LOOKOUT_HOME_ID=${homeId}`,
        `--dart-define=LOOKOUT_PAIRING_CODE=${code}`,
      ], { cwd: 'mobile', stdio: 'inherit' });
      const [exitCode] = await once(flutter, 'exit');
      expect(exitCode, 'native Flutter integration test exit code').toBe(0);
    } else {
      const caregiver = await client('caregiver');
      cleanup.push(caregiver.dispose);
      caregiverUid = caregiver.uid;
      await expect(caregiver.repos.homes.get(homeId)).rejects.toMatchObject({ code: 'permission-denied' });
      await expect(caregiver.repos.pairing.claimCode(code)).resolves.toMatchObject({ homeId, role: 'caregiver' });
      expect((await caregiver.repos.users.get(caregiver.uid))?.homes).toContain(homeId);
      expect((await caregiver.repos.alerts.get(homeId, alertId))?.title).toBe('Synthetic integration alert');
      await caregiver.repos.alerts.acknowledge(homeId, alertId, caregiver.uid, 'Caregiver QA', 'false_alarm');
      const id = await caregiver.repos.commands.create(homeId, {
        kind: 'ask', from: caregiver.uid, detectedAt: now, status: 'pending',
        payload: { question: 'What happened today?' },
      });
      let answer = '';
      const unsubscribe = caregiver.repos.answers.watch(homeId, id, (result) => {
        answer = result?.answer ?? '';
      });
      cleanup.push(unsubscribe);
      await expect.poll(() => answer).toBe('Observed standing.');
      await caregiver.repos.commands.create(homeId, {
        kind: 'privacy', from: caregiver.uid, detectedAt: now, status: 'pending', payload: { minutes: 15 },
      });
    }

    await expect.poll(async () => {
      const alert = await owner.repos.alerts.get(homeId, alertId);
      return { status: alert?.status, outcome: alert?.ackOutcome, next: alert?.nextEscalationAt };
    }).toEqual({ status: 'acknowledged', outcome: 'false_alarm', next: null });
    await expect.poll(async () => (await owner.repos.homes.get(homeId))?.privacyUntil).toBeTruthy();
    const members = await owner.repos.members.list(homeId);
    const caregiver = members.find((member) => member.role === 'caregiver');
    expect(caregiver?.id).toBeTruthy();
    if (caregiverUid) expect(caregiver?.id).toBe(caregiverUid);
  } finally {
    for (const dispose of cleanup.reverse()) await dispose();
  }
}, 600000);
