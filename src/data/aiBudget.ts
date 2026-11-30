import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';

/** Fail closed for cloud inference, without affecting deterministic safety alerts. */
export async function reserveCloudUsage(homeId: string, frames: number): Promise<boolean> {
  if (!functions) return false;
  try {
    const result = await httpsCallable<{ homeId: string; frames: number }, { allowed: boolean }>(
      functions, 'reserveAiBudget',
    )({ homeId, frames });
    return result.data.allowed === true;
  } catch { return false; }
}
