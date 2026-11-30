/**
 * Shared Ask context builder following CONTRACT.md §7.1 byte-for-byte format.
 *
 * Format:
 *   Home time zone: Asia/Kolkata. Today is Sun 29 Nov.
 *   Notes (time range | zone | activity | concern):
 *   12:35–12:58 | kitchen | eating at the table | none
 *   ...
 *   Hourly summaries for earlier periods:
 *   08:00 | Up and about, made breakfast.
 *
 * Token budget: estimates tokens as `Math.ceil(text.length / 4)`.
 * Over budget -> drop raw notes and use rollups only (`usedRollupsOnly: true`).
 * Still over budget -> `overBudget: true` (signalling caller to route to cloud).
 */
import type { NoteDoc, RollupDoc } from '@contract/types';
import { formatHomeDateHeading, formatHomeTime } from './timeParse';
import { noteDetailText } from './notes';

const EN_DASH = '\u2013';
const THREE_HOURS_MS = 3 * 3_600_000;
const ONE_HOUR_MS = 3_600_000;

export interface AskContextResult {
  text: string;
  tokens: number;
  usedRollupsOnly: boolean;
  overBudget: boolean;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function formatNoteLine(note: NoteDoc, tz: string): string {
  const start = formatHomeTime(note.detectedAt, tz);
  const end = formatHomeTime(note.untilAt, tz);
  const zone = note.zone?.trim() || 'room';
  // CONTRACT §7.1: observed details ride in the activity column, e.g.
  // "eating or drinking (cup in hand; very still)". Mobile builds the same suffix.
  const detail = noteDetailText(note.details);
  const who = note.personName ? `${note.personName}: ` : '';
  const activity = `${who}${detail ? `${note.activity} (${detail})` : note.activity}`;
  return `${start}${EN_DASH}${end} | ${zone} | ${activity} | ${note.concern}`;
}

function formatRollupLine(rollup: RollupDoc, tz: string): string {
  const hour = formatHomeTime(rollup.hourStart, tz);
  return `${hour} | ${rollup.text}`;
}

export function buildAskContext(
  notes: NoteDoc[],
  rollups: RollupDoc[],
  range: { from: number; to: number },
  tz: string,
  maxTokens: number,
  nowEpochMs?: number,
): AskContextResult {
  const refNow = nowEpochMs ?? Date.now();
  const heading = `Home time zone: ${tz}. Today is ${formatHomeDateHeading(refNow, tz)}.`;

  const rangeNotes = notes
    .filter((n) => n.untilAt >= range.from && n.detectedAt <= range.to)
    .sort((a, b) => a.detectedAt - b.detectedAt);

  const rangeRollups = rollups
    .filter((r) => r.hourStart + ONE_HOUR_MS > range.from && r.hourStart <= range.to)
    .sort((a, b) => a.hourStart - b.hourStart);

  // Earlier rollups: older than 3 hours relative to min(refNow, range.to), or all range rollups if no raw notes exist
  const cutoff = Math.min(refNow, range.to) - THREE_HOURS_MS;
  const earlierRollups =
    rangeNotes.length === 0
      ? rangeRollups
      : rangeRollups.filter((r) => r.hourStart <= cutoff);

  // 1. Full context (notes + earlier hourly summaries)
  const fullLines: string[] = [
    heading,
    'Notes (time range | zone | activity | concern):',
    ...(rangeNotes.length > 0
      ? rangeNotes.map((n) => formatNoteLine(n, tz))
      : ['(no notes in this time range)']),
  ];

  if (earlierRollups.length > 0) {
    fullLines.push('Hourly summaries for earlier periods:');
    for (const r of earlierRollups) {
      fullLines.push(formatRollupLine(r, tz));
    }
  }

  const fullText = fullLines.join('\n');
  const fullTokens = estimateTokens(fullText);

  if (fullTokens <= maxTokens) {
    return {
      text: fullText,
      tokens: fullTokens,
      usedRollupsOnly: false,
      overBudget: false,
    };
  }

  // 2. Over budget -> rollups only
  // Never replace relevant evidence with empty or out-of-range summaries.
  if (rangeRollups.length === 0 && rangeNotes.length > 0) {
    return { text: fullText, tokens: fullTokens, usedRollupsOnly: false, overBudget: true };
  }
  const fallbackRollups = rangeRollups;
  const rollupLines: string[] = [
    heading,
    'Hourly summaries for earlier periods:',
    ...(fallbackRollups.length > 0
      ? fallbackRollups.map((r) => formatRollupLine(r, tz))
      : ['(no hourly summaries available)']),
  ];

  const rollupText = rollupLines.join('\n');
  const rollupTokens = estimateTokens(rollupText);

  return {
    text: rollupText,
    tokens: rollupTokens,
    usedRollupsOnly: true,
    overBudget: rollupTokens > maxTokens,
  };
}
