import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Native modal keeps focus inside setup and prevents the player behind it receiving input. */
export function SetupDialog({ title, children, onCancel }: { title: string; children: ReactNode; onCancel?: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const el = dialog.current;
    if (el?.showModal) el.showModal(); else el?.setAttribute('open', '');
    return () => { el?.close?.(); previous?.focus(); };
  }, []);
  return createPortal(<dialog ref={dialog} data-guide-control aria-labelledby={id} onCancel={e => { e.preventDefault(); onCancel?.(); }} className="fixed inset-0 m-auto max-h-[90vh] w-[min(640px,calc(100vw-32px))] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl backdrop:bg-slate-950/60">
    <h2 id={id} className="mb-4 text-xl font-semibold">{title}</h2>{children}
  </dialog>, document.body);
}
