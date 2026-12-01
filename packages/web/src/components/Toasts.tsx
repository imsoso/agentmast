import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import type { DeckToast } from '../ws';
import { Icon } from './Icon';

const styles = {
  success: { icon: 'check', color: 'text-emerald-300 border-emerald-400/25 bg-emerald-400/10' },
  warning: { icon: 'warning', color: 'text-amber-200 border-amber-400/25 bg-amber-400/10' },
  info: { icon: 'terminal', color: 'text-sky-200 border-sky-400/25 bg-sky-400/10' },
} as const;

function Toast({ toast, dismiss }: { toast: DeckToast; dismiss: (id: number) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const style = styles[toast.tone];
  useEffect(() => {
    if (hovered || focused) return;
    const timer = window.setTimeout(() => dismiss(toast.id), 4500);
    return () => window.clearTimeout(timer);
  }, [toast.id, dismiss, hovered, focused]);

  return (
    <motion.div layout="position" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      className="pointer-events-auto flex items-center gap-3 rounded-xl border border-zinc-700 bg-zinc-900 p-3 shadow-xl shadow-black/40">
      <span className={`grid size-8 shrink-0 place-items-center rounded-lg border ${style.color}`}><Icon name={style.icon} className="size-4" /></span>
      <p className="min-w-0 break-words text-sm text-zinc-100">{toast.text}</p>
      <button type="button" aria-label="Dismiss notification" onClick={() => dismiss(toast.id)} className="ml-auto shrink-0 rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white">
        <Icon name="close" className="size-4" />
      </button>
    </motion.div>
  );
}

export function Toasts({ toasts, onDismiss }: { toasts: DeckToast[]; onDismiss: (id: number) => void }) {
  return (
    <div role="status" aria-atomic="false" aria-relevant="additions" className="pointer-events-none fixed inset-x-4 bottom-4 z-20 flex flex-col gap-2 sm:right-auto sm:bottom-6 sm:left-6 sm:w-[360px]">
      <AnimatePresence initial={false}>
        {toasts.map(toast => <Toast key={toast.id} toast={toast} dismiss={onDismiss} />)}
      </AnimatePresence>
    </div>
  );
}
