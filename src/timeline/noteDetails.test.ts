import { describe, expect, it } from 'vitest';
import type { NoteDoc } from '@contract/types';
import { createMemoryRepos, sanitizeNoteDetails, type WithId } from '@/data/repos';
import { buildAskContext } from './askContext';
import { NoteWriter, motionLevel, noteDetailText } from './notes';

function watchNotes(repos: ReturnType<typeof createMemoryRepos>, homeId: string) {
  let notes: WithId<NoteDoc>[] = [];
  repos.notes.watchRange(homeId, 0, Number.MAX_SAFE_INTEGER, list => { notes = list; })();
  return notes;
}

describe('note details', () => {
  it('formats the same context suffix as the mobile app', () => {
    // Must match mobile/test/note_details_test.dart exactly.
    expect(noteDetailText({
      evidence: ['cup in hand'], motion: 'still', peopleInView: 2,
      postureSec: { sitting: 2400, standing: 180, bending: 20 },
    })).toBe('cup in hand; sitting 40 min, standing 3 min; very still; 2 people in view');
    expect(noteDetailText(undefined)).toBe('');
    expect(noteDetailText({ trigger: 'heartbeat', postureSec: { sitting: 600 } })).toBe('');
  });

  it('clamps details to the bounds the security rules accept', () => {
    const d = sanitizeNoteDetails({
      trigger: 'bogus' as never,
      evidence: ['a', 'b', 'c', 'd', 'e', '  '],
      objects: ['x'.repeat(40)],
      peopleInView: 99,
      postureSec: { sitting: 12.6, 'Bad Key': 5, standing: -3 },
      motion: 'fast' as never,
    })!;
    expect(d.trigger).toBeUndefined();
    expect(d.evidence).toEqual(['a', 'b', 'c', 'd']);
    expect(d.objects![0]).toHaveLength(24);
    expect(d.peopleInView).toBe(10);
    expect(d.postureSec).toEqual({ sitting: 13 });
    expect(d.motion).toBeUndefined();
    expect(sanitizeNoteDetails({})).toBeUndefined();
  });

  it('classifies typical movement', () => {
    expect([motionLevel(0.05), motionLevel(0.2), motionLevel(0.6)]).toEqual(['still', 'light', 'active']);
  });

  it('records trigger, activity evidence, time by posture and movement, and closes out the previous note', async () => {
    const repos = createMemoryRepos();
    let epoch = 1_764_400_000_000;
    const writer = new NoteWriter({ repos, homeId: 'h', heartbeatMs: 60_000, clock: { now: () => 0, epochMs: () => epoch } });
    const activity = { kind: 'eating_or_drinking' as const, confidence: 'likely' as const, since: 0, evidence: ['cup in hand'], objects: ['cup'] };

    await writer.onEvent({ type: 'person_arrived', trackId: 'P1', t: 0, detectedAt: epoch, posture: 'sitting', zone: 'kitchen' },
      { epochMs: epoch, posture: 'sitting', zone: 'kitchen' });
    // 40 s seated and still while eating, observed every 500 ms.
    for (let t = 0; t <= 40_000; t += 500) {
      await writer.tick(t, epoch + t, { personVisible: true, subjects: [{ trackId: 'P1', posture: 'sitting', zone: 'kitchen', activity, motionEnergy: 0.04 }] });
    }
    // Then stands up.
    epoch += 40_000;
    await writer.onEvent({ type: 'posture_change', trackId: 'P1', t: 40_000, posture: 'standing', zone: 'kitchen' },
      { epochMs: epoch, posture: 'standing', zone: 'kitchen' });

    const notes = watchNotes(repos, 'h');
    expect(notes).toHaveLength(2);
    const [seated, standing] = notes;
    // The seated note is closed out when the posture changes: it lasted until then.
    expect(seated!.untilAt - seated!.detectedAt).toBe(40_000);
    expect(seated!.details).toMatchObject({
      trigger: 'arrived', activityKind: 'eating_or_drinking', confidence: 'likely',
      evidence: ['cup in hand'], objects: ['cup'], motion: 'still', peopleInView: 1,
    });
    expect(seated!.details!.postureSec!.sitting).toBeGreaterThanOrEqual(39);
    expect(standing!.details!.trigger).toBe('posture_change');

    // Ask context carries the observed detail.
    const ctx = buildAskContext(notes, [], { from: 0, to: Number.MAX_SAFE_INTEGER }, 'UTC', 3000, epoch);
    expect(JSON.stringify(ctx)).toContain('kitchen | sitting (cup in hand; very still) | none');
  });
});
