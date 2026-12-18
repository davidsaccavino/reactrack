// One model for every food at once.
//
// For one kind of symptom, each analysed meal either was or wasn't followed
// by a symptom of that kind inside its onset window. The model says how
// likely that is from everything in the meal together, plus the time of day:
//
//   chance of a symptom = logistic(base + time of day + sum of food effects)
//
// Each food's effect is either exactly zero (the food has nothing to do with
// it) or drawn from a bell curve around zero. Before seeing the logs every
// food has the same small chance of being "in" the model (about one food per
// kind of symptom is expected), so a food only gets a high probability when
// the logs need it to explain the symptoms. Two foods that always come
// together share the probability between them instead of one getting it by
// luck, which is what a one-food-at-a-time comparison can't do.
//
// It is fitted by Gibbs sampling with Polya-Gamma variables (Polson, Scott &
// Windle 2013), which turns the logistic model into a run of ordinary linear
// ones; each food's in-or-out is drawn with its effect integrated out. The
// result is, for each food, the share of samples in which it was in: the
// probability that it is involved, given the logs and the assumptions above.

export interface BayesInput {
  y: Uint8Array;              // per row: followed (1) or not (0)
  feats: number[][];          // per row: the features it has (indices 0..nFeat-1)
  covs: number[][];           // per row: covariates it has (indices 0..nCov-1, value 1); the intercept is added
  nFeat: number;
  nCov: number;
  priorInclusion: number | ArrayLike<number>; // prior chance that a food is in: one for all, or one per food (pooled priors)
  slabSd?: ArrayLike<number>; // per feature: spread of its effect when in (default BAYES.slabSd)
  groupOf?: Int32Array;       // per feature: the food it belongs to (features of one food share one prior chance)
  weight?: number;            // likelihood weight per row (below 1 when rows share symptoms)
  // When given, y is not fixed: each symptom is put down to one of the meals
  // in its window, in proportion to its timing weight times that meal's odds
  // under the current model, redrawn every sweep. A meal is then "followed"
  // only if a symptom is put down to it, so one symptom isn't counted
  // against every meal in a long window.
  cands?: { rows: Int32Array; k: Float64Array }[];
}

export interface BayesFit {
  pip: Float64Array;          // per feature: share of kept samples with it in
  // per food (groupOf): chance it is in, averaged over sweeps from each feature's
  // in-or-out probability given the rest (Rao-Blackwellized), so it can be far
  // smaller than one sample in hundreds
  foodPip: Float64Array;
  // kept samples: coefficients for [intercept, covariates..., features...]
  samples: Float32Array[];
  inSample: Uint8Array[];     // per kept sample: which features were in
}

export const BAYES = {
  sweeps: 500,
  burn: 100,
  thin: 4,
  slabSd: 2,                  // food effects on the log-odds scale: a trigger can raise the odds 50-fold
  covSd: 1.5,
  interceptSd: 3,
  pgTerms: 12,
  featureGivenFood: 0.5,      // chance each feature of a food that is in is in too
  swapJaccard: 0.5,           // features eaten together at least this much are swap candidates
};

