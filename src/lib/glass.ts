import { useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';

// Frosted glass (backdrop blur) is cheap on most phones but can stutter in
// older Android WebViews. "auto" turns it off when the first second of
// animation runs slowly; the setting can force it on or off.
export type GlassMode = 'auto' | 'on' | 'off';
export const GLASS_KEY = 'glassMode';

export const parseGlassMode = (v: unknown): GlassMode => (v === 'on' || v === 'off' ? v : 'auto');

let probe: Promise<boolean> | null = null;
/** True when frames come slower than about 40 a second while the app starts. */
function looksSlow(): Promise<boolean> {
  if (probe) return probe;
  probe = new Promise(resolve => {
    if (typeof requestAnimationFrame === 'undefined') { resolve(false); return; }
    const times: number[] = [];
    const step = (t: number) => {
      times.push(t);
      if (times.length < 45) { requestAnimationFrame(step); return; }
      // skip the first frames, which include start-up work
      const span = times.slice(10);
      const avg = (span[span.length - 1] - span[0]) / (span.length - 1);
      resolve(avg > 25);
    };
    // let the first paint settle
    setTimeout(() => requestAnimationFrame(step), 600);
  });
  return probe;
}

/** Keeps the `lite` class on <html> in step with the setting and the probe. */
export function useGlassMode() {
  const mode = useLiveQuery(async () => parseGlassMode((await db.meta.get(GLASS_KEY))?.value), []);
  useEffect(() => {
    if (!mode) return;
    const root = document.documentElement;
    if (mode !== 'auto') { root.classList.toggle('lite', mode === 'off'); return; }
    let live = true;
    looksSlow().then(slow => { if (live) root.classList.toggle('lite', slow); });
    return () => { live = false; };
  }, [mode]);
}
