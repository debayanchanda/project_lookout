import { describe, expect, it, vi } from 'vitest';
import type { NoteDoc } from '@contract/types';
import { createMemoryRepos, type WithId } from '@/data/repos';
import {
  NoteWriter,
  crossCheckNoteWithPose,
  mergeNote,
  poseOnlyNoteDraft,
} from './notes';

describe('timeline/notes', () => {
  it('mergeNote merges same normalized activity + zone within 10 min and rejects otherwise', () => {
    const base = 1_764_400_000_000;
    const prev: NoteDoc = {
      detectedAt: base,
      untilAt: base + 5 * 60_000,
      serverAt: { seconds: Math.floor(base / 1000), nanoseconds: 0 },
      activity: 'Sitting on the sofa',
      posture: 'sitting',
      zone: 'Sofa',
      concern: 'none',
      summary: 'Sitting on the sofa.',
      source: 'on_device',
    };

    // 5 min after prev.untilAt, different casing/spacing -> merges!
    expect(
      mergeNote(prev, {
        detectedAt: base + 10 * 60_000,
        untilAt: base + 10 * 60_000,
        activity: '  sitting   on the sofa ',
        posture: 'sitting',
        zone: 'sofa',
        concern: 'none',
        summary: 'Sitting on the sofa.',
        source: 'on_device',
      }),
    ).toBe(true);

    // 11 min after prev.untilAt -> does NOT merge
    expect(
      mergeNote(prev, {
        detectedAt: base + 16 * 60_000,
        untilAt: base + 16 * 60_000,
        activity: 'sitting on the sofa',
        posture: 'sitting',
        zone: 'sofa',
        concern: 'none',
        summary: 'Sitting on the sofa.',
        source: 'on_device',
      }),
    ).toBe(false);

    // Different zone -> does NOT merge
    expect(
      mergeNote(prev, {
        detectedAt: base + 6 * 60_000,
        untilAt: base + 6 * 60_000,
        activity: 'sitting on the sofa',
        posture: 'sitting',
        zone: 'kitchen',
        concern: 'none',
        summary: 'Sitting in the kitchen.',
        source: 'on_device',
      }),
    ).toBe(false);
  });

  it('crossCheckNoteWithPose keeps pose posture and sets concern=low when AI contradicts lying pose (I6)', () => {
    const checked = crossCheckNoteWithPose(
      {
        activity: 'walking to kitchen',
        posture: 'walking',
        concern: 'none',
        summary: 'Walking across the room.',
      },
      'lying',
    );
    expect(checked.posture).toBe('lying');
    expect(checked.concern).toBe('low');

    // Also filters judgemental words (I11)
    const kind = crossCheckNoteWithPose(
      {
        activity: 'looks confused',
        posture: 'sitting',
        concern: 'none',
        summary: 'Appears lazy on the sofa.',
      },
      'sitting',
    );
    expect(kind.activity).toBe('sitting');
    expect(kind.summary.toLowerCase()).not.toContain('lazy');
  });

  it('poseOnlyNoteDraft produces calm factual copy', () => {
    const d = poseOnlyNoteDraft('sitting', 'kitchen');
    expect(d.activity).toBe('sitting');
    expect(d.summary).toBe('Sitting in the kitchen.');
    expect(d.concern).toBe('none');
  });

  it('NoteWriter merges consecutive heartbeats while visible, writes ONE "No one in view" after 10s empty, and NO heartbeats while empty', async () => {
    const repos = createMemoryRepos();
    const homeId = 'home-1';
    const extendSpy = vi.spyOn(repos.notes, 'extend');

    const writer = new NoteWriter({
      repos,
      homeId,
      heartbeatMs: 5 * 60_000,
      emptyThresholdMs: 10_000,
    });

    const epoch0 = 1_764_400_000_000;

    // 1. Person arrives sitting on the sofa
    const id1 = await writer.onEvent(
      { type: 'person_arrived', trackId: 't1', t: 0, zone: 'sofa', posture: 'sitting' },
      { epochMs: epoch0 },
    );
    expect(id1).toBeTruthy();

    // 2. Heartbeat at +5 min -> same activity + zone -> extends id1 instead of creating new doc!
    const id2 = await writer.tick(5 * 60_000, epoch0 + 5 * 60_000);
    expect(id2).toBe(id1);
    expect(extendSpy).toHaveBeenCalledTimes(1);

    // 3. Person leaves at +6 min
    await writer.onEvent(
      { type: 'person_left', trackId: 't1', t: 6 * 60_000, zone: 'hallway' },
      { epochMs: epoch0 + 6 * 60_000 },
    );

    // 5 seconds empty -> not yet 10 s
    expect(await writer.tick(6 * 60_000 + 5_000, epoch0 + 6 * 60_000 + 5_000)).toBeNull();

    // 10 seconds empty -> writes ONE "No one in view" note
    const emptyId = await writer.tick(6 * 60_000 + 10_000, epoch0 + 6 * 60_000 + 10_000);
    expect(emptyId).toBeTruthy();
    expect(emptyId).not.toBe(id1);

    // 15 min, 30 min empty -> NO heartbeats while empty!
    expect(await writer.tick(21 * 60_000, epoch0 + 21 * 60_000)).toBeNull();
    expect(await writer.tick(36 * 60_000, epoch0 + 36 * 60_000)).toBeNull();

    // Collect all written notes
    let allNotes: WithId<NoteDoc>[] = [];
    const unsub = repos.notes.watchRange(homeId, 0, Number.MAX_SAFE_INTEGER, (list) => {
      allNotes = list;
    });
    unsub();

    expect(allNotes).toHaveLength(2);
    expect(allNotes[0]!.activity).toBe('sitting');
    expect(allNotes[0]!.untilAt).toBe(epoch0 + 5 * 60_000);
    expect(allNotes[1]!.activity).toBe('No one in view');
    expect(allNotes[1]!.summary).toContain('hallway');
  });
});

