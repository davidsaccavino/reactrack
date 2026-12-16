// On-device inference engine.
//
// Question it answers, per symptom class (gut / skin / headache-energy /
// other): "is there an ingredient group after which reactions of this class
// follow more often than chance would explain?"
//
// 1. Attribution. Each logged reaction spreads one unit of credit (scaled by
//    severity) over the meals inside its symptom-specific onset window,
//    weighted by an onset-time kernel. A 5 pm bloating episode no longer
//    labels breakfast, lunch and the snack each as fully "reactive".
//
// 2. Observed days only. A meal with no reaction credit is only a negative
//    if the user confirmed that day with the end-of-day check-in. Days
//    before the first check-in are treated as fully logged (the old
//    assumption) so existing data still counts.
//
// 3. Chance check. For every (symptom class, ingredient group) pair with
//    enough exposures we compute a two-sample z statistic (mean credit in
//    exposed vs. unexposed meals). The null distribution of the MAXIMUM z
//    across all pairs comes from re-running the whole analysis with the
//    reaction stream shifted by whole days (circular shift), which keeps
//    the user's real diet, meal times and any clustering of reactions, and
//    only breaks the link between what was eaten and what followed. A pair
//    is a suspect only if its z beats that max-null at alpha = 0.05, which
//    controls the chance of ANY false suspect (family-wise), instead of
//    testing ~40 groups x 4 classes against fixed cutoffs.
//
// 4. Step-down with conditioning. After a suspect is found, groups the user
//    has almost never eaten apart from it are reported with it as one
//    suspect set (the data cannot tell them apart), and the remaining
//    groups are re-tested on meals that don't contain the suspect set.

import type {
  EatEvent, ReactionEvent, CheckIn, ModelState, Suspect, GroupSummary,
  RiskAssessment, Product, SymptomClass,
} from '../types';
import { symptomDef, CLASS_OF, SYMPTOM_CLASSES } from '../types';
import { GROUP_LABEL } from './triggers';
import { exposuresForPortion } from './off';
import { fmtGrams } from './format';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

export const ENGINE = {
  alpha: 0.05,
  minDays: 20,            // circular day shifts give (days - 1) nulls; 20 days is the least that can reach p <= 0.05
  minAnalysedMeals: 20,
  minReactions: 3,        // per symptom class
  minExposed: 3,          // a group needs >= 3 exposed and >= 3 unexposed meals to be tested
  maxPermutations: 199,
  maxSuspects: 3,
  coverageHours: 12,      // a meal is "observed" if every day touched by [t, t + 12 h] is observed
  aliasFrac: 0.1,         // "almost never eaten apart": <= max(1, 10%) of meals apart, both ways
  refDoseQuantile: 0.2,
  doseFloorFrac: 0.5,     // scan escalation needs >= half the reference dose
};

const SEVERITY_WEIGHT: Record<1 | 2 | 3, number> = { 1: 0.6, 2: 1, 3: 1.4 };
const CLASS_INDEX: Record<SymptomClass, number> = { gi: 0, skin: 1, neuro: 2, other: 3 };
const NC = SYMPTOM_CLASSES.length;

// ---------- calendar helpers (local time) ----------

