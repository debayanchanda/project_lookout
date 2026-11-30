/**
 * Structured output schemas for every Lookout AI task.
 *
 * Each task exposes three synchronized definitions:
 *  - `firebase`: Firebase AI Logic `Schema` (used in `inCloudParams.generationConfig.responseSchema`)
 *  - `jsonSchema`: Plain JSON Schema (used in Chrome Prompt API `onDeviceParams.promptOptions.responseConstraint`)
 *  - `zod`: Strict runtime Zod validator (used by `parseOutput`)
 *
 * Field names strictly follow spec §8.8, §9.2, §29.3, and CONTRACT §7.2
 * (`ask` uses `{ answer, noteTimes, confidence }`).
 */
import { Schema, type ObjectSchema } from 'firebase/ai';
import { z, type ZodType } from 'zod';
import type { Concern, Posture, RouteStep } from '@contract/types';
import type {
  AiTaskName,
  AskOutput,
  CompiledRule,
  DayOfWeek,
  FallCheckOutput,
  FallScene,
  NoteOutput,
  RuleClause,
  RuleEventType,
  RuleSchedule,
  SummaryOutput,
  VisualRuleOutput,
} from '@/types/app';

export type {
  AiTaskName,
  AskOutput,
  CompiledRule,
  Concern,
  DayOfWeek,
  FallCheckOutput,
  FallScene,
  NoteOutput,
  Posture,
  RuleClause,
  RuleEventType,
  RuleSchedule,
  SummaryOutput,
  VisualRuleOutput,
};

export interface ZoneSuggestionItem {
  name: string;
  type: 'normal' | 'bed' | 'sofa' | 'exit' | 'ignore';
  points?: Array<{ x: number; y: number }>;
  box_2d?: [number, number, number, number];
  confidence: 'confident' | 'uncertain';
}
export interface ZoneSuggestionOutput {
  zones: ZoneSuggestionItem[];
}
const zoneSuggestionZod: ZodType<ZoneSuggestionOutput> = z.object({
  zones: z.array(
    z.object({
      name: z.string().min(1).max(80),
      type: z.enum(['normal', 'bed', 'sofa', 'exit', 'ignore']),
      points: z.array(
        z.object({ x: z.number().finite().min(0).max(1), y: z.number().finite().min(0).max(1) }).strict(),
      ).min(3).max(8).optional(),
      box_2d: z.tuple([
        z.number().finite().min(0).max(1000),
        z.number().finite().min(0).max(1000),
        z.number().finite().min(0).max(1000),
        z.number().finite().min(0).max(1000),
      ]).optional(),
      confidence: z.enum(['confident', 'uncertain']),
    }).strict().refine(
      (item) => Boolean((item.points && item.points.length >= 3) || item.box_2d),
      { message: 'Zone must include points or box_2d' },
    ),
  ).max(8),
}).strict();
const zoneSuggestionFirebase = Schema.object({properties:{zones:Schema.array({items:Schema.object({properties:{
  name:Schema.string(),type:Schema.enumString({enum:['normal','bed','sofa','exit','ignore']}),
  points:Schema.array({items:Schema.object({properties:{x:Schema.number(),y:Schema.number()}})}),
  confidence:Schema.enumString({enum:['confident','uncertain']}),
}})})}});
const zoneSuggestionJson = {type:'object',properties:{zones:{type:'array',maxItems:8,items:{type:'object',properties:{
  name:{type:'string'},type:{type:'string',enum:['normal','bed','sofa','exit','ignore']},
  points:{type:'array',minItems:3,maxItems:8,items:{type:'object',properties:{x:{type:'number',minimum:0,maximum:1},y:{type:'number',minimum:0,maximum:1}},required:['x','y'],additionalProperties:false}},
  confidence:{type:'string',enum:['confident','uncertain']},
},required:['name','type','points','confidence'],additionalProperties:false}}},required:['zones'],additionalProperties:false};

export interface TaskOutputMap {
  zoneSuggestion: ZoneSuggestionOutput;
  fallCheck: FallCheckOutput;
  visualRule: VisualRuleOutput;
  note: NoteOutput;
  ruleCompile: CompiledRule;
  ask: AskOutput;
  summary: SummaryOutput;
}

