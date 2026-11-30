import type { ReactNode } from 'react';
import type { Zone, ZoneType } from '@contract/types';
import { MapPin, Pencil, Plus, Trash2, X } from 'lucide-react';

export function AreaPanel({ zones, onChange, onEdit, drawing, onDrawingChange, points, onUndo, onSave, name, onName, type, onType, invalidOutline = false, suggestions }: {
  zones: Zone[]; onChange: (zones: Zone[]) => void; drawing: boolean;
  onDrawingChange: (value: boolean) => void; points: number; onUndo: () => void; onSave: () => void;
  name: string; onName: (value: string) => void; type: ZoneType; onType: (value: ZoneType) => void;
  onEdit?: (zone: Zone) => void;
  invalidOutline?: boolean;
  suggestions?: ReactNode;
}) {
  return <aside aria-label="Areas in this scene" className="rounded-xl border border-slate-200 bg-white p-4 text-slate-800">
    <div className="flex items-center gap-2"><MapPin size={18}/><h2 className="font-semibold">Scene areas</h2></div>
    <p className="mt-2 text-sm leading-relaxed text-slate-500">Optional. Mark only what belongs in this camera view.</p>
    {zones.length === 0 && !drawing && <p className="my-4 border-l-2 border-slate-200 pl-3 text-sm text-slate-500">No areas marked. Person and fall detection still work.</p>}
    <ul className="my-4 divide-y divide-slate-100">{zones.map(zone => <li key={zone.id} className="flex items-center justify-between gap-2 py-3">
      <div className="min-w-0"><p className="truncate text-sm font-medium">{zone.name}</p><p className="text-xs text-slate-500">{zone.type === 'normal' ? 'Room area' : zone.type === 'exit' ? 'Exit / doorway' : zone.type === 'ignore' ? 'Excluded from detection' : `${zone.type} · resting area`}</p></div>
      <div className="flex shrink-0 items-center">
        {onEdit && <button aria-label={`Adjust ${zone.name} outline`} title="Adjust outline" onClick={() => onEdit(zone)} className="p-2 text-teal-800 hover:bg-teal-50"><Pencil size={16}/></button>}
        <button aria-label={`Remove ${zone.name}`} onClick={() => onChange(zones.filter(z => z.id !== zone.id))} className="p-2 text-slate-400 hover:text-rose-600"><Trash2 size={16}/></button>
      </div>
    </li>)}</ul>
    {drawing ? <div className="space-y-3 border-t border-slate-200 pt-4">
      <div className="flex items-center justify-between"><strong className="text-sm">Mark an area</strong><button aria-label="Cancel drawing" onClick={() => onDrawingChange(false)}><X size={18}/></button></div>
      <label className="block text-sm">Name<input data-guide="area-name" value={name} onChange={e => onName(e.target.value)} placeholder="e.g. Kitchen doorway" className="mt-1 w-full rounded-md border border-slate-300 p-2"/></label>
      <label className="block text-sm">Purpose<select data-guide="area-purpose" value={type} onChange={e => onType(e.target.value as ZoneType)} className="mt-1 w-full rounded-md border border-slate-300 p-2"><option value="normal">Room area</option><option value="exit">Exit / doorway</option><option value="sofa">Sofa</option><option value="bed">Bed</option><option value="ignore">Ignore area</option></select></label>
      <p className="text-sm text-slate-500">Playback is paused. Click at least 3 corners on the video; use Play when finished. {points} marked.</p>
      {(type === 'bed' || type === 'sofa') && <p className="text-sm text-teal-800">Include the space occupied by a resting body above the bed or sofa. Keep the surrounding floor outside the outline. Lying inside is treated as resting.</p>}
      {invalidOutline && points >= 3 && <p role="status" className="text-xs text-rose-700">Corners must form a non-crossing shape. Undo a point or start again.</p>}
      <button disabled={!points} onClick={onUndo} className="text-sm underline disabled:opacity-40">Undo last point</button>
      <button data-guide="save-area" disabled={points < 3 || !name.trim() || invalidOutline} onClick={onSave} className="w-full rounded-md bg-teal-800 px-3 py-2.5 text-sm font-semibold text-white disabled:opacity-40">Save area</button>
    </div> : <div className="space-y-2.5">
      <button data-guide="mark-area" onClick={() => onDrawingChange(true)} className="flex w-full items-center justify-center gap-2 rounded-md border border-slate-300 px-3 py-2.5 text-sm font-semibold hover:bg-slate-50"><Plus size={16}/>Mark an area</button>
      {suggestions && <div className="border-t border-slate-100 pt-2.5">{suggestions}</div>}
    </div>}
  </aside>;
}