export function dayKey(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function localMidnight(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// ---------- attribution ----------

/** Onset kernel over a window [lo, hi] hours: peaks at the geometric middle of
 * the window, 1/4 of the peak at the edges. */
function kernel(dtHours: number, lo: number, hi: number): number {
  const u = (Math.log(dtHours) - Math.log(lo)) / (Math.log(hi) - Math.log(lo));
  return 1 - 0.75 * Math.abs(2 * Math.min(Math.max(u, 0), 1) - 1);
}

interface ReactionArrays {
  t: Float64Array; cls: Uint8Array; lo: Float64Array; hi: Float64Array; w: Float64Array;
}
function reactionArrays(reactions: ReactionEvent[]): ReactionArrays {
  const n = reactions.length;
  const a: ReactionArrays = {
    t: new Float64Array(n), cls: new Uint8Array(n), lo: new Float64Array(n), hi: new Float64Array(n), w: new Float64Array(n),
  };
  reactions.forEach((r, i) => {
    const [lo, hi] = symptomDef(r.symptom).windowHours;
    a.t[i] = r.timestamp; a.cls[i] = CLASS_INDEX[CLASS_OF[r.symptom] ?? 'other'];
    a.lo[i] = lo; a.hi[i] = hi; a.w[i] = SEVERITY_WEIGHT[r.severity] ?? 1;
  });
  return a;
}

function lowerBound(times: Float64Array, x: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < x) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * Credit per (class, meal). `shiftDays` moves every reaction forward by whole
 * days on a circle of length span (0 = the real data). If `followed` is given
 * it also receives hard labels: 1 when any reaction of the class has the meal
 * inside its window.
 */
function attribute(
  times: Float64Array, ra: ReactionArrays, t0: number, span: number, shiftDays: number,
  out: Float32Array[], followed?: Uint8Array[],
) {
  for (const o of out) o.fill(0);
  const idx: number[] = []; const k: number[] = [];
  for (let r = 0; r < ra.t.length; r++) {
    let t = ra.t[r];
    if (shiftDays) t = t0 + ((t - t0 + shiftDays * DAY) % span);
    const lo = ra.lo[r], hi = ra.hi[r];
    idx.length = 0; k.length = 0;
    let ksum = 0;
    for (let i = lowerBound(times, t - hi * HOUR); i < times.length && times[i] <= t - lo * HOUR; i++) {
      const kv = kernel((t - times[i]) / HOUR, lo, hi);
      idx.push(i); k.push(kv); ksum += kv;
    }
    if (!idx.length) continue;
    const c = ra.cls[r], w = ra.w[r], o = out[c];
    for (let j = 0; j < idx.length; j++) o[idx[j]] += (w * k[j]) / ksum;
    if (followed) for (const i of idx) followed[c][i] = 1;
  }
}

// ---------- the test ----------

interface ClassFamily {
  c: number;
  members: number[];                   // meals in this class's analysis set (after conditioning)
  exposedLists: Map<number, number[]>; // eligible group -> member meals exposing it
}

function zScores(fam: ClassFamily, y: Float32Array): Map<number, number> {
  let n = 0, s = 0, ss = 0;
  for (const i of fam.members) { const v = y[i]; n++; s += v; ss += v * v; }
  const res = new Map<number, number>();
  const s2 = n > 1 ? (ss - (s * s) / n) / (n - 1) : 0;
  for (const [g, list] of fam.exposedLists) {
    if (s2 <= 1e-12) { res.set(g, 0); continue; }
    let se = 0;
    for (const i of list) se += y[i];
    const nE = list.length, nU = n - nE;
    res.set(g, (se / nE - (s - se) / nU) / Math.sqrt(s2 * (1 / nE + 1 / nU)));
  }
  return res;
}

function quantile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))];
}