export const TASK_TO_ROUTE_TASK: Record<AiTaskName, RouteStep['task']> = {
  zoneSuggestion: 'zone_suggestion',
  fallCheck: 'fall_check',
  visualRule: 'visual_rule',
  note: 'note',
  ruleCompile: 'rule_compile',
  ask: 'ask',
  summary: 'summary',
};

export const FALL_SCENES = [
  'fallen',
  'sat_down_on_purpose',
  'lying_in_bed_or_sofa',
  'unclear',
  'no_person',
] as const satisfies readonly FallScene[];

export const VISUAL_ANSWERS = ['yes', 'no', 'unclear'] as const;

export const POSTURES = [
  'standing',
  'sitting',
  'lying',
  'bending',
  'walking',
  'unclear',
] as const satisfies readonly Posture[];

export const CONCERNS = ['none', 'low', 'high'] as const satisfies readonly Concern[];

export const RULE_EVENT_TYPES = [
  'person_present',
  'zone_entry',
  'zone_exit',
  'possible_fall',
  'help_gesture',
  'absence',
  'still_too_long',
  'zone_dwell',
  'left_through',
  'arrived_through',
  'activity',
  'posture',
  'zone_empty',
  'visual_check',
] as const satisfies readonly RuleEventType[];

export const RULE_COUNT_OPS = ['track', 'more_than', 'at_least', 'fewer_than'] as const;

/** Activities a rule may name (see src/activity/types.ts). */
export const RULE_ACTIVITY_KINDS = [
  'eating_or_drinking', 'phone_call', 'using_phone', 'reading', 'using_computer',
  'watching_tv', 'resting_possibly_asleep',
] as const;

/** Postures and stances a rule may name. */
export const RULE_POSTURES = [
  'standing', 'sitting', 'lying', 'bending', 'walking', 'reclining', 'kneeling', 'squatting',
] as const;

export const DAYS_OF_WEEK = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const satisfies readonly DayOfWeek[];

export const ASK_CONFIDENCES = ['found', 'partial', 'not_found'] as const;

export interface TaskSchemaBundle<T> {
  firebase: ObjectSchema;
  jsonSchema: Record<string, unknown>;
  zod: ZodType<T>;
}

// ---------- 1. fallCheck ----------

const fallCheckZod: ZodType<FallCheckOutput> = z
  .object({
    scene: z.enum(FALL_SCENES),
    reason: z.string().min(1),
  })
  .strict();

const fallCheckFirebase = Schema.object({
  properties: {
    scene: Schema.enumString({
      enum: [...FALL_SCENES],
      description: 'Classification of the scene in the image.',
    }),
    reason: Schema.string({
      description: 'Brief factual explanation in English (at most 20 words).',
    }),
  },
});

const fallCheckJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    scene: {
      type: 'string',
      enum: [...FALL_SCENES],
    },
    reason: {
      type: 'string',
    },
  },
  required: ['scene', 'reason'],
  additionalProperties: false,
};

// ---------- 2. visualRule ----------

const visualRuleZod: ZodType<VisualRuleOutput> = z
  .object({
    answer: z.enum(VISUAL_ANSWERS),
    reason: z.string().min(1),
  })
  .strict();

const visualRuleFirebase = Schema.object({
  properties: {
    answer: Schema.enumString({
      enum: [...VISUAL_ANSWERS],
      description: 'Yes, no, or unclear answer to the visual question.',
    }),
    reason: Schema.string({
      description: 'Brief factual explanation in English (at most 20 words).',
    }),
  },
});

const visualRuleJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    answer: {
      type: 'string',
      enum: [...VISUAL_ANSWERS],
    },
    reason: {
      type: 'string',
    },
  },
  required: ['answer', 'reason'],
  additionalProperties: false,
};

// ---------- 3. note ----------

const noteZod: ZodType<NoteOutput> = z
  .object({
    activity: z.string().min(1),
    posture: z.enum(POSTURES),
    concern: z.enum(CONCERNS),
    summary: z.string().min(1),
  })
  .strict();

const noteFirebase = Schema.object({
  properties: {
    activity: Schema.string({
      description: 'Short factual activity phrase (at most 6 words).',
    }),
    posture: Schema.enumString({
      enum: [...POSTURES],
      description: 'Visible body posture.',
    }),
    concern: Schema.enumString({
      enum: [...CONCERNS],
      description: 'Safety concern level.',
    }),
    summary: Schema.string({
      description: 'Brief kind factual description (at most 20 words).',
    }),
  },
});

const noteJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    activity: { type: 'string' },
    posture: { type: 'string', enum: [...POSTURES] },
    concern: { type: 'string', enum: [...CONCERNS] },
    summary: { type: 'string' },
  },
  required: ['activity', 'posture', 'concern', 'summary'],
  additionalProperties: false,
};

// ---------- 4. ruleCompile ----------

const ruleScheduleZod: ZodType<RuleSchedule> = z
  .object({
    all_day: z.boolean(),
    start_hhmm: z.string().nullable(),
    end_hhmm: z.string().nullable(),
    days: z.array(z.enum(DAYS_OF_WEEK)),
  })
  .strict();

const ruleClauseZod: ZodType<RuleClause> = z
  .object({
    event_type: z.enum(RULE_EVENT_TYPES),
    zone_name: z.string().nullable(),
    schedule: ruleScheduleZod,
    duration_min: z.number().nullable(),
    visual_question: z.string().nullable(),
    // Optional so drafts from older prompts/models still parse.
    activity_kind: z.string().nullable().optional(),
    posture: z.string().nullable().optional(),
    count: z.object({ op: z.enum(RULE_COUNT_OPS), n: z.number().nullable() }).strict().nullable().optional(),
    person: z.string().nullable().optional(),
  })
  .strict();

const ruleCompileZod: ZodType<CompiledRule> = z
  .object({
    clauses: z.array(ruleClauseZod),
    ambiguities: z.array(z.string()),
    unsupported: z.array(z.string()),
    human_summary: z.string(),
  })
  .strict();

const ruleCompileFirebase = Schema.object({
  properties: {
    clauses: Schema.array({
      items: Schema.object({
        properties: {
          event_type: Schema.enumString({
            enum: [...RULE_EVENT_TYPES],
          }),
          zone_name: Schema.string({ nullable: true }),
          schedule: Schema.object({
            properties: {
              all_day: Schema.boolean(),
              start_hhmm: Schema.string({ nullable: true }),
              end_hhmm: Schema.string({ nullable: true }),
              days: Schema.array({
                items: Schema.enumString({ enum: [...DAYS_OF_WEEK] }),
              }),
            },
          }),
          duration_min: Schema.number({ nullable: true }),
          visual_question: Schema.string({ nullable: true }),
          activity_kind: Schema.string({ nullable: true }),
          posture: Schema.string({ nullable: true }),
          count: Schema.object({
            nullable: true,
            properties: {
              op: Schema.enumString({ enum: [...RULE_COUNT_OPS] }),
              n: Schema.number({ nullable: true }),
            },
          }),
          person: Schema.string({ nullable: true }),
        },
        optionalProperties: ['activity_kind', 'posture', 'count', 'person'],
      }),
    }),
    ambiguities: Schema.array({
      items: Schema.string(),
      description: 'Clarifying questions for ambiguous parts of the request.',
    }),
    unsupported: Schema.array({
      items: Schema.string(),
      description: 'Unsupported parts of the request explained kindly.',
    }),
    human_summary: Schema.string({
      description: 'Plain-English summary of what the rule will alert on.',
    }),
  },
});

const ruleCompileJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    clauses: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          event_type: { type: 'string', enum: [...RULE_EVENT_TYPES] },
          zone_name: { type: ['string', 'null'] },
          schedule: {
            type: 'object',
            properties: {
              all_day: { type: 'boolean' },
              start_hhmm: { type: ['string', 'null'] },
              end_hhmm: { type: ['string', 'null'] },
              days: {
                type: 'array',
                items: { type: 'string', enum: [...DAYS_OF_WEEK] },
              },
            },
            required: ['all_day', 'start_hhmm', 'end_hhmm', 'days'],
            additionalProperties: false,
          },
          duration_min: { type: ['number', 'null'] },
          visual_question: { type: ['string', 'null'] },
          activity_kind: { type: ['string', 'null'] },
          posture: { type: ['string', 'null'] },
          count: {
            type: ['object', 'null'],
            properties: {
              op: { type: 'string', enum: [...RULE_COUNT_OPS] },
              n: { type: ['number', 'null'] },
            },
            required: ['op', 'n'],
            additionalProperties: false,
          },
          person: { type: ['string', 'null'] },
        },
        required: [
          'event_type',
          'zone_name',
          'schedule',
          'duration_min',
          'visual_question',
          'activity_kind',
          'posture',
          'count',
          'person',
        ],
        additionalProperties: false,
      },
    },
    ambiguities: { type: 'array', items: { type: 'string' } },
    unsupported: { type: 'array', items: { type: 'string' } },
    human_summary: { type: 'string' },
  },
  required: ['clauses', 'ambiguities', 'unsupported', 'human_summary'],
  additionalProperties: false,
};

