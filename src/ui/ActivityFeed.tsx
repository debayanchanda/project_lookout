import { clipTime } from './IncidentPreview';
import type { AiLogEntry, DetectorEvent } from '@/types/app';

const eventNames: Record<string, string> = {
  person_arrived: 'Person detected', person_left: 'Person no longer tracked', tracking_lost: 'Tracking lost inside the scene',
  tracking_restored: 'Person tracking recovered', possible_fall: 'Possible fall detected', help_gesture: 'Help gesture detected',
  fall_resolved: 'Person got back up', zone_entry: 'Entered an area', zone_exit: 'Left an area',
  absence: 'Absence threshold reached', still_too_long: 'Stillness threshold reached',
  no_movement: 'No movement after fall', fall_backstop: 'Fall remains unresolved', lost_sight_after_drop: 'Lost sight after a drop',
};
export function ActivityFeed({ events, entries, clipTimeline = false }: { clipTimeline?: boolean; events: (DetectorEvent & {clipSecond?: number})[]; entries: AiLogEntry[] }) {
  const rows = [
    ...events.map((e, i) => ({ id: `event-${e.type}-${e.t}-${e.trackId}`, at: e.detectedAt ?? e.t, title: eventNames[e.type] ?? e.type.replaceAll('_', ' '),
      detail: (e.detail === 'fast_drop' ? 'A rapid drop was followed by a low posture.' : e.detail === 'posture_collapse' ? 'An upright posture collapsed and remained low. Checking for a possible fall.' : e.detail === 'slow_floor' ? 'A low posture persisted outside a marked resting area.' : e.detail) || (e.zone ? `Area: ${e.zone}` : e.type === 'person_arrived' ? 'Body landmarks found. Following movement locally.' : 'Local movement detection'), label: e.clipSecond !== undefined ? 'Clip ' + clipTime(e.clipSecond) : undefined, kind: 'Movement' })),
    ...entries.map((e, i) => ({ id: e.id, at: e.at, title: e.route === 'in_cloud' ? (e.ok ? 'Cloud review completed' : 'Cloud review failed') : e.route === 'on_device' ? (e.ok ? 'On-device review completed' : 'On-device review inconclusive') : e.route === 'blocked' ? 'AI review unavailable' : 'Local movement decision',
      detail: e.route === 'blocked' ? 'Cloud review is off or its allowance is unavailable. The event remains unverified.' : `${(e.result ?? e.task).replaceAll('_', ' ')}${e.reason ? ` · ${e.reason.replaceAll('_', ' ')}` : ''}${e.imageBytes ? ` · ${Math.ceil(e.imageBytes / 1024)} KB of images` : ''}`, label: clipTimeline ? 'After detection' : undefined, kind: 'AI review' })),
  ].sort((a, b) => b.at - a.at).slice(0, 40);
  return <section aria-label="Live activity" className="overflow-hidden rounded-xl border border-slate-200 bg-white">
    <div className="border-b border-slate-100 p-4"><h2 className="font-semibold">What’s happening</h2><p className="mt-1 text-sm text-slate-500">Movement, reviews, and decisions. Newest first.</p></div>
    <ol className="max-h-[600px] overflow-y-auto p-4">{rows.length ? rows.map(row => <li key={row.id} className="activity-arrival relative border-l border-slate-200 pb-5 pl-4 last:pb-1">
      <span className="absolute -left-[4px] top-1.5 h-[7px] w-[7px] rounded-full bg-teal-700"/>
      <div className="mb-1 flex justify-between gap-3 text-xs text-slate-500"><span>{row.kind}</span><time>{row.label ?? new Date(row.at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}</time></div>
      <p className="text-sm font-semibold">{row.title}</p><p className="mt-1 text-sm leading-relaxed text-slate-500">{row.detail}</p>
    </li>) : <li className="py-8 text-sm leading-relaxed text-slate-500">Waiting for a person. Play a clip or start your camera to see detection events here.</li>}</ol>
  </section>;
}
