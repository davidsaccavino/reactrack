// Turns received summaries (summary.ts) into a priors file (priors.ts).
// Run by scripts/pool-priors.ts on the server side; nothing here runs in the app.
//
// Empirical Bayes throughout, so a food reported by a few people is pulled
// toward what is typical for all foods instead of being set by those few:
//
// - Inclusion. Each summary gives, per food, a Bayes factor: how much that
//   person's logs moved the odds that the food is involved, apart from where
//   their phone started. It is turned back into that person's chance under
//   the app's flat start (one food in however many they eat), and the foods
//   a person's logs point toward are scaled to add up to at most 1 within
//   one kind of symptom. That scaling matters: foods eaten together get the
//   same evidence, and counting both in full made the pooled chances roughly
//   double (seen on simulated users). Capping each person at one food's
//   worth can under-count people with two triggers, which errs toward the
//   app's old flat start, the safe side. A food's pooled chance is its people's
//   average, shrunk toward the average over all foods by a beta prior whose
//   strength is fitted to how much foods really differ (beta-binomial
//   empirical Bayes), so a food with few reports stays near the typical value.
// - Effect size: the spread of effects among people with the food involved,
//   shrunk toward the engine's general 2.
// - Timing: each person's onset (10th, 50th, 90th percentile) as a log-normal,
//   averaged over people.
// - Amount: a random-effects mean of log grams (DerSimonian-Laird), with the
//   spread between people, allowing for each person's own uncertainty and
//   the rounding in the summary.
//
// Foods and kinds of symptom reported by fewer than POOL.minPeople people are
// left out of the file (they fall back to the typical value), so no entry
// rests on a handful of people.

import type { SymptomClass } from '../../types';
import { SYMPTOM_CLASSES } from '../../types';
import { TIMING } from '../inference';
import { BAYES } from '../bayes';
import { PRIORS_SCHEMA, type PooledPriors, type TimingPrior, type ThresholdPrior } from './priors';
import { SUMMARY_ROUND, parseSummary, type PooledSummary } from './summary';

export const POOL = {
  minPeople: 20,          // per food (or kind of symptom) before it gets its own entry
  minTotal: 50,           // summaries before a file is made at all
  effectMinBF: 2,         // log BF above which a person's effect counts toward the effect spread
  effectPseudo: 10,       // the general slab counts as this many people
};

/** Latest summary per id, in arrival order (later replaces earlier); malformed ones dropped. */
export function latestPerPerson(raw: unknown[]): PooledSummary[] {
  const byId = new Map<string, PooledSummary>();
  for (const r of raw) { const s = parseSummary(r); if (s) { byId.delete(s.id); byId.set(s.id, s); } }
  return [...byId.values()];
}

/**
 * Each person's chance per food for one kind of symptom. Foods their logs
 * point toward share at most 1 between them (foods eaten together get the
 * same evidence); foods with no evidence for them keep their chance.
 */
function personShares(c: { foods: { g: string; bf: number }[] }): Map<string, number> {
  const ref = Math.min(0.5, 1 / Math.max(1, c.foods.length));
  const lr = Math.log(ref / (1 - ref));
  const q = c.foods.map(f => 1 / (1 + Math.exp(-(f.bf + lr))));
  const pos = c.foods.reduce((a, f, i) => a + (f.bf > 0 ? q[i] : 0), 0);
  const scale = pos > 1 ? 1 / pos : 1;
  return new Map(c.foods.map((f, i) => [f.g, f.bf > 0 ? q[i] * scale : q[i]]));
}

/** Beta-binomial empirical Bayes over foods: typical share, and each food's shrunk share. */
function shrink(foods: { sum: number; n: number }[]): { mean: number; perFood: number[] } {
  const N = foods.reduce((a, f) => a + f.n, 0);
  const m = Math.min(0.5, Math.max(1e-4, foods.reduce((a, f) => a + f.sum, 0) / N));
  // between-food variance of the raw shares, less what sampling alone would give
  const raw = foods.map(f => f.sum / f.n);
  const v = foods.reduce((a, f, i) => a + f.n * (raw[i] - m) ** 2, 0) / N;
  const within = foods.length * m * (1 - m) / N;   // sum of (n/N) * m(1-m)/n
  const between = Math.max(1e-6, v - within);
  const k = Math.min(300, Math.max(2, m * (1 - m) / between - 1));
  return { mean: m, perFood: foods.map(f => (f.sum + k * m) / (f.n + k)) };
}