// ---------- 5. ask (CONTRACT §7.2) ----------

const askZod: ZodType<AskOutput> = z
  .object({
    answer: z.string().min(1),
    noteTimes: z.array(z.string()),
    confidence: z.enum(ASK_CONFIDENCES),
  })
  .strict();

const askFirebase = Schema.object({
  properties: {
    answer: Schema.string({
      description: 'Brief kind answer in English (at most 60 words).',
    }),
    noteTimes: Schema.array({
      items: Schema.string(),
      description: 'Cited note times in "HH:MM" home time.',
    }),
    confidence: Schema.enumString({
      enum: [...ASK_CONFIDENCES],
      description: 'Whether the notes contained the answer.',
    }),
  },
});

const askJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    noteTimes: {
      type: 'array',
      items: { type: 'string' },
    },
    confidence: {
      type: 'string',
      enum: [...ASK_CONFIDENCES],
    },
  },
  required: ['answer', 'noteTimes', 'confidence'],
  additionalProperties: false,
};

// ---------- 6. summary ----------

const summaryZod: ZodType<SummaryOutput> = z
  .object({
    headline: z.string().min(1),
    bullets: z.array(z.string()).max(6),
    concerns: z.array(z.string()),
  })
  .strict();

const summaryFirebase = Schema.object({
  properties: {
    headline: Schema.string({
      description: 'One-sentence headline summarising the day.',
    }),
    bullets: Schema.array({
      items: Schema.string(),
      maxItems: 6,
      description: 'Up to 6 short factual highlights.',
    }),
    concerns: Schema.array({
      items: Schema.string(),
      description: 'Any alerts, gaps, or concerns to follow up on.',
    }),
  },
});

const summaryJsonSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    bullets: {
      type: 'array',
      items: { type: 'string' },
      maxItems: 6,
    },
    concerns: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['headline', 'bullets', 'concerns'],
  additionalProperties: false,
};

// ---------- Exported registry & parser ----------

export const schemas: { [K in AiTaskName]: TaskSchemaBundle<TaskOutputMap[K]> } = {
  zoneSuggestion: {firebase:zoneSuggestionFirebase,jsonSchema:zoneSuggestionJson,zod:zoneSuggestionZod},
  fallCheck: {
    firebase: fallCheckFirebase,
    jsonSchema: fallCheckJsonSchema,
    zod: fallCheckZod,
  },
  visualRule: {
    firebase: visualRuleFirebase,
    jsonSchema: visualRuleJsonSchema,
    zod: visualRuleZod,
  },
  note: {
    firebase: noteFirebase,
    jsonSchema: noteJsonSchema,
    zod: noteZod,
  },
  ruleCompile: {
    firebase: ruleCompileFirebase,
    jsonSchema: ruleCompileJsonSchema,
    zod: ruleCompileZod,
  },
  ask: {
    firebase: askFirebase,
    jsonSchema: askJsonSchema,
    zod: askZod,
  },
  summary: {
    firebase: summaryFirebase,
    jsonSchema: summaryJsonSchema,
    zod: summaryZod,
  },
};

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  return match ? match[1]!.trim() : trimmed;
}

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

/**
 * Parses and strictly validates raw model text against the task's Zod schema.
 * Strips optional markdown ```json fences. Never throws.
 */
export function parseOutput<T extends AiTaskName>(
  task: T,
  text: string,
): ParseResult<TaskOutputMap[T]> {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { ok: false, error: 'Empty model output' };
  }

  // Bound validation work before parsing untrusted model output.
  if (text.length > 64_000) return {ok:false,error:'Model output exceeds 64 KB'};
  const cleaned = stripCodeFences(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Invalid JSON: ${msg}` };
  }

  const result = schemas[task].zod.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    return { ok: false, error: `Schema validation failed: ${issues}` };
  }

  return { ok: true, value: result.data as TaskOutputMap[T] };
}
