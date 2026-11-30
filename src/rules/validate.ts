/**
 * Deterministic post-LLM code validation for compiled plain-English rules (§9.2).
 *
 * Ensures zones exist, schedules parse and don't degenerate, durations stay
 * within safe bounds, and visual questions never request disallowed inferences
 * (identity, age, gender, ethnicity, health/emotion diagnosis, medication, audio).
 */
import type { Zone } from '@contract/types';
import type { CompiledRule, RuleClause } from '@/types/app';
import { RULE_ACTIVITY_KINDS, RULE_COUNT_OPS, RULE_POSTURES } from '@/ai/schemas';
import { parseHHMM } from './schedule';

/** Event types that only make sense for a named area. */
const AREA_EVENTS = new Set<RuleClause['event_type']>(['zone_entry', 'zone_exit', 'zone_dwell', 'left_through', 'arrived_through', 'zone_empty']);

function areaKey(name: string): string {
  return name.toLowerCase()
    .replace(/[_\-]+/g, ' ')
    .replace(/[^a-z0-9 ]+/g, '')
    .replace(/\b(the|my|her|his|their|area|zone|box)\b/g, ' ')
    .split(/\s+/).filter(Boolean)
    .map(w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .join(' ');
}

/**
 * Resolves a name the caregiver (or the model) used for an area to a drawn zone:
 * exact match, then the same words ignoring case/plurals/"the", then a unique area whose
 * name contains the words (e.g. "bathroom" -> "bathroom door"). Ambiguous names return
 * every candidate so the caregiver can pick.
 */
export function resolveAreaName(name: string, zones: Zone[]): { match: string | null; candidates: string[] } {
  const exact = zones.find(z => z.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (exact) return { match: exact.name, candidates: [exact.name] };
  const key = areaKey(name);
  if (!key) return { match: null, candidates: [] };
  const same = zones.filter(z => areaKey(z.name) === key);
  if (same.length === 1) return { match: same[0]!.name, candidates: [same[0]!.name] };
  const words = key.split(' ');
  const containing = zones.filter(z => {
    const zk = areaKey(z.name);
    return words.every(w => zk.split(' ').includes(w)) || zk.split(' ').every(w => words.includes(w));
  });
  if (containing.length === 1) return { match: containing[0]!.name, candidates: [containing[0]!.name] };
  return { match: null, candidates: containing.map(z => z.name) };
}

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
/** Event types that describe the room or nobody at all, so they cannot be about one person. */
const NO_PERSON_EVENTS = new Set<RuleClause['event_type']>(['absence', 'still_too_long', 'zone_empty']);

/**
 * Validates and normalizes a compiled rule. `people` are names enrolled by face
 * recognition; when given, a clause's person must be one of them.
 */
export function validateCompiled(compiled: CompiledRule, zones: Zone[], people?: string[]): CompiledRule {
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
    // 1. Zone validation (tolerant: "bathroom" finds "bathroom door")
    if (clause.zone_name !== null && clause.zone_name !== undefined && clause.zone_name.trim() !== '') {
      const canonical = zoneByLower.get(clause.zone_name.trim().toLowerCase());
      const resolved = canonical ? { match: canonical, candidates: [canonical] } : resolveAreaName(clause.zone_name, zones);
      if (resolved.match) {
        clause.zone_name = resolved.match;
      } else if (resolved.candidates.length > 1) {
        ambiguities.push(`Which area did you mean by '${clause.zone_name}': ${resolved.candidates.join(' or ')}?`);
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

    // 1a. Person (face recognition): only enrolled names, only for events about a person.
    const person = (clause.person ?? '').trim();
    if (!person) {
      clause.person = null;
    } else if (NO_PERSON_EVENTS.has(clause.event_type)) {
      ambiguities.push(`This kind of rule watches the room, not one person. Should it apply to anyone instead of ${person}?`);
    } else if (people) {
      const match = people.find(p => p.trim().toLowerCase() === person.toLowerCase());
      if (match) {
        clause.person = match;
      } else {
        ambiguities.push(people.length
          ? `Nobody called '${person}' is enrolled. Pick: ${people.join(', ')}, or enroll their face first.`
          : `Nobody is enrolled yet. Enroll ${person}'s face in People first, or make the rule for anyone.`);
      }
    }

    // 1b. Rule kinds that need an area, a duration, a posture, an activity or a count.
    if (AREA_EVENTS.has(clause.event_type) && !clause.zone_name) {
      ambiguities.push(zoneList.length > 0
        ? `Which area should this use? Pick: ${zoneList.join(', ')}.`
        : 'This rule needs an area. Draw it first in the zone editor.');
    }
    if (clause.event_type === 'zone_dwell' && (clause.duration_min === null || !Number.isFinite(clause.duration_min))) {
      ambiguities.push(`How many minutes in ${clause.zone_name ?? 'the area'} should count?`);
    }
    if (clause.event_type === 'zone_empty' && (clause.duration_min === null || !Number.isFinite(clause.duration_min))) {
      ambiguities.push(`After how many minutes with nobody at ${clause.zone_name ?? 'the area'} should this alert?`);
    }
    if (clause.event_type === 'posture') {
      const p = (clause.posture ?? '').trim().toLowerCase();
      if (!(RULE_POSTURES as readonly string[]).includes(p)) {
        ambiguities.push(`Which posture: ${RULE_POSTURES.join(', ')}?`);
      } else {
        clause.posture = p;
      }
    } else {
      clause.posture = null;
    }
    if (clause.event_type === 'visual_check') {
      // Open-vocabulary: any short label, plus a yes/no question the AI can answer.
      const label = (clause.activity_kind ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
      const q = (clause.visual_question ?? '').trim();
      if (!q) {
        ambiguities.push('What should the camera look for? Describe it as a yes/no question, e.g. "Is the person knitting?"');
      }
      clause.activity_kind = label || (q ? q.toLowerCase().replace(/^(is|are|does|do)\s+(the\s+)?(person|someone|she|he|they)\s+/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) : null);
    } else if (clause.event_type === 'activity') {
      const a = (clause.activity_kind ?? '').trim().toLowerCase();
      if (!(RULE_ACTIVITY_KINDS as readonly string[]).includes(a)) {
        ambiguities.push(`Which activity: ${RULE_ACTIVITY_KINDS.map(k => k.replace(/_/g, ' ')).join(', ')}?`);
      } else {
        clause.activity_kind = a;
      }
    } else {
      clause.activity_kind = null;
    }
    if (clause.count) {
      const { op, n } = clause.count;
      if (!(RULE_COUNT_OPS as readonly string[]).includes(op)) {
        ambiguities.push('Should this just count, or alert above / below a number?');
      } else if (op !== 'track' && (n === null || !Number.isInteger(n) || n < (op === 'more_than' ? 0 : 1) || n > 1000)) {
        ambiguities.push('What number should the count be compared with (1–1000)?');
      } else if (op === 'track') {
        clause.count = { op, n: null };
      }
    } else {
      clause.count = null;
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

    // 3. Duration bounds for timed kinds
    if ((clause.event_type === 'zone_dwell' || clause.event_type === 'posture' || clause.event_type === 'left_through' ||
        clause.event_type === 'zone_empty') &&
        clause.duration_min !== null && Number.isFinite(clause.duration_min) &&
        (clause.duration_min < 1 || clause.duration_min > 720)) {
      ambiguities.push(`Duration must be between 1 and 720 minutes (got ${clause.duration_min}).`);
    }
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

  // A visual check whose question was refused (identity, health, ...) has nothing left to ask.
  const usable = clauses.filter(c => c.event_type !== 'visual_check' || Boolean(c.visual_question?.trim()));

  return {
    clauses: usable,
    ambiguities: dedupe(ambiguities),
    unsupported: dedupe(unsupported),
    human_summary: compiled.human_summary ?? '',
  };
}
