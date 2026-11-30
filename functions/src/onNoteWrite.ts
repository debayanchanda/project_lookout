import { getFirestore } from 'firebase-admin/firestore';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { REGION } from './config';
import { formatHomeTime } from './time';

export interface RollupNoteEntry {
  detectedAt: number;
  activity: string;
  zone?: string;
  concern?: string;
}

/**
 * Formats an hourly rollup string within `maxLen` characters while prioritizing
 * high-concern and low-concern events (e.g. falls, help gestures, absence) so
 * late-hour incidents are never dropped by naive front-truncation.
 */
export function buildHourlyRollupText(
  entries: RollupNoteEntry[],
  timezone: string,
  maxLen = 200,
): string {
  if (!entries.length) return 'No recorded activity.';
  const sorted = [...entries].sort((a, b) => a.detectedAt - b.detectedAt);
  const formatted = sorted.map((n, index) => ({
    index,
    detectedAt: n.detectedAt,
    concern: n.concern ?? 'none',
    segment: `${formatHomeTime(n.detectedAt, timezone)} ${n.activity}${n.zone ? ` (${n.zone})` : ''}`,
  }));

  const full = formatted.map((f) => f.segment).join('; ');
  if (full.length <= maxLen) return full;

  const chosen = new Set<number>();
  let usedLen = 0;

  const tryPick = (idx: number): boolean => {
    if (chosen.has(idx)) return true;
    const segLen = formatted[idx]!.segment.length + (chosen.size > 0 ? 2 : 0);
    if (usedLen + segLen > maxLen) return false;
    chosen.add(idx);
    usedLen += segLen;
    return true;
  };

  // 1. Always preserve high-concern notes (latest first if multiple exceed budget)
  for (let i = formatted.length - 1; i >= 0; i--) {
    if (formatted[i]!.concern === 'high') tryPick(i);
  }
  // 2. Preserve low-concern notes (latest first)
  for (let i = formatted.length - 1; i >= 0; i--) {
    if (formatted[i]!.concern === 'low') tryPick(i);
  }
  // 3. Fill remaining space with chronological highlights (first, latest, then chronological)
  if (formatted.length > 0) tryPick(0);
  if (formatted.length > 1) tryPick(formatted.length - 1);
  for (let i = 1; i < formatted.length - 1; i++) {
    tryPick(i);
  }

  if (chosen.size === 0) {
    // Fallback if even the highest-priority single entry exceeds maxLen
    let priority = formatted[0]!;
    for (let i = formatted.length - 1; i >= 0; i--) {
      if (formatted[i]!.concern === 'high') {
        priority = formatted[i]!;
        break;
      }
      if (formatted[i]!.concern === 'low' && priority.concern === 'none') {
        priority = formatted[i]!;
      }
    }
    return priority.segment.slice(0, maxLen);
  }

  return Array.from(chosen)
    .sort((a, b) => a - b)
    .map((idx) => formatted[idx]!.segment)
    .join('; ')
    .slice(0, maxLen);
}

/** Deterministic summaries of recorded facts; routine images never go to cloud AI. */
export const onNoteWrite = onDocumentWritten({
  document: 'homes/{homeId}/notes/{noteId}', region: REGION,
}, async (event) => {
  const note = event.data?.after.data() ?? event.data?.before.data();
  if (!note || typeof note.detectedAt !== 'number') return;
  const hourStart = Math.floor(note.detectedAt / 3_600_000) * 3_600_000;
  const homeRef = getFirestore().collection('homes').doc(event.params.homeId);
  // Read the current notes in a transaction so out-of-order/retried events cannot
  // replace a newer summary with the old event's payload.
  await getFirestore().runTransaction(async (tx) => {
    const [home, notes] = await Promise.all([
      tx.get(homeRef),
      tx.get(homeRef.collection('notes').where('detectedAt', '>=', hourStart)
        .where('detectedAt', '<', hourStart + 3_600_000).orderBy('detectedAt')),
    ]);
    if (!home.exists) return;
    const timezone = home.get('timezone') ?? 'UTC';
    const entries = notes.docs.map((doc) => doc.data() as RollupNoteEntry & { source?: string });
    const text = buildHourlyRollupText(entries, timezone, 200);
    tx.set(homeRef.collection('rollups').doc(String(hourStart)), {
      hourStart, text,
      source: entries.some((n) => n.source === 'on_device') ? 'on_device' : 'pose_only',
    });
  });
});
