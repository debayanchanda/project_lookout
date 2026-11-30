import { useId, useState, type ReactNode } from 'react';
import { History, Workflow } from 'lucide-react';
import { clipTime } from './IncidentPreview';
import { AlertCard } from './AlertCard';
import { NoteRow } from './NoteRow';
import { RouteBadge } from './RouteBadge';
import type { AlertDoc, InferenceRoute, NoteDoc } from '@contract/types';
import type { AiLogEntry, DetectorEvent } from '@/types/app';

const eventNames: Record<string, string> = {
  person_arrived: 'Person detected', activity_change: 'Activity', person_left: 'Person no longer tracked', tracking_lost: 'Tracking lost inside the scene',
  tracking_restored: 'Person tracking recovered', possible_fall: 'Possible fall detected', help_gesture: 'Help gesture detected',
  fall_resolved: 'Person got back up', zone_entry: 'Entered an area', zone_exit: 'Left an area',
  absence: 'Absence threshold reached', still_too_long: 'Stillness threshold reached',
  no_movement: 'No movement after fall', fall_backstop: 'Fall remains unresolved', lost_sight_after_drop: 'Lost sight after a drop',
};
type Alert = AlertDoc & { id: string };
export function ActivityFeed({ events, entries, notes = [], alerts = [], clipTimeline = false, tz = 'UTC', timeLabel, onOpenAlert, onAcknowledge, technicalDetails }: {
  clipTimeline?: boolean; events: (DetectorEvent & {clipSecond?: number})[]; entries: AiLogEntry[];
  notes?: (NoteDoc & {id?: string})[]; alerts?: Alert[]; tz?: string;
  timeLabel?: (at: number) => string; onOpenAlert?: (alert: Alert) => void; onAcknowledge?: (alert: Alert) => void; technicalDetails?: ReactNode;
}) {
  const [tab, setTab] = useState<'timeline' | 'activity'>('timeline');
  const id = useId();
  const rows = [
    ...events.map((e, i) => ({ id: `event-${e.type}-${e.t}-${e.trackId}-${i}`, at: e.detectedAt ?? e.t, title: eventNames[e.type] ?? e.type.replaceAll('_', ' '),
      detail: (e.detail === 'fast_drop' ? 'A rapid drop was followed by a low posture.' : e.detail === 'posture_collapse' ? 'An upright posture collapsed and remained low. Checking for a possible fall.' : e.detail === 'slow_floor' ? 'A low posture persisted outside a marked resting area.' : e.detail) || (e.zone ? `Area: ${e.zone}` : e.type === 'person_arrived' ? 'Body landmarks found. Following movement locally.' : 'Local movement detection'), label: e.clipSecond !== undefined ? clipTime(e.clipSecond) : undefined, route: 'pose_only' as InferenceRoute })),
    ...entries.map(e => ({ id: e.id, at: e.at, title: e.route === 'in_cloud' ? (e.ok ? 'Cloud review completed' : 'Cloud review failed') : e.route === 'on_device' ? (e.ok ? 'On-device review completed' : 'On-device review inconclusive') : e.route === 'blocked' ? 'AI review unavailable' : 'Local movement decision',
      detail: e.route === 'blocked' ? 'Cloud review is off or its allowance is unavailable. The event remains unverified.' : `${(e.result ?? e.task).replaceAll('_', ' ')}${e.reason ? ` · ${e.reason.replaceAll('_', ' ')}` : ''}${e.latencyMs !== undefined ? ` · ${(e.latencyMs/1000).toFixed(1)}s` : ''}`, label: clipTimeline ? 'Processing time ' + new Date(e.at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'}) : undefined, route: e.route })),
  ].sort((a, b) => b.at - a.at).slice(0, 40);
  const formatNoteTimeLabel = (note: NoteDoc & { id?: string }): string | undefined => {
    if (!timeLabel) return undefined;
    const start = timeLabel(note.detectedAt);
    if (!note.untilAt || note.untilAt <= note.detectedAt) return start;
    const end = timeLabel(note.untilAt);
    return start === end ? start : `${start}–${end}`;
  };
  const timeline = [
    ...notes.map((note, i) => ({kind: 'note' as const, at: Math.max(note.detectedAt, note.untilAt || 0), id: `note-${note.id ?? `${note.trackId}-${note.detectedAt}-${i}`}`, note})),
    ...alerts.map(alert => ({kind: 'alert' as const, at: alert.detectedAt, id: `alert-${alert.id}`, alert})),
  ].sort((a,b) => b.at-a.at);
  return <section aria-label="Live activity" className="overflow-hidden rounded-xl border border-slate-200 bg-white">
    <div className="border-b border-slate-100 p-4"><h2 className="font-semibold">What’s happening</h2><p className="mt-1 text-sm text-slate-500">{tab==='timeline' ? 'Notes and alerts from this session. Newest first.' : 'Movement detection and AI processing. Newest first.'}</p></div>
    <div role="tablist" aria-label="Activity views" className="grid grid-cols-2 border-b border-slate-200 bg-slate-50 p-1">
      {(['timeline','activity'] as const).map(value => {
        const Icon = value==='timeline' ? History : Workflow;
        return <button key={value} role="tab" id={`${id}-${value}-tab`} aria-controls={`${id}-${value}-panel`} aria-selected={tab===value} tabIndex={tab===value ? 0 : -1} onClick={()=>setTab(value)} onKeyDown={e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const next=e.key==='Home'?'timeline':e.key==='End'?'activity':tab==='timeline'?'activity':'timeline';setTab(next);document.getElementById(`${id}-${next}-tab`)?.focus();}}} className={`flex min-h-11 items-center justify-center gap-2 rounded-lg text-sm font-semibold ${tab===value?'bg-white text-teal-900 shadow-sm':'text-slate-500 hover:text-slate-800'}`}><Icon size={17}/>{value==='timeline'?'Timeline':'System activity'}</button>;
      })}
    </div>
    <div role="tabpanel" id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}-tab`} className="max-h-[650px] overflow-y-auto p-3">
      {tab==='timeline' ? <ol className="space-y-3">{timeline.length ? timeline.map(row => <li key={row.id} className="activity-arrival">
        {row.kind==='note' ? <NoteRow note={row.note} tz={tz} timeLabel={formatNoteTimeLabel(row.note)}/> : <div className="space-y-1">
          <AlertCard alert={row.alert} compact tz={tz} timeLabel={timeLabel?.(row.at)} onDetails={onOpenAlert ? ()=>onOpenAlert(row.alert) : undefined} onAcknowledge={onAcknowledge ? ()=>onAcknowledge(row.alert) : undefined}/>
          {row.alert.route.steps.at(-1) && <RouteBadge route={row.alert.route.steps.at(-1)!.route} compact/>}
        </div>}
      </li>) : <li className="py-8 text-sm leading-relaxed text-slate-500">No notes or alerts yet. Play a clip or start your camera; observations from this session will appear here.</li>}</ol> : <>
        <ol>{rows.length ? rows.map(row => <li key={row.id} className="activity-arrival border-b border-slate-100 py-3 last:border-0">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><RouteBadge route={row.route} compact/><time className="text-[11px] text-slate-500">{row.label ?? new Date(row.at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'})}</time></div>
          <p className="text-sm font-semibold">{row.title}</p><p className="mt-1 text-sm leading-relaxed text-slate-500">{row.detail}</p>
        </li>) : <li className="py-8 text-sm leading-relaxed text-slate-500">No detection or AI activity yet.</li>}</ol>
        {technicalDetails}
      </>}
    </div>
  </section>;
}
