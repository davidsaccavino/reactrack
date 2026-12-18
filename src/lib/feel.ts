// Small touches that make logging feel good: a tap of the phone's vibration
// motor, a burst of confetti from the button that was pressed, and a toast.
// Everything is skipped when the phone asks for reduced motion.

export const reducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** A short buzz. Android only (iOS web views have no vibration API). */
export function haptic(kind: 'tap' | 'success' | 'warn' = 'tap') {
  try {
    const nav = navigator as Navigator & { vibrate?: (p: number | number[]) => boolean };
    nav.vibrate?.(kind === 'tap' ? 8 : kind === 'success' ? [10, 50, 18] : [30, 60, 30]);
  } catch { /* not supported */ }
}

const BURST_COLORS = ['#7c6cf0', '#5cc4f5', '#f17ac4', '#ffd2a6', '#a99cff'];

/** Confetti from the middle of an element. */
export function burst(from: Element | null, count = 22) {
  if (!from || reducedMotion() || typeof document === 'undefined') return;
  const r = from.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const layer = document.createElement('div');
  layer.className = 'burst-layer';
  for (let i = 0; i < count; i++) {
    const a = (Math.PI * 2 * i) / count + Math.random() * 0.4;
    const d = 60 + Math.random() * 90;
    const p = document.createElement('i');
    p.style.background = BURST_COLORS[i % BURST_COLORS.length];
    p.style.setProperty('--x0', `${cx}px`);
    p.style.setProperty('--y0', `${cy}px`);
    p.style.setProperty('--x1', `${cx + Math.cos(a) * d}px`);
    p.style.setProperty('--y1', `${cy + Math.sin(a) * d - 30}px`);
    p.style.setProperty('--r', `${Math.round(Math.random() * 540 - 270)}deg`);
    if (i % 3 === 0) p.style.borderRadius = '50%';
    layer.appendChild(p);
  }
  document.body.appendChild(layer);
  setTimeout(() => layer.remove(), 1000);
}

/** A toast's optional second action: put back what was just done. */
export type Undo = () => Promise<unknown> | unknown;
export interface ToastMsg { text: string; undo?: Undo }
type ToastListener = (msg: ToastMsg) => void;
const listeners = new Set<ToastListener>();
/** Show a short message above the dock, with an Undo button when `undo` is given. */
export function toast(text: string, undo?: Undo) { listeners.forEach(l => l({ text, undo })); }
export function onToast(l: ToastListener) { listeners.add(l); return () => { listeners.delete(l); }; }

/** The full "logged it" moment: buzz, confetti, toast (with Undo when given). */
export function celebrate(from: Element | null, text: string, undo?: Undo) {
  haptic('success');
  burst(from);
  toast(text, undo);
}
