import type { NotifyTransition } from './notify';

export const ESCALATION_REPEAT_MIN = 2;
export const ESCALATION_BACKUP_MIN = 5;
export const ESCALATION_SLOW_AFTER_MIN = 15;
export const ESCALATION_SLOW_INTERVAL_MIN = 5;
export const ESCALATION_MAX_MIN = 60;

export interface EscalationPlan {
  transition: Extract<NotifyTransition, 'escalate_repeat' | 'escalate_backup' | 'unanswered'>;
  newStatus: 'open' | 'unanswered';
  escalationLevel: 1 | 2;
  includeBackups: boolean;
  nextEscalationAtMs: number | null;
}

/**
 * Computes the next escalation action based on elapsed time since alert.detectedAt (§10.3 & §11.5):
 *  - < 5 min: level 1, re-notify main contacts, next +2 min
 *  - 5..59 min: level 2, notify main + backup contacts, next +2 min until 15 min then +5 min
 *  - >= 60 min: mark status 'unanswered', next null, send final notice
 */
export function computeEscalationPlan(detectedAtMs: number, nowMs: number): EscalationPlan {
  const elapsedMin = Math.max(0, (nowMs - detectedAtMs) / 60_000);

  if (elapsedMin >= ESCALATION_MAX_MIN) {
    return {
      transition: 'unanswered',
      newStatus: 'unanswered',
      escalationLevel: 2,
      includeBackups: true,
      nextEscalationAtMs: null,
    };
  }

  if (elapsedMin >= ESCALATION_BACKUP_MIN) {
    const intervalMin =
      elapsedMin < ESCALATION_SLOW_AFTER_MIN ? ESCALATION_REPEAT_MIN : ESCALATION_SLOW_INTERVAL_MIN;
    return {
      transition: 'escalate_backup',
      newStatus: 'open',
      escalationLevel: 2,
      includeBackups: true,
      nextEscalationAtMs: nowMs + intervalMin * 60_000,
    };
  }

  return {
    transition: 'escalate_repeat',
    newStatus: 'open',
    escalationLevel: 1,
    includeBackups: false,
    nextEscalationAtMs: nowMs + ESCALATION_REPEAT_MIN * 60_000,
  };
}
