import { getFirestore } from 'firebase-admin/firestore';
import { getRemoteConfig } from 'firebase-admin/remote-config';
import { onCall } from 'firebase-functions/v2/https';
import { CALLABLE_OPTS, mapToHttpsError } from './config';
import { AppError, assertSafeId } from './errors';
import { formatHomeDateKey } from './time';
import { reserveDailyUsage } from './aiBudgetLogic';

let cachedLimits: { calls: number; frames: number; expires: number } | undefined;
async function limits() {
  if (cachedLimits && cachedLimits.expires > Date.now()) return cachedLimits;
  const template = await getRemoteConfig().getTemplate();
  const read = (key: string, fallback: number) => {
    const value = template.parameters[key]?.defaultValue;
    const n = value && 'value' in value ? Number(value.value) : fallback;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
  };
  cachedLimits = {
    calls: read('caps_cloudCallsPerHomePerDay', 200),
    frames: read('caps_cloudFramesPerHomePerDay', 30), expires: Date.now() + 60_000,
  };
  return cachedLimits;
}

export const reserveAiBudget = onCall(CALLABLE_OPTS, async (request) => {
  try {
    if (!request.auth) throw new AppError('unauthenticated', 'Sign in first.');
    const homeId = assertSafeId(request.data?.homeId, 'homeId');
    const frames = request.data?.frames;
    if (!Number.isInteger(frames) || frames < 0 || frames > 6) throw new AppError('invalid-argument', 'frames must be an integer from 0 to 6.');
    const cap = await limits();
    const db = getFirestore();
    const home = db.collection('homes').doc(homeId);
    return await db.runTransaction(async (tx) => {
      const [homeSnap, member] = await Promise.all([
        tx.get(home), tx.get(home.collection('members').doc(request.auth!.uid)),
      ]);
      if (!homeSnap.exists || !member.exists) throw new AppError('permission-denied', 'Home membership required.');
      const date = formatHomeDateKey(Date.now(), homeSnap.get('timezone') ?? 'UTC');
      const usageRef = home.collection('usage').doc(date);
      const usage = await tx.get(usageRef);
      const next = reserveDailyUsage(usage.data() ?? {}, frames, cap);
      if (!next) return { allowed: false, date };
      tx.set(usageRef, { ...next, date }, { merge: true });
      return { allowed: true, date };
    });
  } catch (error) { throw mapToHttpsError(error); }
});
