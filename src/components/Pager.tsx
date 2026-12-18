import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';

/**
 * Side-by-side pages you swipe between. Swiping is the browser's own
 * scroll-snap, so it feels native and costs no JavaScript per frame; the
 * tab ink follows the swipe through the --pager CSS variable.
 */
export default function Pager({ index, onIndex, labels, children }: {
  index: number; onIndex: (i: number) => void; labels: string[]; children: ReactNode[];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const indexRef = useRef(index);
  const target = useRef<{ left: number; until: number } | null>(null);
  useEffect(() => { indexRef.current = index; });

  const progress = (el: HTMLElement) =>
    document.documentElement.style.setProperty('--pager', String(el.scrollLeft / Math.max(1, el.clientWidth)));

  // Open on the starting page without an animation, and stay on the same
  // page when the window is resized or the phone is turned.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => { el.scrollLeft = indexRef.current * el.clientWidth; progress(el); };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, []);

  // A tab tap moves the pages; a swipe has already moved them.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const left = index * el.clientWidth;
    if (Math.abs(el.scrollLeft - left) < 2) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.current = { left, until: Date.now() + 900 };
    el.scrollTo({ left, behavior: reduce ? 'auto' : 'smooth' });
  }, [index]);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    progress(el);
    const t = target.current;
    if (t) {
      // ignore the pages passed on the way to a tapped tab
      if (Math.abs(el.scrollLeft - t.left) > 2 && Date.now() < t.until) return;
      target.current = null;
    }
    const i = Math.round(el.scrollLeft / Math.max(1, el.clientWidth));
    if (i !== indexRef.current) { indexRef.current = i; onIndex(i); }
  };

  return (
    <div className="pager" ref={ref} onScroll={onScroll}>
      {children.map((c, i) => (
        <section key={i} className="page" id={`page-${i}`} role="tabpanel" aria-label={labels[i]}>
          <div className="page-inner">{c}</div>
        </section>
      ))}
    </div>
  );
}

/** The page names under the top bar: always visible, tap to go. */
export function PageTabs({ index, labels, onPick }: { index: number; labels: string[]; onPick: (i: number) => void }) {
  return (
    <div className="tabs" role="tablist" style={{ '--n': labels.length } as CSSProperties}>
      {labels.map((l, i) => (
        <button key={l} role="tab" aria-selected={i === index} aria-controls={`page-${i}`} onClick={() => onPick(i)}>{l}</button>
      ))}
      <span className="tab-ink" aria-hidden="true" />
    </div>
  );
}