export function trainModel(
  eatsIn: EatEvent[], reactionsIn: ReactionEvent[], checkins: CheckIn[] = [],
): ModelState {
  const eats = [...eatsIn].sort((a, b) => a.timestamp - b.timestamp);
  const reactions = [...reactionsIn].sort((a, b) => a.timestamp - b.timestamp);
  const times = Float64Array.from(eats.map(e => e.timestamp));

  // --- observed days ---
  const checkinDays = new Set(checkins.map(c => c.day));
  const firstCheckin = checkins.length ? [...checkinDays].sort()[0] : undefined;
  const observedDay = (d: string) => firstCheckin === undefined || d < firstCheckin || checkinDays.has(d);
  const isObserved = (t: number) =>
    observedDay(dayKey(t)) && observedDay(dayKey(t + ENGINE.coverageHours * HOUR));
  const analysed = Uint8Array.from(eats.map(e => (!e.unscanned && isObserved(e.timestamp) ? 1 : 0)));
  const nAnalysed = analysed.reduce((a, b) => a + b, 0);
  const legacyDays = new Set(eats.map(e => dayKey(e.timestamp))
    .filter(d => firstCheckin === undefined || d < firstCheckin)).size;

  // --- time base ---
  let tMin = Infinity, tMax = -Infinity;
  for (const e of eats) { tMin = Math.min(tMin, e.timestamp); tMax = Math.max(tMax, e.timestamp); }
  for (const r of reactions) { tMin = Math.min(tMin, r.timestamp); tMax = Math.max(tMax, r.timestamp); }
  const t0 = Number.isFinite(tMin) ? localMidnight(tMin) : 0;
  const nDays = Number.isFinite(tMax) ? Math.floor((tMax - t0) / DAY) + 1 : 0;
  const span = nDays * DAY;

  // --- features: each group "in any amount", plus "in larger amounts" ---
  // The second tier (dose >= the median dose the user has eaten) lets a
  // dose-dependent trigger (e.g. only a glass of milk, not a splash) beat
  // whatever happens to co-occur with its high-dose foods.
  const groupNames = [...new Set(eats.flatMap(e => Object.keys(e.exposures)))].sort();
  const features: { group: string; minGrams: number }[] = [];
  for (const g of groupNames) {
    features.push({ group: g, minGrams: 0 });
    const doses = eats.filter((e, i) => analysed[i] && (e.exposures[g] ?? 0) > 0)
      .map(e => e.exposures[g]).sort((a, b) => a - b);
    if (doses.length >= 2 * ENGINE.minExposed) {
      const cut = doses[Math.floor(doses.length / 2)];
      const above = doses.filter(d => d >= cut).length;
      if (cut > doses[0] && above >= ENGINE.minExposed && doses.length - above >= ENGINE.minExposed) {
        features.push({ group: g, minGrams: cut });
      }
    }
  }
  const exposed: number[][] = eats.map(e => {
    const out: number[] = [];
    features.forEach((f, fi) => { const d = e.exposures[f.group] ?? 0; if (d > 0 && d >= f.minGrams) out.push(fi); });
    return out;
  });
  const anyFeature = new Map(features.map((f, fi) => [f, fi] as const).filter(([f]) => f.minGrams === 0)
    .map(([f, fi]) => [f.group, fi]));

  const ra = reactionArrays(reactions);
  const classReactions = new Array<number>(NC).fill(0);
  for (const c of ra.cls) classReactions[c]++;

  // --- observed attribution ---
  const obs = Array.from({ length: NC }, () => new Float32Array(eats.length));
  const followed = Array.from({ length: NC }, () => new Uint8Array(eats.length));
  attribute(times, ra, t0, span, 0, obs, followed);

  const groups: GroupSummary[] = groupNames.map(g => {
    const gi = anyFeature.get(g)!;
    let n = 0, f = 0;
    eats.forEach((_, i) => {
      if (!analysed[i] || !exposed[i].includes(gi)) return;
      n++; if (followed.some(fc => fc[i])) f++;
    });
    return { group: g, label: GROUP_LABEL[g] ?? g, nExposed: n, nExposedFollowed: f };
  }).filter(s => s.nExposed > 0).sort((a, b) => b.nExposed - a.nExposed);

  const readiness = {
    days: nDays, daysNeeded: ENGINE.minDays,
    analysedMeals: nAnalysed, mealsNeeded: ENGINE.minAnalysedMeals,
    reactions: reactions.length, reactionsNeeded: ENGINE.minReactions,
  };
  const ready = nDays >= ENGINE.minDays && nAnalysed >= ENGINE.minAnalysedMeals
    && reactions.length >= ENGINE.minReactions;

  const base: ModelState = {
    trainedAt: Date.now(), ready, readiness,
    nEats: eats.length, nAnalysed, nReactions: reactions.length,
    nCheckinDays: checkinDays.size, legacyDays, nPermutations: 0,
    suspects: [], groups,
  };
  if (!ready) return base;

  // --- permutation shifts (whole days, circular) ---
  const nShifts = Math.min(nDays - 1, ENGINE.maxPermutations);
  const shifts = Array.from({ length: nShifts }, (_, j) => 1 + Math.floor((j * (nDays - 1)) / nShifts));
  const nullCredits: Float32Array[][] = shifts.map(s => {
    const o = Array.from({ length: NC }, () => new Float32Array(eats.length));
    attribute(times, ra, t0, span, s, o);
    return o;
  });
  base.nPermutations = nShifts;

  // --- step-down rounds ---
  const excluded: Set<number>[] = Array.from({ length: NC }, () => new Set<number>());
  const suspects: Suspect[] = [];

  const buildFamily = (c: number): ClassFamily | null => {
    if (classReactions[c] < ENGINE.minReactions) return null;
    const members: number[] = [];
    for (let i = 0; i < eats.length; i++) {
      if (analysed[i] && !exposed[i].some(g => excluded[c].has(g))) members.push(i);
    }
    const lists = new Map<number, number[]>();
    for (const i of members) for (const g of exposed[i]) {
      let l = lists.get(g); if (!l) lists.set(g, (l = [])); l.push(i);
    }
    for (const [g, l] of lists) {
      if (l.length < ENGINE.minExposed || members.length - l.length < ENGINE.minExposed) lists.delete(g);
    }
    return lists.size ? { c, members, exposedLists: lists } : null;
  };

  for (let round = 0; round < ENGINE.maxSuspects; round++) {
    const fams = SYMPTOM_CLASSES.map((_, c) => buildFamily(c)).filter((f): f is ClassFamily => !!f);
    if (!fams.length) break;

    let best: { fam: ClassFamily; g: number; z: number } | null = null;
    for (const fam of fams) for (const [g, z] of zScores(fam, obs[fam.c])) {
      if (!best || z > best.z) best = { fam, g, z };
    }
    if (!best || !(best.z > 0)) break;

    let atLeast = 0;
    for (const nc of nullCredits) {
      let mx = -Infinity;
      for (const fam of fams) for (const z of zScores(fam, nc[fam.c]).values()) if (z > mx) mx = z;
      if (mx >= best.z) atLeast++;
    }
    const p = (1 + atLeast) / (1 + nShifts);
    if (p > ENGINE.alpha) break;

    // aliased groups: almost never eaten apart from the winner (both ways)
    const { fam, g: gBest } = best;
    const has = (i: number, g: number) => exposed[i].includes(g);
    const count = (g: number) => fam.members.filter(i => has(i, g)).length;
    const nBest = count(gBest);
    const setGroups = [gBest];
    for (const h of new Set(fam.members.flatMap(i => exposed[i]))) {
      if (h === gBest || features[h].group === features[gBest].group) continue;
      if (setGroups.some(x => features[x].group === features[h].group)) continue;
      const nH = count(h);
      if (nH < 2) continue;
      const a = fam.members.filter(i => has(i, gBest) && !has(i, h)).length;
      const b = fam.members.filter(i => has(i, h) && !has(i, gBest)).length;
      if (a <= Math.max(1, ENGINE.aliasFrac * nBest) && b <= Math.max(1, ENGINE.aliasFrac * nH)) setGroups.push(h);
    }

    const inSet = (i: number) => setGroups.some(g => has(i, g));
    const exp = fam.members.filter(inSet);
    const other = fam.members.filter(i => !inSet(i));
    const fl = followed[fam.c];
    const refDoseGrams: Record<string, number> = {};
    const minGrams: Record<string, number> = {};
    for (const g of setGroups) {
      const name = features[g].group;
      const doses = exp.filter(i => fl[i] && has(i, g))
        .map(i => eats[i].exposures[name]).sort((a, b) => a - b);
      if (doses.length) refDoseGrams[name] = quantile(doses, ENGINE.refDoseQuantile);
      if (features[g].minGrams > 0) minGrams[name] = features[g].minGrams;
    }
    suspects.push({
      symptomClass: SYMPTOM_CLASSES[fam.c],
      groups: setGroups.map(g => features[g].group),
      labels: setGroups.map(g => GROUP_LABEL[features[g].group] ?? features[g].group),
      minGrams,
      pValue: p,
      nExposed: exp.length,
      nExposedFollowed: exp.filter(i => fl[i]).length,
      rateOther: other.length ? other.filter(i => fl[i]).length / other.length : 0,
      refDoseGrams,
    });
    for (const g of setGroups) excluded[fam.c].add(g);
  }

  base.suspects = suspects;
  return base;
}

