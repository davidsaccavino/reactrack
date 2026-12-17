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

/** "2.5", "12", "1.25" → readable multiplier text. */
export function fmtTimes(x: number): string {
  if (!Number.isFinite(x)) return '?';
  if (x >= 10) return String(Math.round(x));
  if (x >= 2) return x.toFixed(1).replace(/\.0$/, '');
  return x.toFixed(2).replace(/0$/, '').replace(/\.$/, '');
}

export const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * How strong a named link looks. Every named link has already passed the
 * chance check; the label adds how big it is, from the cautious (low) end of
 * its range, and a stricter chance result for "strong".
 */
export type Strength = 'strong' | 'likely' | 'possible';
export function strengthOf(ratio: Range, pValue?: number): Strength {
  if (ratio.lo >= 3 || (ratio.lo >= 2 && pValue != null && pValue <= 0.01)) return 'strong';
  if (ratio.lo >= 1.5) return 'likely';
  return 'possible';
}
export const STRENGTH_LABEL: Record<Strength, string> = {
  strong: 'Strong link', likely: 'Likely link', possible: 'Possible link',
};
