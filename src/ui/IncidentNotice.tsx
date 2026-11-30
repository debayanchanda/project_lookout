import { BellRing, ArrowUpRight, X } from 'lucide-react';
import { useEffect, useRef } from 'react';

/** Separate from transient tracking messages so an incident cannot be overwritten. */
export function IncidentNotice({ title, detail, onOpen, onDismiss, preview = false, persistent = false }: {
  title: string; detail?: string; onOpen: () => void; onDismiss: () => void; preview?: boolean; persistent?: boolean;
}) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (persistent) return;
    const timer = window.setTimeout(() => dismiss.current(), 15000);
    return () => clearTimeout(timer);
  }, [title, persistent]);
  return <aside role="alert" aria-label="New incident" style={persistent ? {bottom:180} : undefined} className="fixed bottom-6 right-6 z-[70] w-[min(420px,calc(100vw-48px))] overflow-hidden rounded-2xl bg-[#302544] text-white shadow-2xl ring-1 ring-white/20">
    <div className="flex items-center justify-between bg-[#edb85e] px-5 py-3 text-[#392b16]"><span className="flex items-center gap-2 text-sm font-bold"><BellRing size={18}/>Possible incident</span><button onClick={onDismiss} aria-label="Dismiss incident notification" className="p-1"><X size={18}/></button></div>
    <div className="p-5"><h2 className="text-lg font-semibold">{title}</h2><p className="mt-2 text-sm leading-relaxed text-purple-100">{detail || 'Lookout noticed movement that may need attention. Please check.'}</p><button data-guide="open-incident" onClick={onOpen} className="mt-4 flex w-full items-center justify-between rounded-lg bg-white px-4 py-3 text-sm font-bold text-[#302544]">{preview ? 'See the caregiver view' : 'Open incident'}<ArrowUpRight size={18}/></button></div>
  </aside>;
}
