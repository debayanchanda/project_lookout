import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Move, Plus, RotateCcw, Undo2, X } from 'lucide-react';
import type { Zone } from '@contract/types';

type Point = [number, number];
const clamp = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n));
export function moveOutline(points: Point[], dx: number, dy: number): Point[] {
  dx = clamp(dx, -Math.min(...points.map(p => p[0])), 1 - Math.max(...points.map(p => p[0])));
  dy = clamp(dy, -Math.min(...points.map(p => p[1])), 1 - Math.max(...points.map(p => p[1])));
  return points.map(([x, y]) => [x + dx, y + dy]);
}

export function validOutline(points: Point[]): boolean {
  if (points.length < 3 || points.length > 32 || points.some(p => p.some(n => !Number.isFinite(n) || n < 0 || n > 1))) return false;
  const cross = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const onSegment = (a: Point, b: Point, p: Point) => Math.abs(cross(a, b, p)) < 1e-9 && p[0] >= Math.min(a[0], b[0]) && p[0] <= Math.max(a[0], b[0]) && p[1] >= Math.min(a[1], b[1]) && p[1] <= Math.max(a[1], b[1]);
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < .001) return false;
    area += a[0] * b[1] - b[0] * a[1];
    for (let j = i + 1; j < points.length; j++) {
      if (j === i + 1 || (i === 0 && j === points.length - 1)) continue;
      const c = points[j], d = points[(j + 1) % points.length];
      if ((cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) ||
        onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b)) return false;
    }
  }
  return Math.abs(area) / 2 > .0001;
}