function timingShape(ons: { q10: number; q50: number; q90: number }[]): TimingPrior {
  const { bins, minH, maxH } = TIMING;
  const lmin = Math.log(minH), lmax = Math.log(maxH);
  const shape = new Array<number>(bins).fill(0);
  const cdf = (x: number) => 0.5 * (1 + erf(x / Math.SQRT2));
  for (const o of ons) {
    const mu = Math.log(o.q50), sd = Math.max(0.15, (Math.log(o.q90) - Math.log(o.q10)) / 2.563);
    let prev = cdf((lmin - mu) / sd);
    const tot = cdf((lmax - mu) / sd) - prev || 1;
    for (let b = 0; b < bins; b++) {
      const edge = lmin + ((b + 1) / bins) * (lmax - lmin);
      const c = cdf((edge - mu) / sd);
      shape[b] += (c - prev) / tot / ons.length;
      prev = c;
    }
  }
  return { shape: shape.map(v => Math.round(v * 1e4) / 1e4), minH, maxH, people: ons.length };
}
function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}

function randomEffects(xs: { lg: number; s: number }[]): ThresholdPrior {
  const rv = SUMMARY_ROUND.logGrams ** 2 / 12;
  const v = xs.map(x => x.s * x.s + rv);
  const w = v.map(x => 1 / x);
  const sw = w.reduce((a, b) => a + b, 0);
  const muFE = xs.reduce((a, x, i) => a + w[i] * x.lg, 0) / sw;
  const Q = xs.reduce((a, x, i) => a + w[i] * (x.lg - muFE) ** 2, 0);
  const c = sw - w.reduce((a, b) => a + b * b, 0) / sw;
  const tau2 = Math.max(0, (Q - (xs.length - 1)) / c);
  const ws = v.map(x => 1 / (x + tau2));
  const mu = xs.reduce((a, x, i) => a + ws[i] * x.lg, 0) / ws.reduce((a, b) => a + b, 0);
  return { mu: Math.round(mu * 1000) / 1000, tau: Math.round(Math.sqrt(tau2) * 1000) / 1000, people: xs.length };
}

export function poolPriors(raw: unknown[], opts: { simulated: boolean; createdAt?: string; note?: string }): PooledPriors | null {
  const people = latestPerPerson(raw);
  if (people.length < POOL.minTotal) return null;
  const out: PooledPriors = {
    schema: PRIORS_SCHEMA, simulated: opts.simulated, createdAt: opts.createdAt ?? new Date().toISOString().slice(0, 10),
    people: people.length, ...(opts.note ? { note: opts.note } : {}),
    inclusion: {}, inclusionOther: {}, slabSd: {}, timing: {}, threshold: {},
  };
  const effects = new Map<string, number[]>();
  for (const cls of SYMPTOM_CLASSES) {
    const byFood = new Map<string, number[]>();
    for (const p of people) for (const c of p.classes) if (c.c === cls) {
      const share = personShares(c);
      for (const f of c.foods) {
        (byFood.get(f.g) ?? byFood.set(f.g, []).get(f.g)!).push(share.get(f.g)!);
        if (f.e != null && f.bf >= POOL.effectMinBF) (effects.get(f.g) ?? effects.set(f.g, []).get(f.g)!).push(f.e);
      }
    }
    const foods = [...byFood.keys()].sort();
    const reporters = new Set(people.filter(p => p.classes.some(c => c.c === cls)).map(p => p.id)).size;
    if (reporters < POOL.minPeople || !foods.length) continue;
    const h = shrink(foods.map(g => { const xs = byFood.get(g)!; return { sum: xs.reduce((a, x) => a + x, 0), n: xs.length }; }));
    out.inclusionOther[cls] = Math.round(h.mean * 1e4) / 1e4;
    const inc: Record<string, number> = {};
    foods.forEach((g, i) => { if (byFood.get(g)!.length >= POOL.minPeople) inc[g] = Math.round(h.perFood[i] * 1e4) / 1e4; });
    out.inclusion[cls] = inc;
    const ons = people.flatMap(p => p.onsets.filter(o => o.c === cls));
    if (ons.length >= POOL.minPeople) out.timing[cls as SymptomClass] = timingShape(ons);
  }
  for (const [g, es] of effects) {
    if (es.length < POOL.minPeople) continue;
    const ms = es.reduce((a, e) => a + e * e, 0) / es.length;
    const v = (es.length * ms + POOL.effectPseudo * BAYES.slabSd ** 2) / (es.length + POOL.effectPseudo);
    out.slabSd[g] = Math.round(Math.sqrt(v) * 100) / 100;
  }
  const ths = new Map<string, { lg: number; s: number }[]>();
  for (const p of people) for (const t of p.thresholds) (ths.get(t.g) ?? ths.set(t.g, []).get(t.g)!).push({ lg: t.lg, s: t.s });
  for (const [g, xs] of ths) if (xs.length >= POOL.minPeople) out.threshold[g] = randomEffects(xs);
  return out;
}
