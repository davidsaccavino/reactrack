import { useEffect, useRef, useState, type ReactNode, type PointerEvent as RPointerEvent } from 'react';
import Icon from './Icon';

/**
 * A frosted panel that slides up over the home screen. Drag the handle down
 * or tap outside to close; the phone's Back button closes it too (see
 * useSheetState). The home screen stays underneath, so there is only ever one
 * place to come back to.
 */
export default function Sheet({ title, onClose, children, closing }: {
  title?: string; onClose: () => void; children: ReactNode; closing?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y0: number; dy: number } | null>(null);

  const onDown = (e: RPointerEvent) => {
    drag.current = { y0: e.clientY, dy: 0 };
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (ref.current) ref.current.style.transition = 'none';
  };
  const onMove = (e: RPointerEvent) => {
    if (!drag.current || !ref.current) return;
    const dy = Math.max(0, e.clientY - drag.current.y0);
    drag.current.dy = dy;
    ref.current.style.setProperty('--drag', `${dy}px`);
  };
  const onUp = () => {
    if (!drag.current || !ref.current) return;
    const { dy } = drag.current;
    drag.current = null;
    if (dy > 110) { onClose(); return; }
    ref.current.style.transition = 'transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1)';
    ref.current.style.setProperty('--drag', '0px');
  };

  // Keep keyboard focus inside the sheet while it's open.
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);

  return <>
    <div className={`sheet-backdrop${closing ? ' closing' : ''}`} onClick={onClose} />
    <div ref={ref} className={`sheet blur${closing ? ' closing' : ''}`} role="dialog" aria-modal="true"
      aria-label={title} tabIndex={-1}>
      <div className="sheet-grab" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <i />
      </div>
      {title && (
        <div className="sheet-head">
          <h1>{title}</h1>
          <button className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" size={20} /></button>
        </div>
      )}
      {children}
    </div>
  </>;
}

/**
 * Which sheet is open. Opening one adds a browser history entry, so the
 * phone's Back button (and the browser's) closes it instead of leaving the
 * app. Switching from one sheet to another reuses the entry.
 */
export function useSheetState<T>() {
  const [sheet, setSheet] = useState<T | null>(null);
  const [closing, setClosing] = useState(false);
  const pushed = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const finishClose = () => {
    setClosing(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { setSheet(null); setClosing(false); }, 230);
  };

  useEffect(() => {
    const onPop = () => {
      if (!pushed.current) return;
      pushed.current = false;
      finishClose();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const open = (s: T) => {
    clearTimeout(timer.current);
    setClosing(false);
    if (!pushed.current) {
      try { history.pushState({ reactrackSheet: true }, ''); pushed.current = true; } catch { /* sandboxed */ }
    }
    setSheet(s);
  };
  const close = () => {
    if (pushed.current) history.back(); // popstate finishes the close
    else finishClose();
  };
  return { sheet, open, close, closing };
}
