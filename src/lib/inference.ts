// On-device inference engine.
//
// Two complementary estimators over the same event-level dataset:
//
// 1. Per-group 2x2 counting with Jeffreys Beta(1/2,1/2) posteriors —
//    transparent, calibrated at small n, drives the "suspected triggers"
//    list and the confidence gating (a group is only called suspect when
//    the 95% credible interval on p(reaction|exposed) clears the
//    unexposed baseline).
//
// 2. L2-regularized logistic regression over dose-scaled group features —
//    handles co-occurring ingredients (the confounding the 2x2 tables
//    can't), drives the scan-time probability.
//
// Unit of analysis: one eat event. Label = 1 if any logged reaction's
// symptom-specific onset window reaches back to that event.

import type {
  EatEvent, ReactionEvent, GroupStats, ModelState, RiskAssessment, Product,
} from '../types';
import { symptomDef } from '../types';
import { GROUP_LABEL } from './triggers';
import { exposuresForPortion } from './off';

const HOUR = 3600_000;

// ---------- dataset construction ----------

export interface LabeledEvent {
  eat: EatEvent;
  label: 0 | 1;
  matchedReactions: ReactionEvent[];
}

export function buildDataset(eats: EatEvent[], reactions: ReactionEvent[]): LabeledEvent[] {
  return eats.map(eat => {
    const matched = reactions.filter(r => {
      const [minH, maxH] = symptomDef(r.symptom).windowHours;
      const dt = r.timestamp - eat.timestamp;
      return dt >= minH * HOUR && dt <= maxH * HOUR;
    });
    return { eat, label: matched.length > 0 ? 1 : 0, matchedReactions: matched };
  });
}

// ---------- Jeffreys interval (Beta(1/2,1/2) posterior) ----------

/** 95% equal-tailed credible interval via a small numeric quantile search. */
function jeffreys(k: number, n: number): { mean: number; low: number; high: number } {
  const a = k + 0.5, b = n - k + 0.5;
  const mean = a / (a + b);
  // Beta quantiles via bisection on the regularized incomplete beta function.
  const q = (p: number) => betaQuantile(p, a, b);
  return { mean, low: n === 0 ? 0 : q(0.025), high: n === 0 ? 1 : q(0.975) };
}

