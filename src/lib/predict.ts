// Predictions from the all-foods model: the chance of a symptom of one kind
// after a given meal, as a spread over the model's samples (so it comes with
// a likely range, not just one number).
import type { ClassLikelihoods } from '../types';

type Posterior = NonNullable<ClassLikelihoods['posterior']>;

/** Which of the model's features a meal with these amounts (grams per group) has. Daily totals are left out. */
export function mealFeatures(post: Posterior, grams: Record<string, number>): number[] {
  const on: number[] = [];
  post.features.forEach((f, j) => {
    if (f.group.startsWith('load:')) return;
    const g = grams[f.group] ?? 0;
    if (g > 0 && g >= f.minGrams) on.push(j);
  });
  return on;
}

const sig = (x: number) => 1 / (1 + Math.exp(-x));

/** Per sample: the chance of a symptom of this kind after the meal. */
export function riskSamples(post: Posterior, on: number[]): number[] {
  return post.samples.map(s => { let e = s[0]; for (const j of on) e += s[1 + j]; return sig(e); });
}

/**
 * Per sample: the chance of a symptom of this kind in the usual window after
 * the meal, counting everything else that brings them on. The model gives the
 * extra chance the meal's own foods add; the rest is the usual rate. Without a
 * usual rate (older models) it is the meal's own chance.
 */
export function chanceAfter(post: Posterior, on: number[]): number[] {
  if (post.usual == null) return riskSamples(post, on);
  const u = post.usual;
  return post.samples.map(s => {
    let e = s[0]; for (const j of on) e += s[1 + j];
    const extra = Math.max(0, sig(e) - sig(s[0]));
    return 1 - (1 - u) * (1 - extra);
  });
}

/** Middle and likely range (10th to 90th percentile) of a list of chances. */
export function spread(xs: number[]): { mid: number; lo: number; hi: number } {
  const v = [...xs].sort((a, b) => a - b);
  const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))] ?? 0;
  return { mid: q(0.5), lo: q(0.1), hi: q(0.9) };
}
