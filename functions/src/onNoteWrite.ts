import { getFirestore } from 'firebase-admin/firestore';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { REGION } from './config';
import { formatHomeTime } from './time';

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
    const entries = notes.docs.map((doc) => doc.data());
    const text = entries.map((n) => `${formatHomeTime(n.detectedAt, timezone)} ${n.activity}${n.zone ? ` (${n.zone})` : ''}`).join('; ').slice(0, 200);
    tx.set(homeRef.collection('rollups').doc(String(hourStart)), {
      hourStart, text: text || 'No recorded activity.',
      source: entries.some((n) => n.source === 'on_device') ? 'on_device' : 'pose_only',
    });
  });
});
