import { describe, expect, it } from 'vitest';
import type { NoteDoc, RollupDoc } from '@contract/types';
import { homeWallClockToEpochMs } from './timeParse';
import { buildAskContext } from './askContext';

const tz = 'Asia/Kolkata';
const at = (h: number, m: number) => homeWallClockToEpochMs(2026, 11, 29, h, m, 0, tz);

function makeNote(h1: number, m1: number, h2: number, m2: number, zone: string, activity: string): NoteDoc {
  return {
    detectedAt: at(h1, m1),
    untilAt: at(h2, m2),
    serverAt: { seconds: Math.floor(at(h1, m1) / 1000), nanoseconds: 0 },
    activity,
    posture: 'sitting',
    zone,
    concern: 'none',
    summary: activity,
    source: 'on_device',
  };
}

describe('timeline/askContext', () => {
  const now = at(15, 0);
  const fullDay = { from: at(0, 0), to: at(23, 59) };

  it('produces exact CONTRACT §7.1 format with en-dash time ranges and earlier rollups', () => {
    const notes: NoteDoc[] = [
      makeNote(12, 35, 12, 58, 'kitchen', 'eating at the table'),
      makeNote(13, 5, 14, 10, 'sofa', 'sitting, watching TV'),
    ];
    const rollups: RollupDoc[] = [
      { hourStart: at(8, 0), text: 'Up and about, made breakfast.', source: 'on_device' },
      { hourStart: at(14, 0), text: 'Resting on the sofa.', source: 'on_device' },
    ];

    const ctx = buildAskContext(notes, rollups, fullDay, tz, 3000, now);
    expect(ctx.usedRollupsOnly).toBe(false);
    expect(ctx.overBudget).toBe(false);
    expect(ctx.text).toBe(
      [
        'Home time zone: Asia/Kolkata. Today is Sun 29 Nov.',
        'Notes (time range | zone | activity | concern):',
        '12:35\u201312:58 | kitchen | eating at the table | none',
        '13:05\u201314:10 | sofa | sitting, watching TV | none',
        'Hourly summaries for earlier periods:',
        '08:00 | Up and about, made breakfast.',
      ].join('\n'),
    );
    expect(ctx.tokens).toBe(Math.ceil(ctx.text.length / 4));
  });

  it('drops raw notes and switches to rollups-only when over maxTokens', () => {
    const manyNotes: NoteDoc[] = [];
    for (let i = 0; i < 60; i++) {
      const h = 8 + Math.floor(i / 6);
      const m = (i % 6) * 10;
      manyNotes.push(
        makeNote(h, m, h, m + 5, 'kitchen', `preparing tea and snack number ${i} at the counter`),
      );
    }
    const rollups: RollupDoc[] = [
      { hourStart: at(8, 0), text: 'Quiet morning in the kitchen.', source: 'on_device' },
      { hourStart: at(12, 0), text: 'Had lunch at noon.', source: 'on_device' },
    ];

    const ctx = buildAskContext(manyNotes, rollups, fullDay, tz, 200, now);
    expect(ctx.usedRollupsOnly).toBe(true);
    expect(ctx.overBudget).toBe(false);
    expect(ctx.text).not.toContain('Notes (time range');
    expect(ctx.text).toContain('08:00 | Quiet morning in the kitchen.');
    expect(ctx.text).toContain('12:00 | Had lunch at noon.');
  });

  it('marks overBudget=true if even rollups-only exceeds maxTokens', () => {
    const rollups: RollupDoc[] = Array.from({ length: 12 }, (_, idx) => ({
      hourStart: at(8 + idx, 0),
      text: 'Detailed hourly summary of movements across kitchen, sofa, and hallway zones.',
      source: 'on_device',
    }));

    const ctx = buildAskContext([], rollups, fullDay, tz, 30, now);
    expect(ctx.usedRollupsOnly).toBe(true);
    expect(ctx.overBudget).toBe(true);
  });
});
