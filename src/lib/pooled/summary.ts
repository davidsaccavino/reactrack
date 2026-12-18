// What leaves the phone when a person opts in to pooled sharing.
//
// One summary per person, rebuilt from the model the phone already trained.
// It holds coarse per-food numbers only. It never holds the diary itself:
// no meal or symptom times, no dates, no product names or barcodes, no
// free text, no allergy list, no weights or nutrition, no location, no
// account (ReacTrack has none) and no device identifier. The id is a random
// number made when the person opts in, used only so a newer summary
// replaces their older one and so they can ask for it to be deleted; it is
// replaced every time they opt in again.
//
// Protections:
// - Nothing is built until the logs are long enough to say something
//   (SUMMARY_MIN) and only for kinds of symptom the model was fitted on.
// - Foods are named only by ReacTrack's fixed list of food groups (milk,
//   gluten, MSG...), never by product.
// - Every number is rounded to a coarse step, and counts are put in wide
//   buckets ("10 to 29 meals").
// - Random noise (Laplace) is added to each food's evidence before rounding,
//   so any one summary is an unreliable record of that person's results;
//   the pooling script allows for it.
// - Foods eaten fewer than SUMMARY_MIN.foodMeals times are left out, as an
//   unusual food eaten a few times says more about who someone is than about
//   what it does.
//
// Risk that remains: the set of foods someone eats regularly, with which of
// them are linked to which kind of symptom, is still a rough fingerprint. A
// person who already knows a lot about someone's diet and symptoms might
// pick that summary out. The server also sees the phone's internet address
// when the summary arrives, unless the host drops it.

import type { ModelState, SymptomClass } from '../../types';
import { mulberry } from '../bayes';
import { TIMING } from '../inference';

export const SUMMARY_SCHEMA = 1;

export const SUMMARY_MIN = {
  days: 42,             // six weeks of logs
  analysedMeals: 60,
  foodMeals: 5,         // meals with a food before it is listed
  onsetBasis: 12,       // symptoms' worth before an onset is listed
};

export const SUMMARY_ROUND = {
  logBF: 0.5,
  maxLogBF: 6,
  effect: 0.25,
  maxEffect: 4,
  logGrams: 0.25,       // about 28% steps
  noise: 0.5,           // Laplace scale added to each food's log Bayes factor
};

/** Lower ends of the buckets counts are reported in. */
const MEAL_BUCKETS = [5, 10, 30, 100, 300];
const DAY_BUCKETS = [42, 90, 180, 365];

export interface SummaryFood {
  g: string;            // food group key
  bf: number;           // log Bayes factor, noised and rounded
  n: number;            // meals with it, bucket lower end
  e?: number;           // effect on the log-odds when involved, rounded
}
export interface SummaryClass {
  c: SymptomClass;
  n: number;            // fitted meals, bucket lower end
  foods: SummaryFood[];
}
export interface SummaryOnset {
  c: SymptomClass;
  q10: number; q50: number; q90: number;   // hours, rounded to the engine's timing bins
}
export interface SummaryThreshold {
  g: string;
  lg: number;           // log grams, rounded
  s: number;            // standard error of log grams, rounded
}
export interface PooledSummary {
  schema: number;
  id: string;
  app: string;          // major.minor version
  days: number;         // bucket lower end
  classes: SummaryClass[];
  onsets: SummaryOnset[];
  thresholds: SummaryThreshold[];
}

const roundTo = (x: number, step: number) => Math.round(x / step) * step;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const bucket = (n: number, edges: number[]) => { let b = 0; for (const e of edges) if (n >= e) b = e; return b; };
/** Round hours to the middle of the engine's log-spaced timing bin they fall in. */
export function roundHours(h: number): number {
  const { bins, minH, maxH } = TIMING;
  const lmin = Math.log(minH), lmax = Math.log(maxH);
  const b = clamp(Math.floor(((Math.log(clamp(h, minH, maxH)) - lmin) / (lmax - lmin)) * bins), 0, bins - 1);
  return Math.round(Math.exp(lmin + ((b + 0.5) / bins) * (lmax - lmin)) * 100) / 100;
}

function laplace(rnd: () => number, b: number): number {
  const u = rnd() - 0.5;
  return -b * Math.sign(u) * Math.log(1 - 2 * Math.abs(u));
}

