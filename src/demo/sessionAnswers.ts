import type { DetectorEvent } from '@/types/app';
type Observation = DetectorEvent & { clipSecond?: number };
const label = (e: Observation) => e.clipSecond === undefined ? '' : ' at clip ' + Math.floor(e.clipSecond / 60).toString().padStart(2,'0') + ':' + Math.floor(e.clipSecond % 60).toString().padStart(2,'0');
/** Direct lookup, not an AI conclusion. Only answers the three local observation shortcuts. */
export function sessionAnswer(question: string, events: Observation[]): string | null {
  const fall = [...events].reverse().find(e => e.type === 'possible_fall');
  if (question === 'Has the person got back up?') {
    if (!fall) return 'No possible-fall event has been recorded in this run yet. There is no recovery episode to check.';
    const recovery = events.find(e => e.type === 'fall_resolved' && e.trackId === fall.trackId && e.t > fall.t);
    return recovery ? 'Local tracking recorded an upright recovery' + label(recovery) + '. This is a movement observation, not confirmation that the person is safe.' : 'A possible fall was recorded' + label(fall) + ', but no sustained upright recovery has been recorded for that person. Check the latest view and the person directly.';
  }
  if (question === 'What happened before the alert?') {
    if (!fall) return 'No possible-fall alert has been recorded in this run yet.';
    const prior = events.filter(e => e.trackId === fall.trackId && e.t < fall.t && ['person_arrived','zone_entry','posture_change'].includes(e.type)).slice(-3);
    return 'Local tracking flagged a possible fall' + label(fall) + '. ' + (prior.length ? 'Earlier observations: ' + prior.map(e => (e.type === 'person_arrived' ? 'person detected' : e.type === 'zone_entry' ? 'entered ' + (e.zone ?? 'a marked area') : 'posture changed to ' + (e.posture ?? 'unclear')) + label(e)).join('; ') + '.' : 'There are no earlier observations for that track in the current session history.');
  }
  if (question === 'What happened in the last minute?') {
    if (!events.length) return 'No movement observations yet. Play a clip to build a session timeline.';
    const last = events[events.length-1]!;
    const recent = events.filter(e=>e.t >= last.t-60000 && ['possible_fall','fall_resolved','help_gesture','tracking_lost','person_arrived'].includes(e.type)).slice(-6);
    return recent.length ? 'Local observations: ' + recent.map(e => e.type.replaceAll('_',' ') + label(e)).join('; ') + '. These are detector observations, not AI-confirmed events.' : 'No incident or arrival events appear in the latest minute of recorded observations.';
  }
  return null;
}
