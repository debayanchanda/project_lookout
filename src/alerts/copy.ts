/**
 * Exact UI copy strings from Design Spec v2 §1.1 & §18.14.
 */
import type { AlertType, Decision, EscalationReason, InferenceRoute } from '@contract/types';

export const DISCLAIMER_TEXT =
  'A family safety and awareness assistant. Not a medical device. It does not contact emergency services. If someone is in danger, call your local emergency number.';

export const DEMO_PREVIEW_BANNER =
  'Preview: in a real home this is sent to your contacts.';

export const DECISION_LABELS: Record<Decision, string> = {
  confirmed_on_device: 'Confirmed by on-device AI',
  confirmed_in_cloud: 'Confirmed by cloud AI (second opinion)',
  unconfirmed: 'Possible fall based on movement. Not confirmed by AI.',
  check_in: 'Movement suggests a possible fall. It is not confirmed. Please check.',
  backstop_2min: 'Still on the floor after 2 minutes',
  no_movement_60s: 'No movement on the floor for 60 seconds',
  lost_sight_after_drop: 'Lost sight after a sudden drop',
  pose_only: 'Detected by local movement tracking',
};

export const ROUTE_LABELS: Record<InferenceRoute, string> = {
  on_device: 'On-device · Gemini Nano',
  in_cloud: 'Cloud · Gemini',
  pose_only: 'Pose only',
  blocked: 'Blocked',
};

export const REASON_TOOLTIPS: Record<EscalationReason, string> = {
  unclear: "The on-device AI wasn't sure.",
  disagrees_with_pose: 'Movement and AI disagreed.',
  flips: "The AI's answer changed between frames.",
  no_on_device: 'No on-device AI here.',
  on_device_busy: 'On-device AI was busy.',
  too_long: 'Too much to read on-device.',
  caregiver_device: 'Asked from a device without on-device AI.',
  policy_blocked: 'Cloud not allowed by your settings or limit.',
};

export const REASON_SHORT_LABELS: Record<EscalationReason, string> = {
  unclear: 'Unclear on-device',
  disagrees_with_pose: 'Disagreed with movement',
  flips: 'Changed across frames',
  no_on_device: 'No on-device model in this browser → cloud',
  on_device_busy: 'On-device busy',
  too_long: 'Too long for on-device',
  caregiver_device: 'Caregiver device → cloud',
  policy_blocked: 'Blocked by privacy/limit',
};

export const COPY = {
  cloudCap: 'Cloud AI limit reached for today. Using on-device AI and movement only.',
  noOnDevice: "On-device AI isn't available on this computer. The cloud will be used when needed.",
  askNotFound: "I didn't see that today. Closest moments:",
  landingUnavailableStrip: 'Not available here: the demo will use the cloud for AI steps.',
  landingAvailableStrip: 'On-device AI: available in this browser ✓',
  privacyOn: (time: string) =>
    `Privacy mode until ${time}: video hidden, safety alerts still on.`,
  hubOffline: (time: string) =>
    `Home computer offline since ${time}. Monitoring is paused.`,
  absence: (minutes: number, zone: string, time: string) =>
    `Haven't seen anyone for ${Math.round(minutes)} min. Last seen near the ${zone} at ${time}.`,
  alreadyHandled: (name: string, time: string) =>
    `Already handled by ${name} at ${time}`,
};

export interface AlertCopyContext {
  zone?: string;
  absenceMin?: number;
  lastSeenTime?: string;
  stillMin?: number;
  ruleSummary?: string;
  offlineSince?: string;
  aiReason?: string;
}

export function alertCopy(
  type: AlertType,
  decision: Decision | undefined,
  ctx: AlertCopyContext = {},
): { title: string; contextLine: string } {
  const zoneLabel = ctx.zone ? ctx.zone.replace(/_/g, ' ') : 'room';

  switch (type) {
    case 'fall': {
      const title = ctx.zone
        ? `Possible fall in the ${zoneLabel}`
        : 'Possible fall in the room';
      if (decision === 'check_in') {
        return { title, contextLine: DECISION_LABELS.check_in };
      }
      if (decision === 'backstop_2min') {
        return {
          title,
          contextLine: `${DECISION_LABELS.backstop_2min}${ctx.zone ? ` in the ${zoneLabel}` : ''}.`,
        };
      }
      if (decision === 'no_movement_60s') {
        return {
          title,
          contextLine: `${DECISION_LABELS.no_movement_60s}${ctx.zone ? ` in the ${zoneLabel}` : ''}.`,
        };
      }
      if (decision === 'lost_sight_after_drop') {
        return {
          title,
          contextLine: `${DECISION_LABELS.lost_sight_after_drop}${ctx.zone ? ` near the ${zoneLabel}` : ''}.`,
        };
      }
      const decisionLine = decision ? DECISION_LABELS[decision] : DECISION_LABELS.unconfirmed;
      const contextLine = ctx.aiReason
        ? `${ctx.aiReason} · ${decisionLine}`
        : decisionLine;
      return { title, contextLine };
    }
    case 'help':
      return {
        title: 'Help gesture seen',
        contextLine: ctx.zone
          ? `Both hands held up for help in the ${zoneLabel}.`
          : 'Both hands held up for help.',
      };
    case 'absence': {
      const mins = Math.max(1, Math.round(ctx.absenceMin ?? 45));
      return {
        title: `Not seen for ${mins} min`,
        contextLine: COPY.absence(mins, zoneLabel, ctx.lastSeenTime ?? 'earlier'),
      };
    }
    case 'still': {
      const mins = Math.max(1, Math.round(ctx.stillMin ?? 120));
      const hours = mins >= 60 ? `${Math.round((mins / 60) * 10) / 10} h` : `${mins} min`;
      return {
        title: `No movement for ${hours}`,
        contextLine: `No movement for ${hours}${ctx.zone ? ` on the ${zoneLabel}` : ''}.`,
      };
    }
    case 'hub_offline':
      return {
        title: 'Home computer offline',
        contextLine: COPY.hubOffline(ctx.offlineSince ?? 'recently'),
      };
    case 'rule':
    default:
      return {
        title: ctx.ruleSummary ?? `Activity alert in the ${zoneLabel}`,
        contextLine: ctx.aiReason
          ? ctx.aiReason
          : ctx.ruleSummary ?? `Matched custom rule in the ${zoneLabel}.`,
      };
  }
}