/** A random id for a summary: 128 bits, hex. Not derived from anything about the person or phone. */
export function newSummaryId(): string {
  const a = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(a);
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
  return Array.from(a, x => x.toString(16).padStart(2, '0')).join('');
}

/**
 * The summary for one trained model, or null when the logs are too short.
 * noiseSeed makes the noise repeatable in tests; the app leaves it out.
 */
export function buildSummary(model: ModelState, id: string, app: string, noiseSeed?: number): PooledSummary | null {
  if (!model.ready || model.readiness.days < SUMMARY_MIN.days || model.nAnalysed < SUMMARY_MIN.analysedMeals) return null;
  const rnd = noiseSeed != null ? mulberry(noiseSeed) : Math.random;
  const R = SUMMARY_ROUND;
  const classes: SummaryClass[] = [];
  for (const l of model.likelihoods ?? []) {
    const ev = (l.evidence ?? []).filter(f => f.meals >= SUMMARY_MIN.foodMeals);
    if (!ev.length) continue;
    classes.push({
      c: l.symptomClass, n: bucket(l.meals, MEAL_BUCKETS),
      foods: ev.map(f => ({
        g: f.group,
        bf: roundTo(clamp(f.logBF + laplace(rnd, R.noise), -R.maxLogBF, R.maxLogBF), R.logBF),
        n: bucket(f.meals, MEAL_BUCKETS),
        ...(f.effect != null && f.logBF > 0 ? { e: roundTo(clamp(f.effect, -R.maxEffect, R.maxEffect), R.effect) } : {}),
      })),
    });
  }
  const onsets: SummaryOnset[] = (model.onsets ?? []).filter(o => o.basis >= SUMMARY_MIN.onsetBasis)
    .map(o => ({ c: o.symptomClass, q10: roundHours(o.q10), q50: roundHours(o.median), q90: roundHours(o.q90) }));
  const thresholds: SummaryThreshold[] = [];
  for (const s of model.suspects) {
    const th = s.threshold;
    if (!th || s.groups.length !== 1) continue;
    const t = th.own ?? th;
    thresholds.push({
      g: s.groups[0],
      lg: roundTo(Math.log(t.grams), R.logGrams),
      s: roundTo(Math.max(0.05, (Math.log(t.hi) - Math.log(t.lo)) / (2 * 1.645)), 0.05),
    });
  }
  if (!classes.length && !onsets.length && !thresholds.length) return null;
  return { schema: SUMMARY_SCHEMA, id, app: app.split('.').slice(0, 2).join('.'), days: bucket(model.readiness.days, DAY_BUCKETS), classes, onsets, thresholds };
}

/** Checks a received summary's shape (used by the pooling script). Drops anything it doesn't know. */
export function parseSummary(raw: unknown): PooledSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.schema !== SUMMARY_SCHEMA || typeof r.id !== 'string' || !/^[0-9a-f]{32}$/.test(r.id)) return null;
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
  const CLS = ['gi', 'skin', 'neuro', 'other'];
  const arr = (x: unknown) => (Array.isArray(x) ? x : []);
  const classes = arr(r.classes).filter((c): c is SummaryClass => !!c && CLS.includes(c.c) && Array.isArray(c.foods))
    .map(c => ({ c: c.c, n: num(c.n) ? c.n : 0,
      foods: c.foods.filter(f => f && typeof f.g === 'string' && num(f.bf) && num(f.n))
        .map(f => ({ g: f.g, bf: f.bf, n: f.n, ...(num(f.e) ? { e: f.e } : {}) })) }));
  const onsets = arr(r.onsets).filter((o): o is SummaryOnset => !!o && CLS.includes(o.c) && num(o.q10) && num(o.q50) && num(o.q90) && o.q10 > 0)
    .map(o => ({ c: o.c, q10: o.q10, q50: o.q50, q90: o.q90 }));
  const thresholds = arr(r.thresholds).filter((t): t is SummaryThreshold => !!t && typeof t.g === 'string' && num(t.lg) && num(t.s))
    .map(t => ({ g: t.g, lg: t.lg, s: t.s }));
  return { schema: SUMMARY_SCHEMA, id: r.id, app: typeof r.app === 'string' ? r.app : '', days: num(r.days) ? (r.days as number) : 0, classes, onsets, thresholds };
}
