// Bowel movements: stool form in plain words, and how the engine reads them.
//
// For gut trouble the stool itself is often the main thing that changes, so a
// hard or loose stool counts as a gut symptom (constipation or diarrhea) at
// the time it was logged. A typical one (types 3 to 5) counts as nothing:
// it is neither a symptom nor proof of a symptom-free day, which the evening
// check-in already says.
//
// Two things keep one episode from counting several times:
// - loose (or hard) stools within CLUSTER_HOURS of each other count once,
//   at the first, with the strongest severity among them;
// - a stool already covered by a symptom the person logged themselves (the
//   same symptom within CLUSTER_HOURS) adds nothing.
import type { BowelEvent, EatEvent, ReactionEvent, StoolForm, SymptomKey } from '../types';
import { symptomDef } from '../types';

export const CLUSTER_HOURS = 3;
const HOUR = 3_600_000;

export const STOOL_FORMS: { form: StoolForm; label: string; hint: string }[] = [
  { form: 1, label: 'Separate hard lumps', hint: 'hard' },
  { form: 2, label: 'Lumpy, sausage-shaped', hint: 'hard' },
  { form: 3, label: 'Sausage with cracks', hint: 'typical' },
  { form: 4, label: 'Smooth and soft', hint: 'typical' },
  { form: 5, label: 'Soft blobs, clear edges', hint: 'typical' },
  { form: 6, label: 'Mushy, ragged edges', hint: 'loose' },
  { form: 7, label: 'Watery, no solid pieces', hint: 'loose' },
];

export const stoolLabel = (f: StoolForm) => STOOL_FORMS[f - 1]?.label ?? `Type ${f}`;

/** The symptom a stool form stands for, if any. */
export function stoolSymptom(form: number): SymptomKey | null {
  if (form <= 2) return 'constipation';
  if (form >= 6) return 'diarrhea';
  return null;
}

/** How strong: the extreme types and a rush count for more. */
export function stoolSeverity(b: Pick<BowelEvent, 'form' | 'urgent'>): 1 | 2 | 3 {
  const base = b.form === 1 || b.form === 7 ? 2 : 1;
  return Math.min(3, base + (b.urgent ? 1 : 0)) as 1 | 2 | 3;
}

/**
 * The symptoms the engine adds for hard and loose stools, beside the ones the
 * person logged. Never stored.
 */
export function stoolReactions(bowels: BowelEvent[], logged: ReactionEvent[]): ReactionEvent[] {
  const out: ReactionEvent[] = [];
  const sorted = [...bowels].filter(b => Number.isFinite(b.timestamp)).sort((a, b) => a.timestamp - b.timestamp);
  const covered = (symptom: SymptomKey, t: number) =>
    logged.some(r => r.symptom === symptom && Math.abs(r.timestamp - t) <= CLUSTER_HOURS * HOUR);
  let last: ReactionEvent | undefined;
  let lastStool = -Infinity;
  for (const b of sorted) {
    const symptom = stoolSymptom(b.form);
    if (!symptom) continue;
    const severity = stoolSeverity(b);
    if (last && last.symptom === symptom && b.timestamp - lastStool <= CLUSTER_HOURS * HOUR) {
      // same episode: keep the first time, the strongest severity
      if (severity > last.severity) last.severity = severity;
      lastStool = b.timestamp;
      continue;
    }
    lastStool = b.timestamp;
    if (covered(symptom, b.timestamp)) { last = { timestamp: b.timestamp, symptom, severity }; continue; }
    last = { timestamp: b.timestamp, symptom, severity, notes: 'from a bowel movement' };
    out.push(last);
  }
  return out;
}

/** Everything the engine reads as a symptom: logged ones plus hard and loose stools. */
export function engineReactions(logged: ReactionEvent[], bowels: BowelEvent[]): ReactionEvent[] {
  const extra = stoolReactions(bowels, logged);
  return extra.length ? [...logged, ...extra] : logged;
}

/** A week's stools by kind, for a summary line. */
export function stoolCounts(bowels: BowelEvent[], from: number, to: number) {
  const inRange = bowels.filter(b => b.timestamp >= from && b.timestamp < to);
  return {
    total: inRange.length,
    hard: inRange.filter(b => b.form <= 2).length,
    typical: inRange.filter(b => b.form >= 3 && b.form <= 5).length,
    loose: inRange.filter(b => b.form >= 6).length,
    urgent: inRange.filter(b => b.urgent).length,
  };
}

// ---------- summaries: for the person and for a doctor ----------
// Plain counts on the 7-type scale. They name no condition: what a share of
// hard or loose stools means is for a clinician to say.

const DAY = 24 * HOUR;
export const SUMMARY_DAYS = 90;

export interface StoolWeek { start: number; total: number; hard: number; typical: number; loose: number; urgent: number }
export interface StoolSummary {
  from: number; to: number; days: number;
  total: number;
  perDay: number;
  byType: number[];          // index 0 = type 1
  hard: number; typical: number; loose: number; urgent: number;
  hardDays: number; looseDays: number;   // days with at least one of each
  weeks: StoolWeek[];        // oldest first, whole weeks ending at `to`
}

function dayStart(t: number) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
function dayOf(t: number) { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }

/**
 * Stools over the last `maxDays` days up to `now` (from the first one logged,
 * if that's later), by type and by week. Null when fewer than `minStools`
 * were logged in that time.
 */