/** Edits a draft against an uncropped still frame; changes apply only on Save. */
export function ZoneShapeEditor({ zone, otherZones = [], image, onSave, onCancel }: {
  zone: Zone; otherZones?: Zone[]; image: string; onSave: (zone: Zone) => void; onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Zone>(() => ({ ...zone, points: zone.points.map(p => [...p] as Point) }));
  const [history, setHistory] = useState<Point[][]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null), surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: number | null; x: number; y: number; points: Point[]; width: number; height: number } | null>(null);
  const titleId = useId(), helpId = useId();
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    if (element?.showModal) element.showModal();
    else element?.setAttribute('open', '');
    return () => { element?.close?.(); previouslyFocused?.focus(); };
  }, []);
  const change = (points: Point[]) => {
    setHistory(h => [...h.slice(-49), draft.points]);
    setDraft(d => ({ ...d, points }));
  };
  const begin = (e: PointerEvent<Element>, index: number | null) => {
    if (e.button !== 0) return;
    const rect = surface.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    e.preventDefault(); e.stopPropagation();
    (e.currentTarget as HTMLElement).focus();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelected(index);
    setHistory(h => [...h.slice(-49), draft.points]);
    drag.current = { index, x: e.clientX, y: e.clientY, points: draft.points, width: rect.width, height: rect.height };
  };
  const move = (e: PointerEvent<Element>) => {
    const start = drag.current;
    if (!start) return;
    const dx = (e.clientX - start.x) / start.width, dy = (e.clientY - start.y) / start.height;
    const points = start.index === null ? moveOutline(start.points, dx, dy) : start.points.map((p, i): Point => i === start.index ? [clamp(p[0] + dx), clamp(p[1] + dy)] : p);
    setDraft(d => ({ ...d, points }));
  };
  const end = () => { drag.current = null; };
  const remove = (index: number) => {
    if (draft.points.length <= 3) return;
    change(draft.points.filter((_, i) => i !== index)); setSelected(null);
  };
  const key = (e: KeyboardEvent<Element>, index: number | null) => {
    if (index !== null && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); remove(index); return; }
    const step = e.shiftKey ? .02 : .005;
    const delta: Record<string, Point> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (!delta[e.key]) return;
    e.preventDefault();
    const [dx, dy] = delta[e.key];
    change(index === null ? moveOutline(draft.points, dx, dy) : draft.points.map((p, i): Point => i === index ? [clamp(p[0] + dx), clamp(p[1] + dy)] : p));
  };
  const valid = validOutline(draft.points);
  return createPortal(<dialog ref={dialog} aria-labelledby={titleId} aria-describedby={helpId} onCancel={e => { e.preventDefault(); onCancel(); }} className="m-auto max-h-[95vh] w-[min(960px,96vw)] overflow-y-auto rounded-2xl bg-white p-5 text-slate-800 shadow-2xl backdrop:bg-slate-950/70">
    <div className="flex items-center justify-between gap-3"><h2 id={titleId} className="text-xl font-semibold">Adjust area outline</h2><button aria-label="Close area editor" onClick={onCancel} className="rounded-lg p-2 hover:bg-slate-100"><X size={22}/></button></div>
    <p id={helpId} className="my-3 text-sm text-slate-600">Drag a numbered corner, or drag inside the area to move it. Click + to add a corner. Arrow keys move the focused point; Shift moves it farther.</p>
    <div className="rounded-xl bg-slate-950 p-5">
      <div ref={surface} data-testid="outline-surface" className={`relative mx-auto w-fit max-w-full touch-none select-none ${image ? '' : 'aspect-video w-full'}`}>
        {image && <img src={image} alt="Camera frame for adjusting this area" draggable={false} className="block max-h-[55vh] max-w-full"/>}
        <svg className="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
          {otherZones.map(other => (
            <polygon
              key={other.id}
              points={other.points.map(([x, y]) => `${x * 100},${y * 100}`).join(' ')}
              fill="rgba(148,163,184,.12)"
              stroke="rgba(203,213,225,.55)"
              strokeWidth="1.5"
              strokeDasharray="4 3"
              vectorEffect="non-scaling-stroke"
              className="pointer-events-none"
            />
          ))}
          <polygon role="button" aria-label="Move entire area" tabIndex={0} points={draft.points.map(([x,y]) => `${x*100},${y*100}`).join(' ')} fill="rgba(20,184,166,.25)" stroke={valid ? '#2dd4bf' : '#fb7185'} strokeWidth="2" vectorEffect="non-scaling-stroke" className="cursor-move outline-none focus:stroke-white" onPointerDown={e => begin(e,null)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} onKeyDown={e => key(e,null)}/>
        </svg>
        {draft.points.map(([x,y], i) => {
          const next = draft.points[(i+1)%draft.points.length];
          return <span key={i}>
            <button aria-label={`Move corner ${i+1}`} onFocus={() => setSelected(i)} onPointerDown={e => begin(e,i)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} onKeyDown={e => key(e,i)} style={{ left: `${x*100}%`, top: `${y*100}%` }} className={`absolute z-10 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-full border-2 text-xs font-bold shadow-md focus:ring-4 focus:ring-blue-300 ${selected===i ? 'border-blue-300 bg-blue-100 text-blue-950' : 'border-teal-500 bg-white text-teal-950'}`}>{i+1}</button>
            <button aria-label={`Add corner after ${i+1}`} disabled={draft.points.length>=32} style={{ left: `${(x+next[0])*50}%`, top: `${(y+next[1])*50}%` }} onClick={() => { const points=[...draft.points]; points.splice(i+1,0,[(x+next[0])/2,(y+next[1])/2]); change(points); setSelected(i+1); }} className="absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-teal-800 text-white ring-1 ring-white disabled:opacity-40"><Plus size={14}/></button>
          </span>;
        })}
      </div>
    </div>
    <div className="my-3 flex flex-wrap items-center gap-3 text-sm">
      <span className="inline-flex items-center gap-1 text-teal-800"><Move size={16}/>{draft.points.length} corners</span>
      <button disabled={!history.length} className="inline-flex items-center gap-1 underline disabled:opacity-40" onClick={() => { const points=history.at(-1); if(points) {setDraft(d=>({...d,points}));setHistory(h=>h.slice(0,-1));setSelected(null);} }}><Undo2 size={16}/>Undo</button>
      <button className="inline-flex items-center gap-1 underline" onClick={() => {change(zone.points);setSelected(null);}}><RotateCcw size={16}/>Reset outline</button>
      <button disabled={selected===null || draft.points.length<=3} className="text-rose-700 underline disabled:opacity-40" onClick={() => selected!==null && remove(selected)}>Remove selected corner</button>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm">Area name<input value={draft.name} onChange={e=>setDraft(d=>({...d,name:e.target.value}))} className="mt-1 block w-full rounded-lg border border-slate-300 p-2"/></label>
      <label className="text-sm">Area purpose<select value={draft.type} onChange={e=>setDraft(d=>({...d,type:e.target.value as Zone['type']}))} className="mt-1 block w-full rounded-lg border border-slate-300 p-2"><option value="normal">Room area</option><option value="bed">Bed</option><option value="sofa">Sofa</option><option value="exit">Exit / doorway</option><option value="ignore">Ignore area</option></select></label>
    </div>
    {(draft.type==='bed'||draft.type==='sofa') && <p className="mt-3 text-sm text-teal-800">Include the space a resting body occupies above the bed or sofa. Keep nearby floor outside the outline; lying inside is treated as resting.</p>}
    {!valid && <p role="status" className="mt-3 text-sm text-rose-700">Keep at least three distinct corners and avoid crossing edges or collapsing the outline.</p>}
    <div className="mt-4 flex justify-end gap-3"><button onClick={onCancel} className="rounded-lg border border-slate-300 px-4 py-2">Cancel</button><button disabled={!valid||!draft.name.trim()} onClick={()=>onSave({...draft,name:draft.name.trim()})} className="rounded-lg bg-teal-800 px-4 py-2 font-semibold text-white disabled:opacity-40">Save adjustments</button></div>
  </dialog>, document.body);
}
