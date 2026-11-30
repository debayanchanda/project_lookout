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
  return <aside aria-label="Areas in this scene" className="surface-card p-4 text-[#171C26]">
    <div className="flex items-center gap-2"><MapPin size={16} className="text-[#0F766E]"/><h2 className="section-title">Scene areas</h2></div>
    <p className="mt-1.5 text-xs leading-relaxed text-[#525D70]">Optional. Mark beds, sofas, or doorways in this view.</p>
    {zones.length === 0 && !drawing && <p className="my-3.5 text-xs text-[#525D70]">No areas marked yet. Fall detection still runs.</p>}
    <ul className="my-3.5 divide-y divide-[#E5E1D8]">{zones.map(zone => <li key={zone.id} className="flex items-center justify-between gap-2 py-2.5">
      <div className="min-w-0"><p className="truncate text-sm font-semibold">{zone.name}</p><p className="text-xs text-[#525D70]">{zone.type === 'normal' ? 'Room area' : zone.type === 'exit' ? 'Exit / doorway' : zone.type === 'ignore' ? 'Excluded' : `${zone.type} · resting`}</p></div>
      <div className="flex shrink-0 items-center">
        {onEdit && <button aria-label={`Adjust ${zone.name} outline`} title="Adjust outline" onClick={() => onEdit(zone)} className="rounded-full p-2 text-[#0F766E] hover:bg-[#E6F4F1]"><Pencil size={15}/></button>}
        <button aria-label={`Remove ${zone.name}`} onClick={() => onChange(zones.filter(z => z.id !== zone.id))} className="rounded-full p-2 text-[#525D70] hover:bg-rose-50 hover:text-rose-700"><Trash2 size={15}/></button>
      </div>
    </li>)}</ul>
    {drawing ? <div className="space-y-3 border-t border-[#E5E1D8] pt-3.5">
      <div className="flex items-center justify-between"><strong className="text-sm">Mark an area</strong><button aria-label="Cancel drawing" onClick={() => onDrawingChange(false)} className="rounded-full p-1 text-[#525D70] hover:bg-[#F1EFE9]"><X size={16}/></button></div>
      <label className="block text-xs font-semibold">Name<input data-guide="area-name" value={name} onChange={e => onName(e.target.value)} placeholder="e.g. Kitchen doorway" className="mt-1 min-h-[40px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3 text-sm font-normal focus:border-[#0F766E] focus:bg-white"/></label>
      <label className="block text-xs font-semibold">Purpose<select data-guide="area-purpose" value={type} onChange={e => onType(e.target.value as ZoneType)} className="mt-1 min-h-[40px] w-full rounded-xl border border-[#E5E1D8] bg-[#F8F7F4]/60 px-3 text-sm font-normal focus:border-[#0F766E] focus:bg-white"><option value="normal">Room area</option><option value="exit">Exit / doorway</option><option value="sofa">Sofa</option><option value="bed">Bed</option><option value="ignore">Ignore area</option></select></label>
      <p className="text-xs leading-relaxed text-[#525D70]">Click at least 3 corners on the video. <strong className="font-mono text-[#171C26]">{points}</strong> marked.</p>
      {(type === 'bed' || type === 'sofa') && <p className="text-xs leading-relaxed text-[#0D5F59]">Include the resting space above the furniture and keep floor outside.</p>}
      {invalidOutline && points >= 3 && <p role="status" className="text-xs text-rose-700">Corners must form a non-crossing shape.</p>}
      <div className="flex items-center justify-between gap-2">
        <button disabled={!points} onClick={onUndo} className="text-xs font-semibold text-[#525D70] underline underline-offset-4 disabled:opacity-40">Undo point</button>
        <button data-guide="save-area" disabled={points < 3 || !name.trim() || invalidOutline} onClick={onSave} className="btn-primary min-h-[40px] px-4 text-xs disabled:opacity-40">Save area</button>
      </div>
    </div> : <div className="space-y-2.5">
      <button data-guide="mark-area" onClick={() => onDrawingChange(true)} className="btn-secondary min-h-[40px] w-full px-3 text-xs"><Plus size={15} className="text-[#0F766E]"/>Mark an area</button>
      {suggestions && <div className="border-t border-[#E5E1D8] pt-2.5">{suggestions}</div>}
    </div>}
  </aside>;
}