function logBeta(a: number, b: number): number {
  return logGamma(a) + logGamma(b) - logGamma(a + b);
}
function logGamma(x: number): number {
  // Lanczos approximation
  const g = [676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012,
    9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  x -= 1;
  let ag = 0.99999999999980993;
  for (let i = 0; i < g.length; i++) ag += g[i] / (x + i + 1);
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(ag);
}
/** Regularized incomplete beta I_x(a,b) by continued fraction. */
function betaInc(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lbeta = logBeta(a, b);
  const front = Math.exp(a * Math.log(x) + b * Math.log(1 - x) - lbeta);
  const symmetric = x > (a + 1) / (a + b + 2);
  if (symmetric) return 1 - betaInc(1 - x, b, a);
  // Lentz's continued fraction
  let f = 1, c = 1, d = 0;
  for (let i = 0; i <= 200; i++) {
    const m = Math.floor(i / 2);
    let num: number;
    if (i === 0) num = 1;
    else if (i % 2 === 0) num = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
    else num = -((a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 + num * d; if (Math.abs(d) < 1e-30) d = 1e-30; d = 1 / d;
    c = 1 + num / c; if (Math.abs(c) < 1e-30) c = 1e-30;
    const cd = c * d; f *= cd;
    if (Math.abs(1 - cd) < 1e-9) break;
  }
  return (front * (f - 1)) / a;
}
function betaQuantile(p: number, a: number, b: number): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (betaInc(mid, a, b) < p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// ---------- per-group counting stats ----------

function computeGroupStats(
  data: LabeledEvent[], groups: string[], lrWeights: Record<string, number>
): GroupStats[] {
  const overall = jeffreys(data.filter(d => d.label === 1).length, data.length);
  return groups.map(grp => {
    const exposed = data.filter(d => (d.eat.exposures[grp] ?? 0) > 0);
    const unexposed = data.filter(d => (d.eat.exposures[grp] ?? 0) === 0);
    const kE = exposed.filter(d => d.label === 1).length;
    const kU = unexposed.filter(d => d.label === 1).length;
    const jE = jeffreys(kE, exposed.length);
    const jU = jeffreys(kU, unexposed.length);
    const rr = jE.mean / Math.max(jU.mean, 1e-6);

    let suspicion: GroupStats['suspicion'] = 'unclear';
    if (exposed.length >= 4 && jE.low > jU.mean && rr >= 1.8) suspicion = 'high';
    else if (exposed.length >= 3 && jE.mean > jU.mean * 1.5 && kE >= 2) suspicion = 'possible';
    else if (exposed.length >= 6 && jE.high < Math.max(overall.mean * 1.3, 0.15)) suspicion = 'unlikely';

    return {
      group: grp,
      label: GROUP_LABEL[grp] ?? grp,
      nExposed: exposed.length,
      nExposedReacted: kE,
      nUnexposed: unexposed.length,
      nUnexposedReacted: kU,
      pExposed: jE.mean, ciLow: jE.low, ciHigh: jE.high,
      baseline: jU.mean,
      relativeRisk: rr,
      lrWeight: lrWeights[grp] ?? 0,
      suspicion,
    };
  });
}

// ---------- logistic regression ----------

const featValue = (grams: number) => Math.log1p(grams); // dose, log-scaled

function trainLR(data: LabeledEvent[], groups: string[]) {
  const n = data.length;
  // standardize each feature by its max (keeps zeros at zero, bounds scale)
  const scale: Record<string, number> = {};
  for (const grp of groups) {
    const mx = Math.max(...data.map(d => featValue(d.eat.exposures[grp] ?? 0)), 1e-6);
    scale[grp] = mx;
  }
  const X = data.map(d => groups.map(grp => featValue(d.eat.exposures[grp] ?? 0) / scale[grp]));
  const y = data.map(d => d.label);

  const w = new Array<number>(groups.length).fill(0);
  let b = 0;
  const lambda = 0.5 / Math.max(n, 1); // effective L2 shrinks as data grows
  const lr = 0.3;
  for (let iter = 0; iter < 800; iter++) {
    const gw = new Array<number>(groups.length).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      for (let j = 0; j < groups.length; j++) z += w[j] * X[i][j];
      const p = 1 / (1 + Math.exp(-z));
      const err = p - y[i];
      for (let j = 0; j < groups.length; j++) gw[j] += err * X[i][j];
      gb += err;
    }
    for (let j = 0; j < groups.length; j++) {
      w[j] -= lr * (gw[j] / n + lambda * w[j]);
    }
    b -= lr * (gb / n);
  }
  const weights: Record<string, number> = {};
  groups.forEach((grp, j) => { weights[grp] = w[j]; });
  return { weights, bias: b, scale };
}

// ---------- public API ----------

const MIN_EVENTS = 10;
const MIN_REACTED = 3;
const MIN_CLEAN = 3;

export function trainModel(eats: EatEvent[], reactions: ReactionEvent[]): ModelState {
  const data = buildDataset(eats, reactions);
  const groups = [...new Set(data.flatMap(d => Object.keys(d.eat.exposures)))].sort();
  const nReacted = data.filter(d => d.label === 1).length;
  const ready =
    data.length >= MIN_EVENTS && nReacted >= MIN_REACTED && (data.length - nReacted) >= MIN_CLEAN;

  let weights: Record<string, number> = {}, bias = 0, scale: Record<string, number> = {};
  if (ready) {
    ({ weights, bias, scale } = trainLR(data, groups));
  }
  const groupStats = computeGroupStats(data, groups, weights)
    .sort((a, b) => (b.relativeRisk * Math.min(b.nExposed, 8)) - (a.relativeRisk * Math.min(a.nExposed, 8)));

  return {
    trainedAt: Date.now(),
    nEvents: data.length,
    nReactedEvents: nReacted,
    ready,
    weights, bias, featScale: scale,
    groupStats,
    baselineRate: jeffreys(nReacted, data.length).mean,
  };
}

export function scoreProduct(model: ModelState, product: Product, portionGrams: number): RiskAssessment {
  const exposures = exposuresForPortion(product, portionGrams);
  if (!model.ready) {
    return {
      status: 'insufficient-data',
      contributors: Object.entries(exposures).map(([grp, grams]) => ({
        group: grp, label: GROUP_LABEL[grp] ?? grp, grams, contribution: 0,
        stats: model.groupStats.find(s => s.group === grp),
      })),
      eventsLogged: model.nEvents, reactionsLogged: model.nReactedEvents,
    };
  }
  let z = model.bias;
  const contributors: RiskAssessment['contributors'] = [];
  for (const [grp, grams] of Object.entries(exposures)) {
    const sc = model.featScale[grp];
    const wgt = model.weights[grp];
    const contribution = sc != null && wgt != null ? wgt * (featValue(grams) / sc) : 0;
    z += contribution;
    contributors.push({
      group: grp, label: GROUP_LABEL[grp] ?? grp, grams, contribution,
      stats: model.groupStats.find(s => s.group === grp),
    });
  }
  const probability = 1 / (1 + Math.exp(-z));
  const relative = probability / Math.max(model.baselineRate, 1e-6);

  // Counting stats can flag a suspect the LR under-weights (collinearity);
  // respect either signal for the verdict.
  const hasHighSuspect = contributors.some(c => c.stats?.suspicion === 'high');
  const hasPossibleSuspect = contributors.some(c => c.stats?.suspicion === 'possible');

  let verdict: 'low' | 'caution' | 'high';
  if (hasHighSuspect || (relative >= 2 && probability >= 0.35)) verdict = 'high';
  else if (hasPossibleSuspect || relative >= 1.4) verdict = 'caution';
  else verdict = 'low';

  contributors.sort((a, b) => b.contribution - a.contribution);
  return {
    status: 'ok', probability, relative, verdict, contributors,
    eventsLogged: model.nEvents, reactionsLogged: model.nReactedEvents,
  };
}
