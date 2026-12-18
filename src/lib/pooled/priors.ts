// Pooled starting guesses ("priors") for the on-device engine.
//
// A priors file is made by scripts/pool-priors.ts from the summaries that
// people who opted in to sharing sent (see summary.ts). It holds population
// numbers only: no one's logs and nothing about any one person. The engine
// still learns each person's own triggers from their own logs on their phone;
// the file only sets where it starts:
//
// - inclusion: per kind of symptom and food, how often that food is involved
//   across people. Replaces the flat "about one food per kind of symptom"
//   starting chance in the all-foods model (bayes.ts).
// - slabSd: per food, how large its effect on the odds usually is when it is
//   involved. Replaces the general 2 (log-odds) for that food.
// - timing: per kind of symptom, the share of symptoms starting at each time
//   after eating (log-spaced bins). Sets the starting onset window and is
//   blended with the person's own timing while they have few symptoms.
// - threshold: per food, the typical amount from which symptoms start
//   (log grams, with the spread between people). Picks where in the gap the
//   person's own data leaves the amount falls, and narrows its likely range.
//
// A file marked simulated is never used by the app (activePriors), only by
// tests and the measurement script.

import type { SymptomClass } from '../../types';
import bundled from './pooledPriors.json';

export const PRIORS_SCHEMA = 1;

export interface TimingPrior {
  /** Share of symptoms per bin, bins log-spaced from minH to maxH hours. */
  shape: number[];
  minH: number;
  maxH: number;
  people: number;
}

export interface ThresholdPrior {
  /** Mean of log grams across people, and the spread between people (sd of log grams). */
  mu: number;
  tau: number;
  people: number;
}

export interface PooledPriors {
  schema: number;
  /** True for a file built from simulated users: never used for real results. */
  simulated: boolean;
  createdAt: string;
  /** People whose summaries went into the file (latest summary per person). */
  people: number;
  note?: string;
  inclusion: Partial<Record<SymptomClass, Record<string, number>>>;
  /** Fallback inclusion for a food the file doesn't list, per kind of symptom. */
  inclusionOther: Partial<Record<SymptomClass, number>>;
  slabSd: Record<string, number>;
  timing: Partial<Record<SymptomClass, TimingPrior>>;
  threshold: Record<string, ThresholdPrior>;
}

/** Limits that keep one priors file from overriding a person's own logs. */
export const PRIOR_LIMITS = {
  minInclusion: 0.002,
  maxInclusion: 0.35,
  minSlabSd: 1,
  maxSlabSd: 3,
  timingWeight: 8,       // the pooled timing counts as this many symptoms of the person's own
  timingMinOwn: 12,      // symptoms' worth of the person's own timing before it is learned (20 without a prior)
  minThresholdTau: 0.25, // never trust the population's typical amount more than this (log grams)
};

export function isPriors(x: unknown): x is PooledPriors {
  if (!x || typeof x !== 'object') return false;
  const p = x as Partial<PooledPriors>;
  return p.schema === PRIORS_SCHEMA && typeof p.simulated === 'boolean' && !!p.inclusion && typeof p.inclusion === 'object'
    && !!p.slabSd && !!p.timing && !!p.threshold && !!p.inclusionOther;
}

/** The bundled file, whatever it is (tests and the measurement script). */
export function bundledPriors(): PooledPriors | undefined {
  return isPriors(bundled) ? bundled : undefined;
}

/** The priors the app uses: the bundled file, unless it is simulated or malformed. */
export function activePriors(): PooledPriors | undefined {
  const p = bundledPriors();
  return p && !p.simulated ? p : undefined;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Starting chance that a food is involved in a kind of symptom, or undefined for the general one. */
export function inclusionOf(p: PooledPriors | undefined, cls: SymptomClass, group: string): number | undefined {
  if (!p) return undefined;
  const v = p.inclusion[cls]?.[group] ?? p.inclusionOther[cls];
  return v == null || !Number.isFinite(v) ? undefined : clamp(v, PRIOR_LIMITS.minInclusion, PRIOR_LIMITS.maxInclusion);
}

export function slabSdOf(p: PooledPriors | undefined, group: string): number | undefined {
  const v = p?.slabSd[group];
  return v == null || !Number.isFinite(v) ? undefined : clamp(v, PRIOR_LIMITS.minSlabSd, PRIOR_LIMITS.maxSlabSd);
}

/** Hours at a quantile of a timing shape. */
export function timingQuantile(t: TimingPrior, q: number): number {
  const total = t.shape.reduce((a, b) => a + b, 0);
  const n = t.shape.length, lmin = Math.log(t.minH), lmax = Math.log(t.maxH);
  let acc = 0;
  for (let b = 0; b < n; b++) {
    acc += t.shape[b];
    if (acc >= q * total) {
      const frac = t.shape[b] ? 1 - (acc - q * total) / t.shape[b] : 0.5;
      return Math.exp(lmin + ((b + frac) / n) * (lmax - lmin));
    }
  }
  return t.maxH;
}

/** The pooled onset window for a kind of symptom, as learned windows are made (middle 80%, widened 2x). */
export function timingWindow(p: PooledPriors | undefined, cls: SymptomClass): [number, number] | undefined {
  const t = p?.timing[cls];
  if (!t || t.shape.length < 2 || !(t.shape.reduce((a, b) => a + b, 0) > 0)) return undefined;
  return [Math.max(t.minH, timingQuantile(t, 0.1) / 2), Math.min(t.maxH, timingQuantile(t, 0.9) * 2)];
}

export function thresholdOf(p: PooledPriors | undefined, group: string): ThresholdPrior | undefined {
  const t = p?.threshold[group];
  if (!t || !Number.isFinite(t.mu) || !Number.isFinite(t.tau)) return undefined;
  return { ...t, tau: Math.max(PRIOR_LIMITS.minThresholdTau, t.tau) };
}