/** Seeded uniform(0,1) generator, so the same logs give the same answer. */
export function mulberry(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(rnd: () => number): number {
  let u = 0;
  while (u === 0) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

/** Gamma(shape, 1), Marsaglia & Tsang. */
function gamma(shape: number, rnd: () => number): number {
  if (shape === 1) { let u = 0; while (u === 0) u = rnd(); return -Math.log(u); }
  if (shape < 1) return gamma(shape + 1, rnd) * Math.pow(rnd() || 1e-12, 1 / shape);
  const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number, v: number;
    do { x = normal(rnd); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const u = rnd();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

/**
 * Polya-Gamma PG(b, z) draw: the series sum over k of Gamma(b) / ((k - 1/2)^2
 * + z^2 / (4 pi^2)), over 2 pi^2, with the first K terms drawn and the rest
 * replaced by their mean (which is known in closed form).
 */
export function pgDraw(b: number, z: number, rnd: () => number, K = BAYES.pgTerms): number {
  const c2 = (z / (2 * Math.PI)) ** 2;
  let s = 0, sMean = 0;
  for (let k = 1; k <= K; k++) {
    const d = (k - 0.5) ** 2 + c2;
    s += gamma(b, rnd) / d;
    sMean += 1 / d;
  }
  const az = Math.abs(z);
  const mean1 = az < 1e-6 ? 0.25 : Math.tanh(az / 2) / (2 * az);
  const tail = Math.max(0, mean1 - sMean / (2 * Math.PI * Math.PI));
  return s / (2 * Math.PI * Math.PI) + b * tail;
}

/** In-place Cholesky of an n x n row-major matrix (lower triangle). Returns log det, or NaN if not positive definite. */
function cholesky(a: Float64Array, n: number): number {
  let logdet = 0;
  for (let j = 0; j < n; j++) {
    let s = a[j * n + j];
    for (let k = 0; k < j; k++) s -= a[j * n + k] ** 2;
    if (!(s > 1e-12)) return NaN;
    const l = Math.sqrt(s);
    a[j * n + j] = l;
    logdet += 2 * Math.log(l);
    for (let i = j + 1; i < n; i++) {
      let t = a[i * n + j];
      for (let k = 0; k < j; k++) t -= a[i * n + k] * a[j * n + k];
      a[i * n + j] = t / l;
    }
  }
  return logdet;
}

/** Solve L x = b (forward), L lower-triangular in a. */
function forward(a: Float64Array, n: number, b: Float64Array): Float64Array {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= a[i * n + k] * x[k];
    x[i] = s / a[i * n + i];
  }
  return x;
}

/** Solve L^T x = b (backward). */
function backward(a: Float64Array, n: number, b: Float64Array): Float64Array {
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k < n; k++) s -= a[k * n + i] * x[k];
    x[i] = s / a[i * n + i];
  }
  return x;
}

export function fitBayes(input: BayesInput, seed = 1): BayesFit {
  const { feats, covs, nFeat, nCov, cands } = input;
  const y = Uint8Array.from(input.y);
  const w = input.weight ?? 1;
  const n = y.length;
  const q = 1 + nCov;                 // intercept + covariates, always in
  const P = q + nFeat;                // all columns
  const rnd = mulberry(seed);
  // columns of each row (intercept is column 0)
  const cols: Int32Array[] = new Array(n);
  for (let i = 0; i < n; i++) cols[i] = Int32Array.from([0, ...covs[i].map(x => 1 + x), ...feats[i].map(x => q + x)]);
  // b = D' kappa, kappa = w (y - 1/2)
  const bvec = new Float64Array(P);
  const setB = () => {
    bvec.fill(0);
    for (let i = 0; i < n; i++) { const k = w * (y[i] - 0.5); for (const c of cols[i]) bvec[c] += k; }
  };
  const assign = (psi: Float64Array) => {
    if (!cands) return;
    y.fill(0);
    for (const cd of cands) {
      let tot = 0;
      for (let j = 0; j < cd.rows.length; j++) tot += cd.k[j] * Math.exp(Math.min(30, psi[cd.rows[j]]));
      let u = rnd() * tot;
      for (let j = 0; j < cd.rows.length; j++) {
        u -= cd.k[j] * Math.exp(Math.min(30, psi[cd.rows[j]]));
        if (u <= 0 || j === cd.rows.length - 1) { y[cd.rows[j]] = 1; break; }
      }
    }
  };
  const priorPrec = new Float64Array(P);
  priorPrec[0] = 1 / BAYES.interceptSd ** 2;
  for (let c = 1; c < q; c++) priorPrec[c] = 1 / BAYES.covSd ** 2;
  for (let c = q; c < P; c++) priorPrec[c] = 1 / (input.slabSd?.[c - q] ?? BAYES.slabSd) ** 2;

  // Prior on foods, not features: a food is in with the prior chance, and a
  // food that is in has each of its features (any amount, larger amounts) in
  // with chance rho. So "egg, and more so in larger amounts" counts as one
  // food, not two, and doesn't lose to one egg feature plus an unrelated
  // food that happens to come with the smaller egg amounts.
  const groupOf = input.groupOf ?? Int32Array.from({ length: nFeat }, (_, f) => f);
  const nGroups = Math.max(0, ...groupOf) + 1;
  const members: number[][] = Array.from({ length: nGroups }, () => []);
  groupOf.forEach((g, f) => members[g].push(f));
  const piIn = input.priorInclusion, rho = BAYES.featureGivenFood;
  const piOf = (g: number) => (typeof piIn === 'number' ? piIn : piIn[g]);
  const logOddsAlone = members.map((m, g) => {
    const k = m.length, pi = piOf(g);
    const z = 1 - (1 - rho) ** k;
    return Math.log((pi * rho * (1 - rho) ** (k - 1)) / z) - Math.log(1 - pi);
  });
  const logOddsWithSibling = Math.log(rho / (1 - rho));

  const gamma_ = new Uint8Array(nFeat);
  const theta = new Float64Array(P);
  const psi = new Float64Array(n);
  const G = new Float64Array(P * P);
  const omega = new Float64Array(n);
  const priorLogOdds = (f: number) => {
    for (const h of members[groupOf[f]]) if (h !== f && gamma_[h]) return logOddsWithSibling;
    return logOddsAlone[groupOf[f]];
  };
  // log prior of the whole in/out pattern of one food (for swap moves)
  const logPriorGroup = (g: number) => {
    const m = members[g], k = m.length, pi = piOf(g);
    let s = 0; for (const f of m) s += gamma_[f];
    if (!s) return Math.log(1 - pi);
    return Math.log(pi) + s * Math.log(rho) + (k - s) * Math.log(1 - rho) - Math.log(1 - (1 - rho) ** k);
  };

  // Features that mostly come together: candidates for a swap move, so the
  // sampler can move between two explanations that fit about equally well.
  const neighbors: number[][] = Array.from({ length: nFeat }, () => []);
  {
    const rowsOf: number[][] = Array.from({ length: nFeat }, () => []);
    feats.forEach((fs, i) => { for (const f of fs) rowsOf[f].push(i); });
    const co = new Map<number, number>();
    for (const fs of feats) for (let a = 0; a < fs.length; a++) for (let b = a + 1; b < fs.length; b++) {
      const lo = Math.min(fs[a], fs[b]), hi = Math.max(fs[a], fs[b]);
      const key = lo * nFeat + hi; co.set(key, (co.get(key) ?? 0) + 1);
    }
    for (const [key, c] of co) {
      const a = Math.floor(key / nFeat), b = key % nFeat;
      if (groupOf[a] === groupOf[b]) continue;
      const jac = c / (rowsOf[a].length + rowsOf[b].length - c);
      if (jac >= BAYES.swapJaccard) { neighbors[a].push(b); neighbors[b].push(a); }
    }
  }

  // Cholesky of the active columns' precision, with z = L^-1 b
  type Fac = { act: number[]; L: Float64Array; z: Float64Array; logdet: number; ok: boolean };
  const factor = (act: number[]): Fac => {
    const m = act.length;
    const L = new Float64Array(m * m);
    const bb = new Float64Array(m);
    for (let r = 0; r < m; r++) {
      const ar = act[r];
      bb[r] = bvec[ar];
      for (let c = 0; c <= r; c++) L[r * m + c] = G[ar * P + act[c]];
      L[r * m + r] += priorPrec[ar];
    }
    const logdet = cholesky(L, m);
    const ok = Number.isFinite(logdet);
    return { act, L, z: ok ? forward(L, m, bb) : bb, logdet, ok };
  };
  const logMarg = (fc: Fac) => {
    if (!fc.ok) return -Infinity;
    let quad = 0, lp = 0;
    for (let r = 0; r < fc.act.length; r++) { quad += fc.z[r] * fc.z[r]; lp += Math.log(priorPrec[fc.act[r]]); }
    return 0.5 * quad - 0.5 * fc.logdet + 0.5 * lp;
  };
  // log marginal gain of adding column c to the factored set (Schur complement)
  const vBuf = new Float64Array(P);
  const gain = (fc: Fac, c: number) => {
    if (!fc.ok) return 0;
    const m = fc.act.length, L = fc.L;
    let vv = 0, vz = 0;
    for (let r = 0; r < m; r++) {
      let t = G[c * P + fc.act[r]];
      for (let k = 0; k < r; k++) t -= L[r * m + k] * vBuf[k];
      t /= L[r * m + r];
      vBuf[r] = t; vv += t * t; vz += t * fc.z[r];
    }
    const sch = G[c * P + c] + priorPrec[c] - vv;
    if (!(sch > 1e-12)) return -Infinity;
    const u = bvec[c] - vz;
    return 0.5 * (u * u) / sch - 0.5 * Math.log(sch) + 0.5 * Math.log(priorPrec[c]);
  };
  const activeCols = (skip = -1) => {
    const a: number[] = [];
    for (let c = 0; c < q; c++) a.push(c);
    for (let f = 0; f < nFeat; f++) if (gamma_[f] && f !== skip) a.push(q + f);
    return a;
  };

  assign(psi);
  setB();

  const keep: Float32Array[] = [];
  const keepIn: Uint8Array[] = [];
  const pipSum = new Float64Array(nFeat);
  const order = Array.from({ length: nFeat }, (_, j) => j);
  const condP = new Float64Array(nFeat);
  const foodSum = new Float64Array(nGroups);
  const sigmoid = (lo: number) => (lo > 30 ? 1 : lo < -30 ? 0 : 1 / (1 + Math.exp(-lo)));

  for (let sweep = 0; sweep < BAYES.sweeps; sweep++) {
    // 1. Polya-Gamma variables
    for (let i = 0; i < n; i++) omega[i] = pgDraw(w, psi[i], rnd);
    // 2. G = D' Omega D (sparse rows), both triangles
    G.fill(0);
    for (let i = 0; i < n; i++) {
      const c = cols[i], o = omega[i];
      for (let a = 0; a < c.length; a++) {
        const ca = c[a];
        for (let bI = 0; bI <= a; bI++) {
          const cb = c[bI];
          if (ca >= cb) G[ca * P + cb] += o; else G[cb * P + ca] += o;
        }
      }
    }
    for (let r = 0; r < P; r++) for (let c = 0; c < r; c++) G[c * P + r] = G[r * P + c];
    // 3. each feature in or out, its effect integrated out
    for (let j = order.length - 1; j > 0; j--) { const k = Math.floor(rnd() * (j + 1)); [order[j], order[k]] = [order[k], order[j]]; }
    let base: Fac | null = null; // factor of the current active set
    for (const f of order) {
      const wasIn = gamma_[f];
      let fc: Fac;
      if (wasIn) fc = factor(activeCols(f));
      else fc = base ?? (base = factor(activeCols()));
      const lo = gain(fc, q + f) + priorLogOdds(f);
      condP[f] = sigmoid(lo);
      const now = rnd() < condP[f] ? 1 : 0;
      if (now !== wasIn) { gamma_[f] = now; base = null; }
    }
    // 3b. swap a feature for one that mostly comes with it
    for (let f = 0; f < nFeat; f++) {
      const nb = neighbors[f];
      if (!nb.length) continue;
      const k = nb[Math.floor(rnd() * nb.length)];
      if (gamma_[f] === gamma_[k]) continue;
      const before = logMarg(factor(activeCols())) + logPriorGroup(groupOf[f]) + logPriorGroup(groupOf[k]);
      gamma_[f] ^= 1; gamma_[k] ^= 1;
      const after = logMarg(factor(activeCols())) + logPriorGroup(groupOf[f]) + logPriorGroup(groupOf[k]);
      if (!(Math.log(rnd()) < after - before)) { gamma_[f] ^= 1; gamma_[k] ^= 1; }
    }
    // 4. coefficients of the active columns
    const fc = factor(activeCols());
    const m = fc.act.length;
    const mean = backward(fc.L, m, fc.z);
    const eps = Float64Array.from({ length: m }, () => normal(rnd));
    const dev = backward(fc.L, m, eps);
    theta.fill(0);
    fc.act.forEach((c, r) => { theta[c] = mean[r] + dev[r]; });
    // 5. linear predictor
    for (let i = 0; i < n; i++) { let s = 0; for (const c of cols[i]) s += theta[c]; psi[i] = s; }
    if (cands) { assign(psi); setB(); }

    if (sweep >= BAYES.burn) {
      for (let f = 0; f < nFeat; f++) pipSum[f] += gamma_[f];
      for (let g = 0; g < nGroups; g++) { let out = 1; for (const f of members[g]) out *= 1 - condP[f]; foodSum[g] += 1 - out; }
      if ((sweep - BAYES.burn) % BAYES.thin === 0) {
        keep.push(Float32Array.from(theta));
        keepIn.push(Uint8Array.from(gamma_));
      }
    }
  }
  const kept = BAYES.sweeps - BAYES.burn;
  return { pip: pipSum.map(s => s / kept), foodPip: foodSum.map(s => s / kept), samples: keep, inSample: keepIn };
}
