/**
 * Plain-English labels for compiled rule clauses (rule editor, sandbox, rule lists).
 */
import type { Zone } from '@contract/types';
import type { RuleClause, RuleCount, RuleEventType } from '@/types/app';

export const EVENT_TYPE_LABELS: Record<RuleEventType, string> = {
  person_present: 'Person present',
  zone_entry: 'Enters area',
  zone_exit: 'Leaves area',
  possible_fall: 'Possible fall',
  help_gesture: 'Help gesture',
  absence: 'No one seen',
  still_too_long: 'No movement',
  zone_dwell: 'Stays in area',
  left_through: 'Goes through (out of view)',
  arrived_through: 'Comes back through',
  activity: 'Activity',
  posture: 'Posture',
  zone_empty: 'Area unattended',
  visual_check: 'AI-checked activity',
};

export function describeCount(count: RuleCount | null | undefined, allDay: boolean): string | null {
  if (!count) return null;
  const per = allDay ? 'each day' : 'each time window';
  switch (count.op) {
    case 'track': return `Count ${per} (no alert)`;
    case 'more_than': return `Alert when more than ${count.n} ${per}`;
    case 'at_least': return `Alert at ${count.n} ${per}`;
    case 'fewer_than': return `Alert if fewer than ${count.n} by the end of ${allDay ? 'the day' : 'the window'}`;
    default: return null;
  }
}

/** Extra conditions on a clause besides event/area/schedule, as short phrases. */
export function clauseQualifiers(clause: RuleClause, opts: { includeDuration?: boolean } = {}): string[] {
  const out: string[] = [];
  if (clause.person) out.push(`only ${clause.person}`);
  if (clause.activity_kind) out.push(clause.activity_kind.replace(/_/g, ' '));
  if (clause.event_type === 'visual_check' && clause.visual_question) out.push(`asks: “${clause.visual_question}”`);
  if (clause.posture) out.push(clause.posture);
  const showDuration = opts.includeDuration !== false || clause.event_type === 'left_through';
  if (showDuration && clause.duration_min !== null && clause.duration_min !== undefined) {
    out.push(clause.event_type === 'left_through'
      ? `not back within ${clause.duration_min} min`
      : `${clause.duration_min}+ min`);
  }
  const count = describeCount(clause.count, clause.schedule.all_day);
  if (count) out.push(count);
  return out;
}

/** Example rules that use the home's own area names. */
export function exampleRules(zones: Zone[], people: string[] = []): string[] {
  const door = zones.find(z => z.type === 'exit') ?? zones.find(z => /door/i.test(z.name));
  const room = zones.find(z => z.type === 'normal' && z !== door);
  const seat = zones.find(z => z.type === 'sofa' || z.type === 'bed');
  const out: string[] = [];
  if (people[0]) out.push(`Notify me when ${people[0]} is eating or drinking`);
  if (door) {
    out.push(`Count how many times she goes through the ${door.name}`);
    out.push(`Alert if she goes through the ${door.name} more than 4 times between 10pm and 6am`);
    out.push(`Alert if she goes through the ${door.name} and is not back within 30 minutes`);
  }
  if (room) out.push(`Alert if nobody has been in the ${room.name} by 11am`);
  if (seat) out.push(`Tell me if she lies on the ${seat.name} for more than 2 hours`);
  if (room) out.push(`Alert if the ${room.name} is unattended for more than 10 minutes`);
  out.push('Make a note when she is knitting');
  out.push('Let me know if no eating or drinking is seen by 1pm');
  return out.slice(0, 5);
}

/** Appends an area name to rule text at the end, with sensible spacing. */
export function insertAreaName(text: string, area: string): string {
  const trimmed = text.replace(/\s+$/, '');
  if (!trimmed) return `the ${area} `;
  return `${trimmed} the ${area} `;
}
