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
}

export interface CompileRuleResult {
  compiled: CompiledRule;
  state: RuleState;
  route: InferenceRoute;
  steps: RouteStep[];
}

export function buildRuleCompilePrompt(
  text: string,
  zones: Zone[],
  previousDraft?: CompiledRule,
  clarification?: string,
): string {
  const zoneSummary =
    zones.length > 0
      ? zones.map((z) => `${z.name} (${z.type})`).join(', ')
      : '(none drawn yet)';

  const lines: string[] = [
    'Compile the family safety rule below into structured clauses using ONLY supported camera events.',
    `Available home zones: ${zoneSummary}`,
    `Original rule request: "${text.trim()}"`,
  ];

  if (previousDraft) {
    lines.push(`Previous draft JSON: ${JSON.stringify(previousDraft)}`);
  }

  if (clarification && clarification.trim().length > 0) {
    lines.push(`Caregiver clarification: "${clarification.trim()}"`);
  }

  lines.push(
    'Supported event_types: person_present, zone_entry, zone_exit, possible_fall, help_gesture, absence, still_too_long.',
    'Do not guess missing zone names or times; put questions in ambiguities. Put identity, medication, audio, or health checks in unsupported.',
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
  );

  const res = await input.askText('ruleCompile', {
    prompt,
    origin: input.origin ?? 'hub',
  });

  const raw = coerceCompiledRule(res.value);
  const compiled = validateCompiled(raw, input.zones);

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
