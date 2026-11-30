import { useEffect, useRef, useState } from 'react';
import { X, Play, CheckCircle2, MessageCircle } from 'lucide-react';
import type { AlertDoc } from '@contract/types';

export function clipTime(seconds: number): string {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(value / 60).toString().padStart(2, '0')}:${(value % 60).toString().padStart(2, '0')}`;
}
export interface IncidentMedia { src: string; at: number; }

export function IncidentPreview({ alert, media, sourceVideo, currentState, onClose, onAcknowledge, onAsk, guided = false, guidedPlaying = false }: {
  guided?: boolean; guidedPlaying?: boolean;
  alert: AlertDoc; media?: IncidentMedia; sourceVideo: HTMLVideoElement | null; currentState: string;
  onClose: () => void; onAcknowledge: () => void; onAsk: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), replay = useRef<HTMLVideoElement>(null);
  const [latest, setLatest] = useState<string | null>(null);
  const start = Math.max(0, (media?.at ?? 0) - 8);
  const end = (media?.at ?? 0) + 5;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (guided) dialog.current?.show(); else dialog.current?.showModal();
    return () => { dialog.current?.close(); previous?.focus(); };
  }, [guided]);
  useEffect(() => {
    const capture = () => {
      if (!sourceVideo?.videoWidth || sourceVideo.readyState < 2) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 640; canvas.height = 640 * sourceVideo.videoHeight / sourceVideo.videoWidth;
        canvas.getContext('2d')?.drawImage(sourceVideo, 0, 0, canvas.width, canvas.height);
        setLatest(canvas.toDataURL('image/jpeg', 0.7));
      } catch { setLatest(null); }
    };
    capture(); const timer = window.setInterval(capture, 1000);
    return () => clearInterval(timer);
  }, [sourceVideo]);
  useEffect(() => {if (guided && guidedPlaying) void replay.current?.play().catch(() => {});else if(guided) replay.current?.pause();}, [guided, guidedPlaying]);
  const play = () => { if (replay.current) { replay.current.currentTime = start; void replay.current.play().catch(() => {}); } };
  return <dialog data-guide="incident-review" style={guided ? {position:"fixed",inset:"80px 0 180px",zIndex:50,maxHeight:"calc(100vh - 260px)"} : undefined} ref={dialog} onCancel={e => { e.preventDefault(); onClose(); }} aria-labelledby="incident-title" className="m-auto max-h-[90vh] w-[min(1050px,94vw)] overflow-auto rounded-3xl bg-[#faf8f4] p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/65">
    <header className="flex items-start justify-between gap-4 bg-[#302544] p-6 text-white"><div><p className="text-xs font-semibold uppercase tracking-widest text-[#edb85e]">Caregiver preview · sandbox</p><h2 id="incident-title" className="mt-2 text-2xl font-semibold">{alert.title}</h2><p className="mt-2 text-sm text-purple-100">{alert.contextLine}</p></div><button autoFocus={!guided} onClick={onClose} aria-label="Close incident preview" className="p-2"><X/></button></header>
    <div className="grid gap-6 p-6 md:grid-cols-2"><section><h3 className="font-semibold">What happened</h3><p className="mb-3 mt-1 text-sm text-slate-500">{media ? `Incident at ${clipTime(media.at)} · replay starts at ${clipTime(start)}` : 'No incident recording is available for this camera.'}</p>
      {media ? <><video ref={replay} src={media.src} muted playsInline controls onLoadedMetadata={() => { if(replay.current) { replay.current.currentTime = start; if(guided && guidedPlaying) void replay.current.play().catch(()=>{}); } }} onTimeUpdate={e => {if(e.currentTarget.currentTime >= end) e.currentTarget.pause();}} className="aspect-video w-full rounded-xl bg-slate-950 object-contain" aria-label="Incident replay"/><button onClick={play} className="mt-3 flex items-center gap-2 font-semibold text-violet-800"><Play size={16}/>Replay incident window</button></> : <div className="rounded-xl bg-slate-200 p-8 text-sm">Live camera video is not recorded by this sandbox.</div>}
    </section><section><h3 className="font-semibold">Latest local view</h3><p className="mb-3 mt-1 text-sm text-slate-500">{sourceVideo?.ended ? 'End of source clip' : sourceVideo?.paused ? 'Source is paused' : 'Updates while the source plays'} · {clipTime(sourceVideo?.currentTime ?? 0)}</p>{latest && <img src={latest} alt="Latest frame from the local source" className="aspect-video w-full rounded-xl bg-slate-950 object-contain"/>}<p className="mt-3 text-sm font-medium">{currentState}</p><p className="mt-2 text-xs leading-relaxed text-slate-500">A missing skeleton does not confirm recovery. Check the person directly.</p></section></div>
    <section className="mx-6 mb-6 rounded-xl bg-[#e5eee7] p-5"><h3 className="font-semibold">{alert.ackBy ? 'You’ve taken responsibility. What next?' : 'Let the family know you’re checking.'}</h3><p className="mt-2 text-sm text-slate-600">Acknowledging stops repeat escalation. It does not mean the person has recovered. Check on them, record the outcome, and review later observations.</p><div className="mt-4 flex flex-wrap gap-3"><button onClick={onAcknowledge} className="flex items-center gap-2 rounded-lg bg-teal-800 px-4 py-3 text-sm font-semibold text-white"><CheckCircle2 size={17}/>{alert.ackBy ? 'Update outcome' : 'Acknowledge & record outcome'}</button><button onClick={onAsk} className="flex items-center gap-2 rounded-lg bg-white px-4 py-3 text-sm font-semibold text-slate-800"><MessageCircle size={17}/>Continue to Ask</button></div></section>
    <p className="border-t border-slate-200 px-6 py-4 text-xs leading-relaxed text-slate-500">This preview uses the video already open in this tab. It is not uploaded. The real caregiver portal currently shows an optional incident snapshot and latest hub status; remote incident-video replay and live streaming are not available.</p>
  </dialog>;
}