export function stoolSummary(bowels: BowelEvent[], now: number, o: { maxDays?: number; weeks?: number; minStools?: number } = {}): StoolSummary | null {
  const maxDays = o.maxDays ?? SUMMARY_DAYS;
  const end = dayStart(now) + DAY;
  const inRange = bowels.filter(b => Number.isFinite(b.timestamp) && b.timestamp >= end - maxDays * DAY && b.timestamp < end && isStoolForm(b.form));
  if (inRange.length < (o.minStools ?? 1)) return null;
  const from = dayStart(Math.min(...inRange.map(b => b.timestamp)));
  const days = Math.max(1, Math.round((end - from) / DAY));
  const byType = [0, 0, 0, 0, 0, 0, 0];
  for (const b of inRange) byType[b.form - 1]++;
  const c = stoolCounts(inRange, -Infinity, Infinity);
  const nWeeks = Math.max(1, Math.min(o.weeks ?? 8, Math.ceil(days / 7)));
  const weeks: StoolWeek[] = [];
  for (let w = nWeeks - 1; w >= 0; w--) {
    const start = end - (w + 1) * 7 * DAY;
    const k = stoolCounts(inRange, start, start + 7 * DAY);
    weeks.push({ start, total: k.total, hard: k.hard, typical: k.typical, loose: k.loose, urgent: k.urgent });
  }
  return {
    from, to: end, days, total: c.total, perDay: c.total / days, byType,
    hard: c.hard, typical: c.typical, loose: c.loose, urgent: c.urgent,
    hardDays: new Set(inRange.filter(b => b.form <= 2).map(b => dayOf(b.timestamp))).size,
    looseDays: new Set(inRange.filter(b => b.form >= 6).map(b => dayOf(b.timestamp))).size,
    weeks,
  };
}

export interface RateCount { k: number; n: number }
export interface StoolAfter { loose: { with: RateCount; without: RateCount }; hard: { with: RateCount; without: RateCount } }

/**
 * For a food the engine linked to gut symptoms: how often a loose (or hard)
 * stool followed meals with it, inside the usual window for diarrhea (or
 * constipation), against other scanned meals. Descriptive only: the link
 * itself has already passed the engine's chance check. Meals with unknown
 * ingredients count on neither side. Null when no stool was logged.
 */
export function stoolAfter(eats: EatEvent[], bowels: BowelEvent[], groups: string[], minGrams: Record<string, number> = {}): StoolAfter | null {
  if (!bowels.length) return null;
  const times = (pred: (f: number) => boolean) => bowels.filter(b => pred(b.form)).map(b => b.timestamp).sort((a, b) => a - b);
  const looseT = times(f => f >= 6), hardT = times(f => f <= 2);
  const firstStool = Math.min(...bowels.map(b => b.timestamp));
  const has = (e: EatEvent) => groups.some(g => (e.exposures[g] ?? 0) > 0 && (e.quick || (e.exposures[g] ?? 0) >= (minGrams[g] ?? 0)));
  const free = (e: EatEvent) => !e.unscanned && groups.every(g => !(e.exposures[g] > 0)) && (!e.quick || groups.every(g => e.absent?.includes(g)));
  // only meals since the person started logging stools
  const meals = eats.filter(e => e.timestamp >= firstStool - DAY && !e.unscanned);
  const count = (ts: number[], [lo, hi]: [number, number]) => {
    const r = { with: { k: 0, n: 0 }, without: { k: 0, n: 0 } };
    for (const e of meals) {
      const side = has(e) ? r.with : free(e) ? r.without : null;
      if (!side) continue;
      side.n++;
      if (ts.some(t => t >= e.timestamp + lo * HOUR && t <= e.timestamp + hi * HOUR)) side.k++;
    }
    return r;
  };
  return { loose: count(looseT, symptomDef('diarrhea').windowHours), hard: count(hardT, symptomDef('constipation').windowHours) };
}

/** Sentences for a linked food: how often loose and hard stools followed it, against other meals. */
export function stoolAfterSentences(st: StoolAfter, others = 'other meals', types = true): string[] {
  const out: string[] = [];
  const pc = (k: number, n: number) => `${Math.round((100 * k) / Math.max(1, n))}%`;
  const one = (kind: string, which: string, r: StoolAfter['loose']) => {
    if (!r.with.n || !(r.with.k + r.without.k)) return;
    out.push(`${kind} stools${types ? ` (types ${which})` : ''} followed ${r.with.k} of ${r.with.n} meals with it`
      + `${types ? ` (${pc(r.with.k, r.with.n)})` : ''}, against ${r.without.k} of ${r.without.n} ${others}`
      + `${types ? ` (${pc(r.without.k, r.without.n)})` : ''}.`);
  };
  one('Loose', '6 and 7', st.loose);
  one('Hard', '1 and 2', st.hard);
  return out;
}

export const isStoolForm = (x: unknown): x is StoolForm =>
  typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 7;

export function isBowelEvent(x: unknown): x is BowelEvent {
  if (typeof x !== 'object' || x === null) return false;
  const b = x as Record<string, unknown>;
  return typeof b.timestamp === 'number' && Number.isFinite(b.timestamp) && isStoolForm(b.form)
    && (b.urgent === undefined || typeof b.urgent === 'boolean')
    && (b.notes === undefined || typeof b.notes === 'string');
}
