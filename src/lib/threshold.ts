// The amount of a linked food from which symptoms start to follow it.
//
// A step model on the meals that had the food: symptoms follow at one rate
// below some amount and at a higher rate from it on. The amount is the cut
// that fits the meals best. It is kept only when a cut fits clearly better
// than one rate for every amount (a permutation check that allows for having
// tried every cut), and resampling the meals gives the likely range.

export interface Threshold {
  grams: number;      // best estimate: symptoms more common from about this much
  lo: number;         // likely range (90%) for that amount
  hi: number;
  upTo: number;       // most eaten in a meal under the amount
  from: number;       // least eaten in a meal at or over it
  below: number;      // share of meals followed by symptoms under the amount
  above: number;      // ...and from it on
  nBelow: number;
  nAbove: number;
  // the person's own estimate and range, when a pooled starting guess changed them
  own?: { grams: number; lo: number; hi: number };
}

export interface DosePoint { amount: number; followed: boolean }

export const THRESHOLD = {
  minMeals: 12,       // meals with a known amount
  minSide: 4,         // meals on each side of a cut
  alpha: 0.05,        // permutation check
  nPerm: 199,
  nBoot: 200,
  maxSpread: 4,       // hide when the range spans more than 4x
  minLift: 1.5,       // the rate from the amount on must be at least 1.5x the rate under it
  // Under the amount, symptoms must follow about as often as after other
  // meals: at most a quarter of the way from that usual rate to the rate over
  // it. Otherwise smaller amounts matter too, and there is no amount to stay under.
  maxBelowShare: 0.25,
};

function rng(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ll = (k: number, n: number) => (k > 0 ? k * Math.log(k / n) : 0) + (n - k > 0 ? (n - k) * Math.log((n - k) / n) : 0);

/** Best cut over points sorted by amount: index of the first meal at or above it, and the gain in fit. */
function bestCut(amounts: number[], fl: ArrayLike<number>, minSide: number): { at: number; gain: number } | null {
  const n = amounts.length;
  let K = 0;
  for (let i = 0; i < n; i++) K += fl[i];
  const base = ll(K, n);
  let best: { at: number; gain: number } | null = null, k = 0;
  for (let at = 1; at < n; at++) {
    k += fl[at - 1];
    if (amounts[at] === amounts[at - 1] || at < minSide || n - at < minSide) continue;
    const kA = K - k, nA = n - at;
    if (kA / nA <= k / at) continue;   // only a rise counts
    const gain = ll(k, at) + ll(kA, nA) - base;
    if (!best || gain > best.gain) best = { at, gain };
  }
  return best;
}

const between = (a: number[], at: number) => Math.sqrt(a[at - 1] * a[at]);

/**
 * A pooled starting guess for the amount (see pooled/priors.ts): mean and
 * spread between people of log grams. It never changes whether an amount is
 * shown at all on its own; the permutation check on the person's own meals
 * still decides that. It picks where in the gap between the meals under and
 * over the cut the amount sits, and narrows the likely range by combining it
 * with the person's own (the narrower of the two counts for more).
 */
export interface AmountPrior { mu: number; tau: number }

export function findThreshold(points: DosePoint[], usual: number, opts = THRESHOLD, prior?: AmountPrior): Threshold | undefined {
  const pts = points.filter(p => p.amount > 0 && Number.isFinite(p.amount)).sort((a, b) => a.amount - b.amount);
  if (pts.length < opts.minMeals) return undefined;
  const amounts = pts.map(p => p.amount);
  const fl = Uint8Array.from(pts, p => (p.followed ? 1 : 0));
  const cut = bestCut(amounts, fl, opts.minSide);
  if (!cut) return undefined;
  const nBelow = cut.at, nAbove = pts.length - cut.at;
  let kBelow = 0;
  for (let i = 0; i < cut.at; i++) kBelow += fl[i];
  const kAbove = fl.reduce((a, b) => a + b, 0) - kBelow;
  const below = kBelow / nBelow, above = kAbove / nAbove;
  if (above < opts.minLift * Math.max(below, 0.02)) return undefined;
  if (below - usual > opts.maxBelowShare * (above - usual)) return undefined;

  const rnd = rng(pts.length * 7919 + kBelow * 104729 + kAbove);
  // Permutation: how often shuffled outcomes fit some cut as well.
  const perm = Uint8Array.from(fl);
  let atLeast = 0;
  for (let r = 0; r < opts.nPerm; r++) {
    for (let i = perm.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
    const c = bestCut(amounts, perm, opts.minSide);
    if (c && c.gain >= cut.gain) atLeast++;
  }
  if ((1 + atLeast) / (1 + opts.nPerm) > opts.alpha) return undefined;

  // Resample the meals for the likely range of the amount.
  const ests: number[] = [];
  const idx = new Int32Array(pts.length);
  for (let r = 0; r < opts.nBoot; r++) {
    for (let i = 0; i < idx.length; i++) idx[i] = Math.floor(rnd() * idx.length);
    idx.sort();
    const a = Array.from(idx, i => amounts[i]), f = Array.from(idx, i => fl[i]);
    const c = bestCut(a, f, opts.minSide);
    if (c) ests.push(between(a, c.at));
  }
  if (ests.length < opts.nBoot / 2) return undefined;
  ests.sort((a, b) => a - b);
  const q = (p: number) => ests[Math.min(ests.length - 1, Math.floor(p * ests.length))];
  let grams = between(amounts, cut.at);
  let lo = Math.min(q(0.05), grams), hi = Math.max(q(0.95), grams);
  let own: Threshold['own'];
  if (prior && Number.isFinite(prior.mu) && prior.tau > 0) {
    own = { grams, lo, hi };
    const upTo = amounts[cut.at - 1], from = amounts[cut.at];
    const ownL = Math.log(grams), sOwn = Math.max(1e-3, (Math.log(hi) - Math.log(lo)) / (2 * 1.645));
    const prec = 1 / sOwn ** 2 + 1 / prior.tau ** 2;
    const m = (ownL / sOwn ** 2 + prior.mu / prior.tau ** 2) / prec, sd = 1 / Math.sqrt(prec);
    grams = Math.min(from, Math.max(upTo, Math.exp(prior.mu)));
    lo = Math.min(Math.exp(m - 1.645 * sd), grams);
    hi = Math.max(Math.exp(m + 1.645 * sd), grams);
  }
  if (hi / lo > opts.maxSpread) return undefined;
  return { grams, lo, hi, upTo: amounts[cut.at - 1], from: amounts[cut.at], below, above, nBelow, nAbove, ...(own ? { own } : {}) };
}