// ---------- scan time ----------

type Match = RiskAssessment['matches'][number];

export function scoreProduct(model: ModelState, product: Product, portionGrams: number): RiskAssessment {
  const readiness = model.readiness;
  if (!model.ready) return { status: 'insufficient-data', matches: [], readiness };

  const exposures = exposuresForPortion(product, portionGrams);
  const matches: Match[] = [];
  for (const s of model.suspects) for (const g of s.groups) {
    const grams = exposures[g] ?? 0;
    if (grams > 0) matches.push({ group: g, label: GROUP_LABEL[g] ?? g, grams, refGrams: s.refDoseGrams[g], suspect: s });
  }

  if (!model.suspects.length) {
    return { status: 'ok', verdict: 'low', matches, readiness,
      headline: 'No suspected triggers yet',
      detail: 'Nothing you have logged stands out beyond chance so far, so there is nothing to check this product against.' };
  }
  if (!matches.length) {
    return { status: 'ok', verdict: 'low', matches, readiness,
      headline: 'None of your suspected triggers',
      detail: 'This product has none of the ingredient groups your logs point to. Its other ingredients are untested, not cleared.' };
  }

  const amount = (m: Match) => `${m.label} (about ${fmtGrams(m.grams)})`;
  const enough = (m: Match) => m.refGrams == null || m.grams >= ENGINE.doseFloorFrac * m.refGrams;
  for (const s of model.suspects) {
    const ms = matches.filter(m => m.suspect === s);
    if (ms.length === s.groups.length && ms.every(enough)) {
      const set = s.groups.length > 1;
      return { status: 'ok', verdict: 'high', matches, readiness,
        headline: set
          ? `Contains your suspected trigger set: ${ms.map(amount).join(', ')}`
          : `Contains your suspected trigger: ${amount(ms[0])}`,
        detail: set
          ? 'You have almost never eaten these apart, so your logs cannot tell which one it is.'
          : undefined };
    }
  }
  const small = matches.filter(m => !enough(m));
  if (small.length) {
    const m = small[0];
    return { status: 'ok', verdict: 'caution', matches, readiness,
      headline: `Contains a small amount of a suspected trigger: ${amount(m)}`,
      detail: `That is less than the amounts that were followed by symptoms before (about ${fmtGrams(m.refGrams!)} or more).` };
  }
  const m = matches[0];
  return { status: 'ok', verdict: 'caution', matches, readiness,
    headline: `Contains part of a suspected trigger set: ${amount(m)}`,
    detail: `Your logs point to ${m.suspect.labels.join(' + ')} together and cannot tell which one it is.` };
}
