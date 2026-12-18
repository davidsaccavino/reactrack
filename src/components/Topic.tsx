import { useEffect, useId, useState, type ReactNode } from 'react';
import Icon, { type IconName } from './Icon';

const OPEN_EVENT = 'reactrack:open-topic';
const stored = (id: string): boolean | null => {
  try {
    const v = localStorage.getItem(`topic:${id}`);
    return v === null ? null : v === '1';
  } catch { return null; }
};

/** Opens a topic and scrolls its page down to it. */
export function openTopic(id: string) {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: id }));
  requestAnimationFrame(() => {
    const el = document.getElementById(`topic-${id}`);
    const page = el?.closest('.page');
    if (el && page instanceof HTMLElement) page.scrollTo({ top: Math.max(0, el.offsetTop - 8), behavior: 'smooth' });
  });
}

/**
 * One labeled part of a page. Its header always shows, with the
 * current state in a line under the title, so nothing has to be looked for;
 * the body folds open in place. Whether it's open is remembered.
 */
export default function Topic({ id, icon, tone, title, summary, defaultOpen = false, children }: {
  id: string; icon: IconName; tone?: 'meal' | 'symptom' | 'red'; title: string; summary: ReactNode;
  defaultOpen?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(() => stored(id) ?? defaultOpen);
  const bodyId = useId();
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent).detail === id) setOpen(true); };
    window.addEventListener(OPEN_EVENT, on);
    return () => window.removeEventListener(OPEN_EVENT, on);
  }, [id]);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try { localStorage.setItem(`topic:${id}`, next ? '1' : '0'); } catch { /* private mode */ }
  };
  return (
    <section className="topic" id={`topic-${id}`}>
      <button className="topic-head" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
        <span className={`card-icon${tone ? ` ${tone}` : ''}`}><Icon name={icon} size={20} /></span>
        <span className="topic-title"><b>{title}</b><span>{summary}</span></span>
        <span className="topic-chev"><Icon name="chevron" size={20} /></span>
      </button>
      <div className={`topic-body${open ? ' open' : ''}`} id={bodyId}>
        <div inert={!open}>{children}</div>
      </div>
    </section>
  );
}
