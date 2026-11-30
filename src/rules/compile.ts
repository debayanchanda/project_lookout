/**
 * Single-turn plain-English rule compiler (§9.2).
 *
 * Re-sends the original text, available zones, and any previous draft +
 * caregiver clarification in a single prompt so it works cleanly on
 * single-turn on-device models (Gemini Nano) as well as cloud Gemini.
 */
import type { InferenceRoute, RouteStep, Zone } from '@contract/types';
import type { CompiledRule, RuleState } from '@/types/app';
import { validateCompiled } from './validate';

export type CompileAskTextFn = (
  task: 'ruleCompile',
  input: { prompt: string; origin: 'hub' | 'caregiver_device' },
) => Promise<{
  value?: unknown;
  route: InferenceRoute;
  steps: RouteStep[];
  latencyMs?: number;
}>;

export interface CompileRuleInput {
  text: string;
  zones: Zone[];
  previousDraft?: CompiledRule;
  clarification?: string;
  origin?: 'hub' | 'caregiver_device';
  askText: CompileAskTextFn;
  /** Names of people enrolled by face recognition (approved by a caregiver). */
  people?: string[];
}

export interface CompileRuleResult {
  compiled: CompiledRule;
  state: RuleState;
  route: InferenceRoute;
  steps: RouteStep[];
}

const ZONE_TYPE_TEXT: Record<string, string> = {
  normal: 'area', bed: 'bed', sofa: 'sofa', exit: 'doorway/exit', ignore: 'ignored area',
};

/** What each event means to the camera, and how counting works. Kept short for on-device models. */
export const RULE_GUIDE = [
  'event_type meanings:',
  'person_present = someone is seen (in zone_name if set).',
  'zone_entry / zone_exit = walks into / out of a visible area.',
  'left_through = leaves the camera view through an area, e.g. goes through the "bathroom door" into the bathroom; with duration_min = has not come back into view within duration_min.',
  'arrived_through = comes into view through an area, e.g. comes back out of the bathroom.',
  'zone_dwell = stays in an area for duration_min minutes.',
  'posture = takes a posture (duration_min null) or holds it for duration_min; posture is one of standing, sitting, lying, bending, walking, reclining, kneeling, squatting.',
  'activity = an activity is seen; activity_kind is one of eating_or_drinking, phone_call, using_phone, reading, using_computer, watching_tv, resting_possibly_asleep.',
  'zone_empty = nobody in an area for duration_min (e.g. "counter unattended for 10 minutes").',
  'visual_check = any other visible activity or state the lists above do not cover ("knitting", "watering plants", "the stove light is on"): put a short yes/no question about the person in visual_question ("Is the person knitting?") and a snake_case label in activity_kind ("knitting"). On-device AI asks it about once a minute; a note is written when it is seen. Never use it for identity, age, emotions, health or medication.',
  'absence = nobody seen for duration_min. still_too_long = no movement for duration_min. possible_fall, help_gesture are built in.',
  'For a door or exit area, "goes into the bathroom" or "bathroom visits" means left_through that door.',
  'count (else null): {"op":"track","n":null} just counts ("count", "how many times", "keep track");',
  '{"op":"more_than","n":N} alerts once when the count goes above N; {"op":"at_least","n":N} at N;',
  '{"op":"fewer_than","n":N} alerts at the end of the schedule window if the count stayed below N ("not by 10am" = fewer_than 1 with end_hhmm 10:00).',
  'Counts reset each schedule window (each day when all_day).',
  'person (else null): when the rule is about one recognized person ("when Mom eats"), their exact name from the people list. Use null for anyone. A person who is not in the list, strangers, or "who is it" requests go in unsupported/ambiguities, never in person. person cannot be used with absence, still_too_long, zone_empty.',
].join('\n');

