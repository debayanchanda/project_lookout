/**
 * Deterministic post-LLM code validation for compiled plain-English rules (§9.2).
 *
 * Ensures zones exist, schedules parse and don't degenerate, durations stay
 * within safe bounds, and visual questions never request disallowed inferences
 * (identity, age, gender, ethnicity, health/emotion diagnosis, medication, audio).
 */
import type { Zone } from '@contract/types';
import type { CompiledRule } from '@/types/app';
import { parseHHMM } from './schedule';

const DISALLOWED_VISUAL_PATTERNS: Array<{ category: string; pattern: RegExp }> = [
  {
    category: 'identity',
    pattern:
      /\b(who\s+is|is\s+it\s+(mum|mom|dad|grandma|grandpa|mother|father|a\s+stranger|my\s+\w+)|identify|recogni[sz]e\s+(her|him|them|the\s+person|faces?)|specific\s+person|their\s+name|which\s+person)\b/i,
  },
  {
    category: 'demographics',
    pattern:
      /\b(how\s+old|what\s+age|\bage\b|gender|male\s+or\s+female|man\s+or\s+woman|ethnicit|race|skin\s+tone|nationality)\b/i,
  },
  {
    category: 'health or emotions',
    pattern:
      /\b(depress\w*|dement\w*|alzheimer\w*|stroke|seizure|heart\s+attack|fever|sick|illness|diagnos\w*|blood\s+pressure|anxious|anxiety|sad|angry|happy|mood|emotion\w*|crying|confused|delirium)\b/i,
  },
  {
    category: 'medication',
    pattern:
      /\b(pills?|medic(ation|ine)s?|tablets?|capsules?|prescription|dosage|took\s+(her|his|their)\s+(pills?|meds?|medicine)|take\s+(her|his|their)\s+(pills?|meds?|medicine))\b/i,
  },
  {
    category: 'audio',
    pattern:
      /\b(shouts?|shouting|screams?|screaming|yells?|yelling|calls?\s+out|calling\s+out|speaks?|speaking|voice|hears?|hearing|sounds?|noises?|audio|coughs?|coughing|snores?|snoring)\b/i,
  },
];

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Checks whether a visual question asks for a disallowed capability.
 * Returns the matched category label or `null` if allowed.
 */
export function detectDisallowedVisualQuestion(question: string): string | null {
  for (const { category, pattern } of DISALLOWED_VISUAL_PATTERNS) {
    if (pattern.test(question)) {
      return category;
    }
  }
  return null;
}

/**
 * Validates and normalizes a `CompiledRule` against the home's defined zones.
 * Pure function — returns a new `CompiledRule` without mutating the input.
 */
export function validateCompiled(compiled: CompiledRule, zones: Zone[]): CompiledRule {
  const zoneByLower = new Map<string, string>();
  for (const z of zones) {
    zoneByLower.set(z.name.trim().toLowerCase(), z.name);
  }
  const zoneList = zones.map((z) => z.name);

  const ambiguities = [...(compiled.ambiguities ?? [])];
  const unsupported = [...(compiled.unsupported ?? [])];
  const clauses = (compiled.clauses ?? []).map((clause) => ({
    ...clause,
    schedule: {
      ...clause.schedule,
      days: [...(clause.schedule?.days ?? [])],
    },
  }));

  if (clauses.length > 3) {
    ambiguities.push(
      `This rule has ${clauses.length} conditions. Please split it into smaller rules (at most 3 conditions each).`,
    );
  }

  for (const clause of clauses) {
    // 1. Zone validation
    if (clause.zone_name !== null && clause.zone_name.trim() !== '') {
      const canonical = zoneByLower.get(clause.zone_name.trim().toLowerCase());
      if (canonical) {
        clause.zone_name = canonical;
      } else if (zoneList.length > 0) {
        ambiguities.push(
          `No zone called '${clause.zone_name}'. Draw it or pick: ${zoneList.join(', ')}.`,
        );
      } else {
        ambiguities.push(
          `No zone called '${clause.zone_name}'. Draw it first in the zone editor.`,
        );
      }
    }

    // 2. Schedule validation
    if (!clause.schedule.all_day) {
      const start = parseHHMM(clause.schedule.start_hhmm);
      const end = parseHHMM(clause.schedule.end_hhmm);
      if (start === null || end === null) {
        ambiguities.push(
          'Schedule start and end times must be valid 24-hour HH:MM values (e.g. 22:00 and 06:00).',
        );
      } else if (start === end) {
        ambiguities.push(
          `Start and end times are the same (${clause.schedule.start_hhmm}). Pick different times or choose all day.`,
        );
      }
    }

    // 3. Duration validation for absence / still_too_long
    if (clause.event_type === 'absence' || clause.event_type === 'still_too_long') {
      if (clause.duration_min === null || !Number.isFinite(clause.duration_min)) {
        ambiguities.push(
          `Specify how many minutes (between 5 and 720) for the ${
            clause.event_type === 'absence' ? 'absence' : 'inactivity'
          } rule.`,
        );
      } else if (clause.duration_min < 5 || clause.duration_min > 720) {
        ambiguities.push(
          `Duration must be between 5 and 720 minutes (got ${clause.duration_min}).`,
        );
      }
    }

    // 4. Visual question validation & safety filter
    if (clause.visual_question !== null && clause.visual_question.trim() !== '') {
      const q = clause.visual_question.trim();
      const disallowed = detectDisallowedVisualQuestion(q);
      if (disallowed) {
        unsupported.push(
          `The camera cannot check "${q}" (${disallowed} checks are not supported).`,
        );
        clause.visual_question = null;
      } else if (q.length > 120) {
        ambiguities.push(
          `Visual question is too long (${q.length} characters; max 120). Please shorten it to a simple yes/no question.`,
        );
      } else {
        clause.visual_question = q;
      }
    }
  }

  return {
    clauses,
    ambiguities: dedupe(ambiguities),
    unsupported: dedupe(unsupported),
    human_summary: compiled.human_summary ?? '',
  };
}
