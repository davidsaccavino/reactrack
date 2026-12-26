// Confidence intervals for the plain-language results.
//
// The engine's chance check (a permutation test across every ingredient
// group at once) decides WHETHER a food is named. These intervals describe
// HOW BIG the link looks, as a range a non-scientist can read:
// "about 2.5 times as often (likely between 1.7 and 3.6 times)".
//
// They are ordinary 95% intervals for one comparison. They are not adjusted
// for the engine having picked the strongest of many comparisons, so for a
// named suspect the true size is, if anything, nearer the low end.

export const Z95 = 1.959964;

export interface Range { est: number; lo: number; hi: number }

/** Wilson score interval for a proportion k/n. */
export function wilson(k: number, n: number, z = Z95): Range {
  if (n <= 0) return { est: 0, lo: 0, hi: 1 };
  const p = k / n, z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { est: p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

/**
 * Ratio of two proportions (k1/n1) / (k2/n2), with a 95% interval on the log
 * scale (Katz). A zero count gets 0.5 added to every cell, the usual fix.
 */
export function rateRatio(k1: number, n1: number, k2: number, n2: number, z = Z95): Range {
  if (n1 <= 0 || n2 <= 0) return { est: NaN, lo: NaN, hi: NaN };
  let a = k1, b = n1, c = k2, d = n2;
  if (a === 0 || c === 0 || a === b || c === d) { a += 0.5; b += 1; c += 0.5; d += 1; }
  const est = (a / b) / (c / d);
  const se = Math.sqrt(1 / a - 1 / b + 1 / c - 1 / d);
  return { est, lo: est * Math.exp(-z * se), hi: est * Math.exp(z * se) };
}

/** Newcombe's hybrid score interval for the difference k1/n1 - k2/n2. */
export function rateDifference(k1: number, n1: number, k2: number, n2: number, z = Z95): Range {
  const p1 = wilson(k1, n1, z), p2 = wilson(k2, n2, z);
  const d = p1.est - p2.est;
  return {
    est: d,
    lo: d - Math.sqrt((p1.est - p1.lo) ** 2 + (p2.hi - p2.est) ** 2),
    hi: d + Math.sqrt((p1.hi - p1.est) ** 2 + (p2.est - p2.lo) ** 2),
  };
}

/** "1.6", "12" → readable multiplier text: one decimal below 10, whole
 * numbers above, so it never claims more precision than the logs have. */
export function fmtTimes(x: number): string {
  if (!Number.isFinite(x)) return '?';
  if (x >= 10) return String(Math.round(x));
  return x.toFixed(1);
}

export const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * How strong a named link looks. Every named link has already passed the
 * chance check; the label adds how big it is, from the cautious (low) end of
 * its range, and a stricter chance result for "strong".
 */
export type Strength = 'strong' | 'likely' | 'possible';
/**
 * How sure the app is of a link. With the all-foods model's chance for the
 * food, that decides it: Strong at 95% or more, Likely at 80% or more (on
 * varied simulated diets these came true about 96% and 82% of the time).
 * Without it, the size of the rise in symptoms and the chance check decide.
 */
export function strengthOf(ratio: Range, pValue?: number, probability?: number): Strength {
  if (probability != null) return probability >= 0.95 ? 'strong' : probability >= 0.8 ? 'likely' : 'possible';
  if (ratio.lo >= 3 || (ratio.lo >= 2 && pValue != null && pValue <= 0.01)) return 'strong';
  if (ratio.lo >= 1.5) return 'likely';
  return 'possible';
}
/** One word for the strength scale ("Link strength: Medium"). */
export const STRENGTH_WORD: Record<Strength, string> = {
  strong: 'Strong', likely: 'Medium', possible: 'Weak',
};
export const STRENGTH_LABEL: Record<Strength, string> = {
  strong: 'Strong link', likely: 'Medium link', possible: 'Weak link',
};
/** What each strength means, judged from the cautious (low) end of the range. */
export const STRENGTH_MEANS: Record<Strength, string> = {
  possible: 'symptoms follow it more often than chance would explain, though maybe only a little more often',
  likely: 'symptoms follow it at least about 1.5 times as often as after your other meals',
  strong: 'symptoms follow it at least about 3 times as often (or 2 times, with very little chance it is luck)',
};
/** The same, when the all-foods model's chance decides the strength. */
export const STRENGTH_MEANS_CHANCE: Record<Strength, string> = {
  possible: 'ReacTrack gives it less than an 80% chance of playing a part, so it may turn out to be something eaten with it',
  likely: 'ReacTrack gives it an 80 to 95% chance of playing a part (in tests on made-up logs, about 8 in 10 of these were real)',
  strong: 'ReacTrack gives it a 95% or higher chance of playing a part (in tests on made-up logs, almost all of these were real)',
};
export const STRENGTH_LEVEL: Record<Strength, 1 | 2 | 3> = { possible: 1, likely: 2, strong: 3 };

interface LinkCounts { nExposedFollowed: number; nExposed: number; nOtherFollowed: number; nOther: number; pValue?: number; probability?: number }
const finite = (x: number) => (Number.isFinite(x) ? x : 0);

/**
 * Links strongest first: by strength, then by the model's chance, then by the cautious end of the range,
 * then by the middle estimate. Home's "strongest link", the Results list and
 * the doctor report all use this order, so they agree.
 */
export function rankLinks<T extends LinkCounts>(links: readonly T[]): T[] {
  const keyed = links.map(l => {
    const r = rateRatio(l.nExposedFollowed, l.nExposed, l.nOtherFollowed, l.nOther);
    return { l, level: STRENGTH_LEVEL[strengthOf(r, l.pValue, l.probability)], p: l.probability ?? 0, lo: finite(r.lo), est: finite(r.est) };
  });
  keyed.sort((a, b) => b.level - a.level || b.p - a.p || b.lo - a.lo || b.est - a.est);
  return keyed.map(k => k.l);
}

/**
 * Cochran-Armitage test for a trend in proportions across ordered groups
 * (scores 0, 1, 2, ...). Returns z: positive when the share rises.
 */
/** z for "the last step's rate is above the others' put together" (pooled two-proportion test). */
export function topVsRestZ(steps: { meals: number; followed: number }[]): number {
  const top = steps[steps.length - 1];
  const rest = steps.slice(0, -1).reduce((a, s) => ({ meals: a.meals + s.meals, followed: a.followed + s.followed }), { meals: 0, followed: 0 });
  const n = top.meals + rest.meals, k = top.followed + rest.followed;
  if (!top.meals || !rest.meals || k === 0 || k === n) return 0;
  const p = k / n, se = Math.sqrt(p * (1 - p) * (1 / top.meals + 1 / rest.meals));
  return (top.followed / top.meals - rest.followed / rest.meals) / se;
}

/**
 * What the amount bars show: 'rising' when the trend test passes and each bar
 * is at least the one before; 'top' when the trend test passes but only the
 * top bar stands out (it is above both others and clearly above them pooled);
 * nothing otherwise.
 */
export function doseShape(steps: { meals: number; followed: number }[], z: number): 'rising' | 'top' | undefined {
  const r = steps.map(st => st.followed / st.meals);
  if (!(trendZ(steps) >= z && r[2] > r[0])) return undefined;
  if (r[0] <= r[1] && r[1] <= r[2]) return 'rising';
  return r[2] > r[1] && topVsRestZ(steps) >= z ? 'top' : undefined;
}

export function trendZ(steps: { meals: number; followed: number }[]): number {
  const N = steps.reduce((a, s) => a + s.meals, 0), K = steps.reduce((a, s) => a + s.followed, 0);
  if (!N || K === 0 || K === N) return 0;
  const pBar = K / N;
  let T = 0, S1 = 0, S2 = 0;
  steps.forEach((s, x) => { T += x * (s.followed - s.meals * pBar); S1 += x * x * s.meals; S2 += x * s.meals; });
  const v = pBar * (1 - pBar) * (S1 - (S2 * S2) / N);
  return v > 0 ? T / Math.sqrt(v) : 0;
}