/** Compact worked examples (areas: "bathroom door" doorway, "kitchen" area, "sofa" sofa). */
export const RULE_EXAMPLES = [
  'Examples (S = {"all_day":true,"start_hhmm":null,"end_hhmm":null,"days":[all 7]}):',
  '"Count bathroom visits" -> {"event_type":"left_through","zone_name":"bathroom door","schedule":S,"duration_min":null,"visual_question":null,"activity_kind":null,"posture":null,"count":{"op":"track","n":null}}',
  '"Tell me if she goes to the bathroom more than 4 times between 10pm and 6am" -> left_through "bathroom door", schedule 22:00-06:00, count {"op":"more_than","n":4}',
  '"Alert if she has not been in the kitchen by 11am" -> zone_entry "kitchen", schedule 05:00-11:00, count {"op":"fewer_than","n":1}',
  '"Alert if she is in the bathroom more than 30 minutes" -> left_through "bathroom door", duration_min 30 (use zone_dwell instead if the bathroom itself is a visible area)',
  '"Tell me if he lies on the sofa for over 2 hours" -> posture "lying", zone_name "sofa", duration_min 120',
  '"Let me know if no eating or drinking is seen by 1pm" -> activity, activity_kind "eating_or_drinking", schedule 06:00-13:00, count {"op":"fewer_than","n":1}',
  '"Alert if the cashier counter is unattended for more than 10 minutes" -> zone_empty "cashier counter", duration_min 10',
  '"Make a note when she is knitting" -> visual_check, activity_kind "knitting", visual_question "Is the person knitting?", count {"op":"track","n":null}',
  '"Notify me when Mom eats" (people: "Mom") -> activity, activity_kind "eating_or_drinking", person "Mom"',
].join('\n');

export function buildRuleCompilePrompt(
  text: string,
  zones: Zone[],
  previousDraft?: CompiledRule,
  clarification?: string,
  people: string[] = [],
): string {
  const zoneSummary =
    zones.length > 0
      ? zones.map((z) => `"${z.name}" (${ZONE_TYPE_TEXT[z.type] ?? z.type})`).join(', ')
      : '(none drawn yet)';

  const lines: string[] = [
    'Compile the family safety rule below into structured clauses using ONLY supported camera events.',
    `Areas drawn on the camera view (use these exact names in zone_name): ${zoneSummary}`,
    `People recognized by face (use these exact names in person; anyone else is null): ${people.length ? people.map(p => `"${p}"`).join(', ') : '(nobody enrolled)'}`,
    `Original rule request: "${text.trim()}"`,
  ];

  if (previousDraft) {
    lines.push(`Previous draft JSON: ${JSON.stringify(previousDraft)}`);
  }

  if (clarification && clarification.trim().length > 0) {
    lines.push(`Caregiver clarification: "${clarification.trim()}"`);
  }

  lines.push(RULE_GUIDE, RULE_EXAMPLES,
    'Do not guess missing area names or times; put questions in ambiguities. Put identity, medication, audio, or health checks in unsupported.',
  );

  return lines.join('\n');
}

function coerceCompiledRule(raw: unknown): CompiledRule {
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<CompiledRule>;
    return {
      clauses: Array.isArray(obj.clauses) ? obj.clauses : [],
      ambiguities: Array.isArray(obj.ambiguities)
        ? obj.ambiguities.filter((s): s is string => typeof s === 'string')
        : [],
      unsupported: Array.isArray(obj.unsupported)
        ? obj.unsupported.filter((s): s is string => typeof s === 'string')
        : [],
      human_summary: typeof obj.human_summary === 'string' ? obj.human_summary : '',
    };
  }

  return {
    clauses: [],
    ambiguities: ['Could not understand that rule. Please rephrase with a room/zone and time window.'],
    unsupported: [],
    human_summary: '',
  };
}

/**
 * Compiles plain-English rule text via the AI router, runs deterministic code
 * validation, and computes the resulting rule state.
 */
export async function compileRule(input: CompileRuleInput): Promise<CompileRuleResult> {
  const prompt = buildRuleCompilePrompt(
    input.text,
    input.zones,
    input.previousDraft,
    input.clarification,
    input.people ?? [],
  );

  const res = await input.askText('ruleCompile', {
    prompt,
    origin: input.origin ?? 'hub',
  });

  const raw = coerceCompiledRule(res.value);
  const compiled = validateCompiled(raw, input.zones, input.people);

  const hasAmbiguities = compiled.ambiguities.length > 0;
  const unsupportedOnly = compiled.clauses.length === 0 && compiled.unsupported.length > 0;
  const emptyRule = compiled.clauses.length === 0;

  const state: RuleState =
    hasAmbiguities || unsupportedOnly || emptyRule ? 'needs_clarification' : 'draft';

  return {
    compiled,
    state,
    route: res.route,
    steps: res.steps ?? [],
  };
}
