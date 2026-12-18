// Pure helpers behind the home screen's charts: the check-in streak, the
// four-week strip, where foods sit on the 24-hour clock, and the bubble
// layout of foods eaten. No imports, so tests can run them directly.

export interface DayCell {
  day: string;        // YYYY-MM-DD, local
  meals: number;
  symptoms: number;
  checked: boolean;   // the end-of-day check-in was done
  today: boolean;
  future: boolean;
}

/** Local calendar day, YYYY-MM-DD (same as the engine's dayKey). */
export function localDay(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Midnight of the local day d days from t's day (d may be negative). */
function shiftDay(t: number, d: number): number {
  const x = new Date(t);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() + d);
  return x.getTime();
}

/**
 * Days in a row with a check-in, counting back from today. A streak that ran
 * through yesterday still stands while today isn't checked in yet.
 */
export function checkinStreak(checkinDays: Iterable<string>, now: number): number {
  const have = new Set(checkinDays);
  let d = have.has(localDay(now)) ? 0 : -1;
  let n = 0;
  while (have.has(localDay(shiftDay(now, d)))) { n++; d--; }
  return n;
}

/**
 * The last `weeks` weeks as rows of Monday..Sunday, ending with this week.
 * Days after today are marked future.
 */
export function weekGrid(
  eatTimes: number[], symptomTimes: number[], checkinDays: Iterable<string>, now: number, weeks = 4,
): DayCell[] {
  const today = localDay(now);
  const dow = (new Date(now).getDay() + 6) % 7; // Monday = 0
  const start = shiftDay(now, -dow - 7 * (weeks - 1));
  const meals = new Map<string, number>(), syms = new Map<string, number>();
  for (const t of eatTimes) { const k = localDay(t); meals.set(k, (meals.get(k) ?? 0) + 1); }
  for (const t of symptomTimes) { const k = localDay(t); syms.set(k, (syms.get(k) ?? 0) + 1); }
  const checked = new Set(checkinDays);
  const out: DayCell[] = [];
  for (let i = 0; i < weeks * 7; i++) {
    const t = shiftDay(start, i);
    const day = localDay(t);
    out.push({
      day, meals: meals.get(day) ?? 0, symptoms: syms.get(day) ?? 0, checked: checked.has(day),
      today: day === today, future: t > now && day !== today,
    });
  }
  return out;
}

/** Hours since local midnight, 0..24. */
export function hourOfDay(t: number): number {
  const d = new Date(t);
  return d.getHours() + d.getMinutes() / 60;
}

/** Point on a clock face: hour 0 at the top, going clockwise. */
export function clockPoint(hour: number, r: number, cx = 0, cy = 0): [number, number] {
  const a = (hour / 24) * Math.PI * 2 - Math.PI / 2;
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
}

/** SVG path of a ring slice between two hours (inner radius r0, outer r1). */
export function clockArc(h0: number, h1: number, r0: number, r1: number, cx = 0, cy = 0): string {
  const a = Math.max(0, h0), b = Math.min(24, h1);
  if (b <= a) return '';
  const large = b - a > 12 ? 1 : 0;
  const [x0, y0] = clockPoint(a, r1, cx, cy), [x1, y1] = clockPoint(b, r1, cx, cy);
  const [x2, y2] = clockPoint(b, r0, cx, cy), [x3, y3] = clockPoint(a, r0, cx, cy);
  const f = (n: number) => n.toFixed(2);
  return `M${f(x0)} ${f(y0)}A${r1} ${r1} 0 ${large} 1 ${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}A${r0} ${r0} 0 ${large} 0 ${f(x3)} ${f(y3)}Z`;
}

export interface Bubble { key: string; r: number; x: number; y: number }

/**
 * Lay out circles (largest first) as close to the middle as they fit without
 * overlapping, spiralling outwards. Deterministic, so the picture only moves
 * when the data does.
 */
export function packBubbles(items: { key: string; r: number }[], gap = 4): Bubble[] {
  const placed: Bubble[] = [];
  const sorted = [...items].sort((a, b) => b.r - a.r || a.key.localeCompare(b.key));
  for (const it of sorted) {
    if (placed.length === 0) { placed.push({ ...it, x: 0, y: 0 }); continue; }
    let done = false;
    for (let s = 0; s < 4000 && !done; s++) {
      const a = s * 0.35, d = 2 + s * 0.9;
      const x = Math.cos(a) * d * 1.35, y = Math.sin(a) * d; // a little wider than tall
      if (placed.every(p => Math.hypot(p.x - x, p.y - y) >= p.r + it.r + gap)) {
        placed.push({ ...it, x, y }); done = true;
      }
    }
    if (!done) placed.push({ ...it, x: 0, y: placed.reduce((m, p) => Math.max(m, p.y + p.r), 0) + it.r + gap });
  }
  return placed;
}

/** Bounding box of a bubble layout, for the SVG viewBox. */
export function bubbleBounds(b: Bubble[], pad = 4): { x: number; y: number; w: number; h: number } {
  if (b.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
  const x0 = Math.min(...b.map(p => p.x - p.r)) - pad, x1 = Math.max(...b.map(p => p.x + p.r)) + pad;
  const y0 = Math.min(...b.map(p => p.y - p.r)) - pad, y1 = Math.max(...b.map(p => p.y + p.r)) + pad;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Dots for an icon array: with up to `max` meals, one dot per meal; with
 * more, `max` dots each standing for an equal share. `hits` dots are filled.
 */
export function dotArray(k: number, n: number, max = 30): { dots: number; hits: number; perDot: number } {
  if (n <= 0) return { dots: 0, hits: 0, perDot: 1 };
  if (n <= max) return { dots: n, hits: k, perDot: 1 };
  const dots = 20;
  return { dots, hits: Math.round((k / n) * dots), perDot: n / dots };
}

/** Where a value sits on a log scale from lo to hi, 0..1 (for the "times as often" strip). */
export function logPos(x: number, lo: number, hi: number): number {
  if (!(x > 0)) return 0;
  const p = (Math.log(x) - Math.log(lo)) / (Math.log(hi) - Math.log(lo));
  return Math.min(1, Math.max(0, p));
}