it('writes observed events immediately and keeps two people separate through departures',async()=>{
 const repos=createMemoryRepos();const generate=vi.fn(()=>new Promise<never>(()=>{}));
 const writer=new NoteWriter({repos,homeId:'home',generateAiNote:generate,heartbeatMs:100,emptyThresholdMs:50});
 let notes:WithId<NoteDoc>[]=[];const stop=repos.notes.watchRange('home',0,99999,n=>{notes=n;});
 for(const trackId of ['A','B'])await writer.onEvent({type:'person_arrived',trackId,t:0,detectedAt:1000,posture:'sitting'});
 expect(generate).not.toHaveBeenCalled();expect(notes).toHaveLength(2);
 await writer.tick(101,1101,{personVisible:true,subjects:[{trackId:'A',posture:'sitting'},{trackId:'B',posture:'sitting'}]});
 expect(notes).toHaveLength(2);expect(new Set(notes.map(n=>n.trackId))).toEqual(new Set(['A','B']));
 await writer.onEvent({type:'person_left',trackId:'A',t:110,detectedAt:1110});
 await writer.tick(170,1170);
 expect(notes.some(n=>n.activity==='No one in view')).toBe(false);stop();
});

it('writes accurate zone_exit, scene absence (without trackId=home), and backstop notes', async () => {
  const repos = createMemoryRepos();
  const writer = new NoteWriter({ repos, homeId: 'home-2', heartbeatMs: 60_000, emptyThresholdMs: 10_000 });
  let notes: WithId<NoteDoc>[] = [];
  const stop = repos.notes.watchRange('home-2', 0, Number.MAX_SAFE_INTEGER, (list) => {
    notes = list;
  });

  await writer.onEvent({ type: 'zone_entry', trackId: 'p1', t: 1000, detectedAt: 10_000, zone: 'kitchen', posture: 'standing' });
  await writer.onEvent({ type: 'zone_exit', trackId: 'p1', t: 2000, detectedAt: 20_000, zone: 'kitchen', posture: 'standing' });
  await writer.onEvent({ type: 'no_movement', trackId: 'p1', t: 3000, detectedAt: 30_000, zone: 'living_room', posture: 'lying' });
  await writer.onEvent({ type: 'absence', trackId: 'home', t: 4000, detectedAt: 40_000, zone: 'doorway' });

  expect(notes.find((n) => n.activity === 'entered kitchen')?.summary).toBe('Entered the kitchen.');
  const exitNote = notes.find((n) => n.activity === 'left kitchen');
  expect(exitNote?.summary).toBe('Left the kitchen.');
  const noMoveNote = notes.find((n) => n.activity === 'no movement after fall');
  expect(noMoveNote?.concern).toBe('high');
  const absNote = notes.find((n) => n.activity === 'not seen for a while');
  expect(absNote?.trackId).toBeUndefined();
  expect(absNote?.summary).toContain('doorway');
  stop();
});

it('runs early on-device AI note enrichment via firstAiNoteDelayMs on tick without blocking person_arrived', async () => {
  const repos = createMemoryRepos();
  const generateAiNote = vi.fn(async () => ({
    note: { activity: 'reading a book', posture: 'sitting' as const, concern: 'none' as const, summary: 'Reading comfortably on the sofa.' },
    route: 'on_device' as const,
    latencyMs: 320,
  }));
  const writer = new NoteWriter({
    repos,
    homeId: 'home-3',
    heartbeatMs: 300_000,
    firstAiNoteDelayMs: 15_000,
    generateAiNote,
  });
  let notes: WithId<NoteDoc>[] = [];
  const stop = repos.notes.watchRange('home-3', 0, Number.MAX_SAFE_INTEGER, (list) => {
    notes = list;
  });

  await writer.onEvent({ type: 'person_arrived', trackId: 'p1', t: 0, detectedAt: 100_000, posture: 'sitting', zone: 'sofa' });
  expect(generateAiNote).not.toHaveBeenCalled();

  await writer.tick(15_000, 115_000, {
    personVisible: true,
    posture: 'sitting',
    zone: 'sofa',
    subjects: [{ trackId: 'p1', posture: 'sitting', zone: 'sofa' }],
  });
  expect(generateAiNote).toHaveBeenCalledTimes(1);
  expect(notes.some((n) => n.source === 'on_device' && n.activity === 'reading a book')).toBe(true);
  stop();
});
