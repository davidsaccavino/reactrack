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
//    groups are re-tested on meals that don't contain the suspect set,
//    nor were eaten in the same sitting as one (within an hour of it). A
//    granola bar scanned separately but eaten with yogurt would otherwise
//    collect the yogurt's symptoms and look like a second trigger.
//
// 5. Quick-logged meals (picked ingredients, amounts unknown) count as
//    containing what was picked. They count as free of everything else only
//    when the user said the list is complete, and never feed a dose. Meals
//    from the food search count by their grams, like scanned products, but
//    never as free of an additive (MSG, sweeteners, gums...): USDA's records
//    are standard recipes and don't say what a restaurant or brand added.
//
// 6. Fully logged days. Once the person ticks "I logged everything I ate
//    today" often enough, a meal on a day without the tick still counts for
//    what it holds, by amount, but not as free of anything: a food left
//    unlogged that day (a forgotten scan, a snack) could have been in it or
//    beside it. "Without it" comparisons then come from fully logged days
//    (and from days before the first tick, as with check-ins).
//
// 7. Beyond food. Other things marked on the check-in (poor sleep, stress,
//    alcohol...) are judged beside the foods in the all-foods model, each
//    with its own small starting chance, and shown when it gives one a real
//    chance (see CAUSE). With the person's usual bedtime set, eating close
//    to bed is tested as a pattern, against the other evening meals, and a
//    symptom marked "woke up with it" looks back over the night. Symptoms
//    the person adds themselves are analysed with the kind and onset window
//    they picked (types.ts classOf, symptomDef).

import type {
  ClassLikelihoods, FoodChance,
  EatEvent, ReactionEvent, CheckIn, ModelState, Suspect, GroupSummary,
  RiskAssessment, RiskPrediction, Product, SymptomClass, GroupCheck, ClassCounts, TestSuggestion, SymptomId, Timing,
  CauseLink, OtherCause, SleepTimes,
} from '../types';
import { symptomDef, classOf, isGutClass, SYMPTOM_CLASSES, OTHER_CAUSES } from '../types';
import { GROUP_LABEL } from './triggers';
import { exposuresForPortion } from './off';
import { ADDITIVE_GROUPS, roughOf, upgradeFoodMeal } from './foods';
import { fmtGrams } from './format';
import { doseShape, rateDifference, rateRatio } from './stats';
import { fitBayes, BAYES } from './bayes';
import { mealFeatures, riskSamples, chanceAfter, spread } from './predict';
import { findThreshold } from './threshold';
import { IMPLAUSIBLE_PRIOR, plausible, causePlausible, causeReported } from './mechanisms';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

export const ENGINE = {
  alpha: 0.05,
  riskShown: 0.05,       // show a scan-time chance only when its likely range reaches this far above the usual
  minDoseMeals: 4,        // meals needed at each of the three amounts to compare them
  doseTrendZ: 1.645,      // one-sided 95% for "more of it, more often"
  minDays: 20,            // circular day shifts give (days - 1) nulls; 20 days is the least that can reach p <= 0.05
  minAnalysedMeals: 20,
  minReactions: 3,        // per symptom class
  minExposed: 3,          // a group needs >= 3 exposed and >= 3 unexposed meals to be tested
  maxPermutations: 199,
  maxSuspects: 6,
  // A suspect (food or meal pattern) needs at least this many of its meals
  // followed by symptoms, and symptoms more often after it than after the
  // meals it was compared with. The chance check scores how symptoms are
  // shared out among meals, so one symptom pinned on one meal in an
  // otherwise quiet comparison group can pass it; that is not a pattern.
  minSupport: 3,
  coverageHours: 12,      // a meal is "observed" if every day touched by [t, t + 12 h] is observed
  aliasFrac: 0.1,         // "almost never eaten apart": <= max(1, 10%) of meals apart, both ways
  refDoseQuantile: 0.2,
  doseFloorFrac: 0.5,     // scan escalation needs >= half the reference dose
  // Checking a sensitivity the user named in advance:
  checkMinExposed: 5,     // meals containing it before any verdict
  unlikelyMinExposed: 10, // ...before "probably not the cause"
  unlikelyMaxDiff: 0.15,  // "probably not": at most 15 points more symptoms after it (95% upper end)...
  unlikelyMaxRatio: 2,    // ...and at most twice as often
  sittingMinutes: 60,     // meals this close to a suspect's meal count as the same sitting
  // "I logged everything" days: read only once the person uses the box this much
  fullDaysMin: 7,         // ticked days
  fullDaysShare: 0.3,     // ...out of the checked-in days since the first tick
  // Suggesting a test for a food eaten alongside a suspect:
  testMinTogether: 3,     // sittings with both
  testTogetherFrac: 0.6,  // ...out of all the times the food was eaten
  testMaxApart: 4,        // fewer times than this without the suspect, or the logs can already tell
  // Links with no known mechanism (lib/mechanisms.ts) are tested too, but
  // their score is lowered by this much (in z units) in the chance check, in
  // the real logs and every day shift alike, so the check stays fair.
  offMapPenalty: 0.5,
  shadowFrac: 0.5,        // a winner whose meals mostly hold a better-scoring off-map food isn't named
};

/** Totals across meals (see loadTotals). */
export const LOAD = {
  hours: 12,
  histamine: 'histamine',
  // every group that counts toward the FODMAP total
  fodmap: ['lactose', 'fructose', 'polyols', 'sorbitol', 'mannitol', 'fructans', 'gos_legumes', 'garlic', 'onion'],
};
/**
 * The FODMAP subgroups the total adds, each in the person's own servings.
 * Nested groups count once: sorbitol and mannitol foods are polyols, and
 * garlic and onion are fructans. A part is its main group's grams, or its
 * subgroups' together where that's more (meals mapped before version 6 list
 * garlic and onion without fructans).
 */
export const FODMAP_PARTS: Record<string, string[]> = {
  lactose: ['lactose'], fructose: ['fructose'], polyols: ['polyols', 'sorbitol', 'mannitol'],
  fructans: ['fructans', 'garlic', 'onion'], gos_legumes: ['gos_legumes'],
};
/** Grams of one FODMAP part in a meal (or product portion); `skip` leaves out groups whose amount is only a guess. */
export function fodmapPart(exposures: Record<string, number>, part: string, skip?: string[]): number {
  const [main, ...subs] = FODMAP_PARTS[part];
  const v = (g: string) => (skip?.includes(g) ? 0 : exposures[g] ?? 0);
  return Math.max(v(main), subs.reduce((a, g) => a + v(g), 0));
}

/**
 * Leftovers: a meal cooked well before it was eaten. Histamine forms in
 * cooked food kept in the fridge, mostly in fish and meat, and low-histamine
 * advice is to eat food freshly cooked or frozen (Maintz & Novak 2007; storage
 * studies vary by food, Sánchez-Pérez et al. 2018). How fast is not known
 * well enough to put numbers on, so a leftover counts two ways the engine can
 * test: as its own group from minHours after cooking, and as histamine-rich
 * food from histamineDays on, so it adds to the histamine total.
 */
export const LEFTOVER = { key: 'leftover', minHours: 12, histamineDays: 2 };

/** Whole days between cooking and eating (0 when fresh or not marked). */
export function leftoverDays(e: Pick<EatEvent, 'timestamp' | 'cookedAt'>): number {
  if (e.cookedAt == null || !Number.isFinite(e.cookedAt)) return 0;
  const h = (e.timestamp - e.cookedAt) / HOUR;
  return h >= LEFTOVER.minHours ? Math.max(1, Math.round(h / 24)) : 0;
}

/** A meal with its leftover groups added, by the grams eaten (nominal 1 g for a quick log). */
export function withLeftover(e: EatEvent): EatEvent {
  const days = leftoverDays(e);
  if (!days || e.unscanned) return e;
  const grams = e.quick || !(e.portionGrams > 0) ? 1 : e.portionGrams;
  const exposures = { ...e.exposures, [LEFTOVER.key]: grams };
  if (days >= LEFTOVER.histamineDays) exposures.histamine = Math.max(exposures.histamine ?? 0, grams);
  const absent = e.absent?.filter(g => !(g in exposures));
  // an old leftover is histamine-rich as a whole, so that amount is known even where the recipe's was a guess
  const rough = e.rough?.filter(g => !(g === 'histamine' && days >= LEFTOVER.histamineDays));
  return { ...e, exposures, ...(e.absent ? { absent } : {}), ...(e.rough ? { rough } : {}) };
}

/**
 * Sleep. With the person's usual bedtime set, a sitting eaten within
 * LATE.beforeBedHours before it (or up to LATE.afterBedHours after, a
 * late-night snack) gets the group LATE.key, tested like a meal pattern:
 * heartburn after a late dinner is about when, not what. A symptom marked
 * "woke up with it" can have started any time in the night, so its window
 * reaches back over the night (bedtime to waking; SLEEP.defaultNightHours
 * when no times are set).
 */
export const LATE = { key: 'late_meal', beforeBedHours: 3, afterBedHours: 2 };
export const SLEEP = { defaultNightHours: 8, minNightHours: 3, maxNightHours: 14 };
const isMinute = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < 1440;
/** The sleep times if both are real times of day, else undefined. */
export function validSleep(s: SleepTimes | undefined): SleepTimes | undefined {
  return s && isMinute(s.bed) && isMinute(s.wake) && s.bed !== s.wake ? s : undefined;
}
/** Hours from bedtime to waking (the default when no times are set). */
export function nightHours(s: SleepTimes | undefined): number {
  if (!s) return SLEEP.defaultNightHours;
  const h = ((s.wake - s.bed + 1440) % 1440) / 60;
  return Math.min(SLEEP.maxNightHours, Math.max(SLEEP.minNightHours, h));
}
/** Was a meal at time t eaten close to the person's usual bedtime? */
export function isLateMeal(t: number, s: SleepTimes): boolean {
  const d = new Date(t);
  const m = d.getHours() * 60 + d.getMinutes();
  const before = (s.bed - m + 1440) % 1440;   // minutes until bedtime
  return before <= LATE.beforeBedHours * 60 || 1440 - before <= LATE.afterBedHours * 60;
}
/** An evening meal: from 6 hours before the usual bedtime to the end of the late-meal window after it. */
export function isEvening(t: number, s: SleepTimes): boolean {
  const d = new Date(t);
  const before = (s.bed - (d.getHours() * 60 + d.getMinutes()) + 1440) % 1440;
  return before <= 6 * 60 || 1440 - before <= LATE.afterBedHours * 60;
}
/** Sittings with the late-meal group added (a nominal 1: it is a when, not an amount). */
export function markLate(eats: EatEvent[], s: SleepTimes | undefined): EatEvent[] {
  if (!s) return eats;
  return eats.map(e => (e.unscanned || !isLateMeal(e.timestamp, s) ? e : { ...e, exposures: { ...e.exposures, [LATE.key]: 1 } }));
}
/** Groups shown as patterns about the meal as a whole, not as foods. */
export const isPatternKey = (g: string) => g.startsWith('meal:') || g === LATE.key;

/**
 * Groups added (lactose, sorbitol, mannitol) or widened (fructans, excess
 * fructose, sugar alcohols, histamine) in mapping version 6. A food-list
 * meal mapped before then doesn't list them, but may hold them.
 */
export const NEW_IN_V6 = ['lactose', 'sorbitol', 'mannitol', 'fructans', 'fructose', 'polyols', 'histamine'];
export const LOAD_KEYS = { histamine: 'load:histamine', fodmap: 'load:fodmap' } as const;
export const LOAD_LABEL: Record<string, string> = {
  [LOAD_KEYS.histamine]: 'Histamine, total over the day',
  [LOAD_KEYS.fodmap]: 'FODMAPs, total over the day',
};
/**
 * Meal patterns: a meal's calories and grams of fat, fiber and sugars, from
 * label data and the food list. Unlike a food, every meal has some, so each
 * enters only as "this much or more" (at the person's own upper
 * quarter and top tenth). Sugar alcohols, alcohol and caffeine are trigger
 * groups already and get their "larger amounts" tier the usual way.
 */
export const MEAL_KEYS = { fat: 'meal:fat', fiber: 'meal:fiber', sugars: 'meal:sugars', kcal: 'meal:kcal' } as const;
export const MEAL_LABEL: Record<string, string> = {
  [MEAL_KEYS.fat]: 'High-fat meals',
  [MEAL_KEYS.fiber]: 'High-fiber meals',
  [MEAL_KEYS.sugars]: 'Sugary meals',
  [MEAL_KEYS.kcal]: 'Large meals',
};
export const isMealKey = (g: string) => g.startsWith('meal:');
const MEAL_TIERS = [0.75, 0.9];
/** The meal-pattern amounts of one meal, from its calories and macros. */
export function mealPatternAmounts(n: { kcal: number; fat?: number; fiber?: number; sugars?: number }): Record<string, number> {
  const out: Record<string, number> = {};
  if (Number.isFinite(n.kcal) && n.kcal > 0) out[MEAL_KEYS.kcal] = n.kcal;
  for (const k of ['fat', 'fiber', 'sugars'] as const) {
    const v = n[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[MEAL_KEYS[k]] = v;
  }
  return out;
}
/** Display name for a group key, totals and meal patterns included. */
export const groupLabel = (g: string) => LOAD_LABEL[g] ?? MEAL_LABEL[g] ?? (g === LATE.key ? LATE_LABEL : undefined) ?? GROUP_LABEL[g] ?? g;
export const LATE_LABEL = 'Meals within 3 hours of bed';

const SEVERITY_WEIGHT: Record<1 | 2 | 3, number> = { 1: 0.6, 2: 1, 3: 1.4 };
const CLASS_INDEX = Object.fromEntries(SYMPTOM_CLASSES.map((c, i) => [c, i])) as Record<SymptomClass, number>;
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
function reactionArrays(reactions: ReactionEvent[], windows?: Partial<Record<SymptomId, [number, number]>>, nightH = SLEEP.defaultNightHours,
  asClass?: SymptomClass): ReactionArrays {
  const n = reactions.length;
  const a: ReactionArrays = {
    t: new Float64Array(n), cls: new Uint8Array(n), lo: new Float64Array(n), hi: new Float64Array(n), w: new Float64Array(n),
  };
  reactions.forEach((r, i) => {
    const [lo, hi0] = windows?.[r.symptom] ?? symptomDef(r.symptom).windowHours;
    // woke up with it: it started some time in the night, so the window reaches back over the night too
    const hi = r.overnight ? hi0 + nightH : hi0;
    a.t[i] = r.timestamp; a.cls[i] = CLASS_INDEX[asClass ?? classOf(r.symptom)];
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
  out: Float32Array[], followed?: Uint8Array[], weight?: (Float32Array | null)[],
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
    // Meals with a trigger already found for the class take a larger share
    // of a reaction, in proportion to how much more often symptoms follow it.
    const wt = weight?.[c];
    if (wt) { ksum = 0; for (let j = 0; j < idx.length; j++) { k[j] *= wt[idx[j]]; ksum += k[j]; } }
    for (let j = 0; j < idx.length; j++) o[idx[j]] += (w * k[j]) / ksum;
    if (followed) for (const i of idx) followed[c][i] = 1;
  }
}

// ---------- the test ----------

type KnownFn = (meal: number, feature: number) => boolean;

interface ClassFamily {
  c: number;
  members: number[];                   // meals in this class's analysis set (after conditioning)
  plain: number[];                     // members whose content is fully known
  quick: number[];                     // quick-logged members, and meals on days not fully logged (known only for some features)
  exposedLists: Map<number, number[]>; // eligible group -> member meals exposing it
  stratum: Uint8Array;                 // per meal: the comparison stratum it falls in
  nStrata: number;
  // Features compared within other strata: eating close to bed is itself a
  // time of day, so it is compared with the other evening meals, not within
  // 3-hour blocks (where a late dinner would only meet other late dinners).
  alt?: { feats: Set<number>; stratum: Uint8Array; nStrata: number };
}

function splitMembers(members: number[], partly: Uint8Array) {
  const plain: number[] = [], quick: number[] = [];
  for (const i of members) (partly[i] ? quick : plain).push(i);
  return { plain, quick };
}

/** Meals that can be compared on feature g: every plain member, plus quick ones known for g. */
function comparable(fam: ClassFamily, g: number, known: KnownFn): number {
  let n = fam.plain.length;
  for (const i of fam.quick) if (known(i, g)) n++;
  return n;
}

/**
 * Stratified two-sample z per feature: exposed meals are compared only with
 * unexposed meals in the same stratum (time of day), and the strata are
 * pooled. With a steady diet most symptoms land at the same times of day,
 * so a plain comparison credits every food eaten at those times, and the
 * day-shift null (which keeps meal times) then needs a very large z to beat.
 */
function zScores(fam: ClassFamily, y: Float32Array, known: KnownFn): Map<number, number> {
  const base = (st: Uint8Array, K: number) => {
    const n0 = new Float64Array(K), s0 = new Float64Array(K), ss0 = new Float64Array(K);
    for (const i of fam.plain) { const v = y[i], k = st[i]; n0[k]++; s0[k] += v; ss0[k] += v * v; }
    return { st, K, n0, s0, ss0 };
  };
  const main = base(fam.stratum, fam.nStrata);
  const alt = fam.alt ? base(fam.alt.stratum, fam.alt.nStrata) : null;
  const Kmax = Math.max(main.K, alt?.K ?? 0);
  const res = new Map<number, number>();
  const n = new Float64Array(Kmax), S = new Float64Array(Kmax), SS = new Float64Array(Kmax);
  const nE = new Float64Array(Kmax), sE = new Float64Array(Kmax);
  for (const [g, list] of fam.exposedLists) {
    const { st, K, n0, s0, ss0 } = alt && fam.alt!.feats.has(g) ? alt : main;
    n.fill(0); S.fill(0); SS.fill(0);
    n.set(n0); S.set(s0); SS.set(ss0); nE.fill(0); sE.fill(0);
    for (const i of fam.quick) if (known(i, g)) { const v = y[i], k = st[i]; n[k]++; S[k] += v; SS[k] += v * v; }
    for (const i of list) { const k = st[i]; nE[k]++; sE[k] += y[i]; }
    let num = 0, varSum = 0;
    for (let k = 0; k < K; k++) {
      const nk = n[k], ek = nE[k];
      if (nk < 2 || ek === 0 || ek === nk) continue;
      const s2 = (SS[k] - (S[k] * S[k]) / nk) / (nk - 1);
      num += sE[k] - (ek * S[k]) / nk;
      varSum += (ek * (nk - ek) / nk) * s2;
    }
    res.set(g, varSum > 1e-12 ? num / Math.sqrt(varSum) : 0);
  }
  return res;
}

function quantile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))];
}

/**
 * Runs the analysis, then, if it found a food for a kind of symptom, learns
 * how long after eating this person's symptoms of that kind start (from the
 * found food's meals) and runs it again with those times in place of the
 * general ones. Someone whose gut symptoms always start within 3 hours then
 * has a 3 pm stomach ache weighed against lunch, not breakfast.
 */
export function trainModel(
  eatsIn: EatEvent[], reactionsIn: ReactionEvent[], checkins: CheckIn[] = [],
  checkGroups: string[] = [], opts: { likelihoods?: boolean; sleep?: SleepTimes } = {},
): ModelState {
  const withLikelihoods = opts.likelihoods ?? true;
  const sleep = validSleep(opts.sleep);
  const first = trainCore(eatsIn, reactionsIn, checkins, checkGroups, sleep);
  if (!first.state.ready || !first.state.timing?.length) {
    if (withLikelihoods) first.addLikelihoods();
    return withHardLook(first.state, eatsIn, reactionsIn, checkins, sleep);
  }
  const windows: Partial<Record<SymptomId, [number, number]>> = {};
  for (const t of first.state.timing) for (const k of t.symptoms) windows[k] = [t.lo, t.hi];
  const second = trainCore(eatsIn, reactionsIn, checkins, checkGroups, sleep, windows);
  second.state.timing = first.state.timing;
  if (withLikelihoods) second.addLikelihoods();
  return withHardLook(second.state, eatsIn, reactionsIn, checkins, sleep);
}

/**
 * A second look at hard stools and constipation on their own. They stay in
 * gut symptoms (a food that brings bloating one day and a hard stool the next
 * is best found with the two together), but there they share the analysis
 * with loose stools and faster symptoms, and a food that firms stools a day or
 * so later is drowned out. So once the person has logged enough of them, they
 * are also tested alone, with the same chance check, and a food linked to them
 * that isn't already linked to gut symptoms is added. The main analysis is
 * left exactly as it is, so nothing it finds is lost; the cost is one more
 * check, at HARD.alpha, for people who log hard stools (measured in
 * test/measure-stool.ts). This look has no all-foods model, so its links are
 * labelled from the chance check and the rates, like the earlier labels.
 */
export const HARD = {
  minReactions: 6,
  // its own chance check is stricter, so the extra look adds few false links
  alpha: 0.025,
};
function withHardLook(state: ModelState, eatsIn: EatEvent[], reactionsIn: ReactionEvent[], checkins: CheckIn[], sleep?: SleepTimes): ModelState {
  if (!state.ready) return state;
  const hard = reactionsIn.filter(r => r.symptom === 'constipation');
  if (hard.length < HARD.minReactions) return state;
  const look = trainCore(eatsIn, hard, checkins, [], sleep, undefined, 'hard').state;
  const gut = new Set(state.suspects.filter(s => isGutClass(s.symptomClass)).flatMap(s => s.groups));
  const add = look.suspects.filter(s => s.symptomClass === 'hard' && !s.groups.some(g => gut.has(g)));
  return add.length ? { ...state, suspects: [...state.suspects, ...add] } : state;
}

function trainCore(
  eatsIn: EatEvent[], reactionsIn: ReactionEvent[], checkins: CheckIn[],
  checkGroups: string[], sleep?: SleepTimes, windows?: Partial<Record<SymptomId, [number, number]>>,
  asClass?: SymptomClass,   // every reaction read as this kind (the hard-stool look)
): { state: ModelState; addLikelihoods: () => void } {
  const alpha = asClass === 'hard' ? HARD.alpha : ENGINE.alpha;
  const foods = [...eatsIn].sort((a, b) => a.timestamp - b.timestamp).map(upgradeFoodMeal).map(e => {
    // a meal's calories and macros (scanned labels, the food list), for meal patterns
    const nutAmts = e.nutrition && !e.unscanned && !e.quick ? mealPatternAmounts(e.nutrition) : {};
    const nut = Object.keys(nutAmts).length ? { nut: nutAmts } : {};
    if (!e.food) return withLeftover({ ...e, ...nut });
    const rough = roughOf(e);
    // mapped before the FODMAP subgroups: they may be in it, unlisted
    const open = (e.food.mv ?? 0) < 6 ? NEW_IN_V6.filter(g => !(e.exposures[g] > 0)) : [];
    return withLeftover({ ...e, ...nut, openAdditives: true, ...(rough.length ? { rough } : {}), ...(open.length ? { openGroups: open } : {}) });
  });
  // The unit of analysis is the sitting, not the single food: foods eaten
  // together share one outcome, and counting them one by one would spread
  // each symptom over everything on the plate.
  const eats = markLate(toSittings(foods), sleep);
  // Days the person marked as ill (a stomach bug, a cold) are left out:
  // their symptoms and meals say nothing about food.
  const causesOn = new Map(checkins.filter(c => c.causes?.length).map(c => [c.day, c.causes!] as const));
  const illDay = (d: string) => !!causesOn.get(d)?.includes('illness');
  const reactions = [...reactionsIn].filter(r => !illDay(dayKey(r.timestamp))).sort((a, b) => a.timestamp - b.timestamp);
  const times = Float64Array.from(eats.map(e => e.timestamp));

  // --- observed days ---
  const checkinDays = new Set(checkins.map(c => c.day));
  const firstCheckin = checkins.length ? [...checkinDays].sort()[0] : undefined;
  const observedDay = (d: string) => !illDay(d) && (firstCheckin === undefined || d < firstCheckin || checkinDays.has(d));
  const isObserved = (t: number) =>
    observedDay(dayKey(t)) && observedDay(dayKey(t + ENGINE.coverageHours * HOUR));
  const analysed = Uint8Array.from(eats.map(e => (!e.unscanned && isObserved(e.timestamp) ? 1 : 0)));
  const isQuick = Uint8Array.from(eats.map(e => (e.quick && !e.unscanned ? 1 : 0)));
  // meal i may hold something it doesn't list (a quick log, or a food-list
  // meal, whose additives aren't known), or lacks the calories and macros of
  // a meal pattern
  const stratumOpen = (i: number) => !!isQuick[i] || !!eats[i].openAdditives || !!nutMissing[i];
  // the amount of `group` in meal i isn't known (a quick log, or a rough guess)
  const noAmt = (i: number, group: string) => (isMealKey(group) ? eats[i].nut?.[group] === undefined
    : !!isQuick[i] || !!eats[i].rough?.includes(group));

  // --- fully logged days ---
  const fullDays = new Set(checkins.filter(c => c.allFood && !illDay(c.day)).map(c => c.day));
  const firstFull = fullDays.size ? [...fullDays].sort()[0] : undefined;
  const checkedSince = firstFull === undefined ? 0 : [...checkinDays].filter(d => d >= firstFull).length;
  const usesFull = firstFull !== undefined && fullDays.size >= ENGINE.fullDaysMin
    && fullDays.size >= ENGINE.fullDaysShare * checkedSince;
  const completeDay = (d: string) => !usesFull || d < firstFull! || fullDays.has(d);
  // known to hold what was logged, but not to be free of anything else
  const partial = Uint8Array.from(eats.map(e => (completeDay(dayKey(e.timestamp))
    && completeDay(dayKey(e.timestamp + ENGINE.coverageHours * HOUR)) ? 0 : 1)));
  const partly = Uint8Array.from(eats.map((e, i) => isQuick[i] | partial[i] | (e.rough?.length || e.openAdditives ? 1 : 0)));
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
  // Totals over the hours before each meal (histamine, FODMAPs): kept beside
  // the meals' own amounts and looked up through amt().
  const loads = loadTotals(eats, isQuick);
  const amt = (i: number, name: string) => (isMealKey(name) ? eats[i].nut?.[name] ?? 0
    : loads.values[name]?.[i] ?? eats[i].exposures[name] ?? 0);
  const hasNut = (i: number, key: string) => eats[i].nut?.[key] !== undefined;
  const features: { group: string; minGrams: number }[] = [];
  // meal patterns: "this much or more", at the person's own tiers
  const mealKeys = Object.values(MEAL_KEYS).filter(k => eats.some(e => e.nut?.[k] !== undefined));
  for (const k of mealKeys) {
    const vals = eats.map((_, i) => i).filter(i => analysed[i] && hasNut(i, k)).map(i => amt(i, k)).sort((a, b) => a - b);
    if (vals.length < 2 * ENGINE.minExposed) continue;
    const cuts = new Set<number>();
    for (const q of MEAL_TIERS) {
      const cut = Math.round(vals[Math.floor(vals.length * q)]);
      const above = vals.filter(v => v >= cut).length;
      if (cut > 0 && above >= ENGINE.minExposed && vals.length - above >= ENGINE.minExposed) cuts.add(cut);
    }
    for (const cut of cuts) features.push({ group: k, minGrams: cut });
  }
  for (const g of [...groupNames, ...Object.keys(loads.values)]) {
    const isLoad = g in loads.values;
    if (!isLoad) features.push({ group: g, minGrams: 0 });
    const doses = eats.map((_, i) => i).filter(i => analysed[i] && !noAmt(i, g) && amt(i, g) > 0)
      .map(i => amt(i, g)).sort((a, b) => a - b);
    if (doses.length >= 2 * ENGINE.minExposed) {
      const cut = doses[Math.floor(doses.length / 2)];
      const above = doses.filter(d => d >= cut).length;
      if (cut > doses[0] && above >= ENGINE.minExposed && doses.length - above >= ENGINE.minExposed) {
        features.push({ group: g, minGrams: cut });
      }
    }
  }
  // meals without the calories and macros a meal pattern needs are only partly known
  const usedMeal = [...new Set(features.filter(f => isMealKey(f.group)).map(f => f.group))];
  const nutMissing = Uint8Array.from(eats.map(e => (usedMeal.some(k => e.nut?.[k] === undefined) ? 1 : 0)));
  for (let i = 0; i < eats.length; i++) partly[i] |= nutMissing[i];
  const exposed: number[][] = eats.map((_, i) => {
    const out: number[] = [];
    features.forEach((f, fi) => {
      if (f.minGrams > 0 && noAmt(i, f.group)) return; // amount unknown
      const d = amt(i, f.group); if (d > 0 && d >= f.minGrams) out.push(fi);
    });
    return out;
  });
  // Whether a meal can be counted on a feature at all (exposed or not).
  const known: KnownFn = (i, f) => {
    if (!partly[i]) return true;
    if (exposed[i].includes(f)) return true;
    const g = features[f].group;
    // whether it was eaten close to bed is known for every meal
    if (g === LATE.key) return true;
    // a meal pattern: known where the meal's calories and macros are, on a fully logged day
    if (isMealKey(g)) return hasNut(i, g) && !partial[i];
    // quick log: free of the groups the person ruled out; the amount of a picked one is unknown
    if (isQuick[i]) return !partial[i] && !!eats[i].absent?.includes(g);
    if (partial[i]) return false;
    // a food from the food list: its additives aren't known
    if (eats[i].openAdditives && ADDITIVE_GROUPS.has(g)) return false;
    // ...nor, if mapped before them, the newer FODMAP and histamine groups
    if (eats[i].openGroups?.includes(g)) return false;
    // a rough guess: what it holds is known, only not how much of its rough groups
    return !(features[f].minGrams > 0 && !!eats[i].rough?.includes(g));
  };
  // Meals eaten in the same sitting as meal i (within ENGINE.sittingMinutes, either side).
  const sitWin = ENGINE.sittingMinutes * 60_000;
  const sameSitting = (i: number, cb: (j: number) => void) => {
    const t = times[i];
    for (let j = lowerBound(times, t - sitWin); j < times.length && times[j] <= t + sitWin; j++) if (j !== i) cb(j);
  };
  // Comparison strata: time of day in 3-hour blocks (local time), crossed with
  // how much of each trigger already found for the class the meal held. A
  // food is then compared only with meals like it in both, so a food eaten
  // with the trigger is judged by the trigger meals with and without it, and
  // those meals aren't thrown away.
  const timeBin = Uint8Array.from(eats.map(e => Math.floor(new Date(e.timestamp).getHours() / 3)));
  // Other causes the person marked for the day (poor sleep, alcohol, pain
  // relievers, hard exercise): meals on such days are compared with each other.
  // Only causes the person has actually marked get a column: one never used
  // adds nothing to compare but would still be a free parameter in the model.
  const usedCauses = new Set(checkins.flatMap(c => c.causes ?? []));
  const causeIdx: string[] = OTHER_CAUSES.filter(c => c !== 'illness' && usedCauses.has(c));
  const causesOf = eats.map(e => (causesOn.get(dayKey(e.timestamp)) ?? []).filter(c => causeIdx.includes(c)).map(c => causeIdx.indexOf(c)));
  const anyCauses = causesOf.some(c => c.length);
  const baseBin = anyCauses ? Uint8Array.from(timeBin, (b, i) => b + (causesOf[i].length ? 8 : 0)) : timeBin;
  const nBase = anyCauses ? 16 : 8;
  const adjust: Adjustment[] = [];
  // Eating close to bed is compared with the other evening meals (from 6
  // hours before bed to 2 after), on days like it: 1 = evening, 0 = the rest.
  const lateFeats = new Set(features.map((f, fi) => (f.group === LATE.key ? fi : -1)).filter(fi => fi >= 0));
  const eveBin = sleep && lateFeats.size ? Uint8Array.from(eats, (e, i) => (isEvening(e.timestamp, sleep) ? 1 : 0)
    + (anyCauses && causesOf[i].length ? 2 : 0)) : null;
  const stratifyWith = (c: number, skip: Set<string>, bin: Uint8Array, nB: number) => {
    const lv = adjust.filter(a => a.c === c && !a.groups.some(g => skip.has(g))).map(a => a.level);
    if (!lv.length) return { stratum: bin, nStrata: nB };
    const stratum = new Uint8Array(eats.length);
    let nStrata = nB;
    const codes = new Map<string, number>();
    for (let i = 0; i < eats.length; i++) {
      let key = String(bin[i]);
      for (const l of lv) key += l[i];
      let code = codes.get(key);
      if (code === undefined) codes.set(key, (code = codes.size));
      stratum[i] = Math.min(code, 255);
    }
    nStrata = Math.min(codes.size, 256);
    return { stratum, nStrata };
  };
  const stratify = (c: number, skip: Set<string>) => ({
    ...stratifyWith(c, skip, baseBin, nBase),
    ...(eveBin ? { alt: { feats: lateFeats, ...stratifyWith(c, skip, eveBin, 4) } } : {}),
  });
  const anyFeature = new Map(features.map((f, fi) => [f, fi] as const).filter(([f]) => f.minGrams === 0)
    .map(([f, fi]) => [f.group, fi]));

  const ra = reactionArrays(reactions, windows, nightHours(sleep), asClass);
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
  }).filter(s => s.nExposed > 0 && !isPatternKey(s.group)).sort((a, b) => b.nExposed - a.nExposed);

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
    nCheckinDays: checkinDays.size, nFullDays: usesFull ? fullDays.size : 0, legacyDays, nPermutations: 0,
    suspects: [], groups, checks: [], tests: [],
  };

  // --- the user's own suspected sensitivities: counts, then (when ready) a test ---
  // One family per symptom class, the group tested "in any amount", compared
  // within the same strata as the step-down: meals with and without a
  // trigger the engine already found for that class are compared apart, so
  // a food eaten alongside the real trigger isn't credited with its symptoms.
  const analysedIdx: number[] = [];
  for (let i = 0; i < eats.length; i++) if (analysed[i]) analysedIdx.push(i);
  const checkGroupsU = [...new Set(checkGroups)];
  const buildChecks = (excludedBy: Set<number>[], found: Suspect[]) => checkGroupsU.map(g => {
    const gi = anyFeature.get(g);
    const classes: ClassCounts[] = [];
    const fams: ClassFamily[] = [];
    SYMPTOM_CLASSES.forEach((cls, c) => {
      // never adjust for the checked group itself, or a suspect set it belongs to
      const own = new Set(found.filter(f => f.symptomClass === cls && f.groups.includes(g)).flatMap(f => f.groups));
      own.add(g);
      const ex = [...excludedBy[c]].filter(x => !own.has(features[x].group));
      // a quick-logged meal, or a food-list meal, that may hold one of those
      // suspects can't be placed in a stratum
      const members = ex.length ? analysedIdx.filter(i => !stratumOpen(i) || ex.every(x => known(i, x))) : analysedIdx;
      const list = gi === undefined ? [] : members.filter(i => exposed[i].includes(gi));
      const inList = new Set(list);
      const other = gi === undefined ? members : members.filter(i => !inList.has(i) && known(i, gi));
      if (classReactions[c] < ENGINE.minReactions) return;
      classes.push({
        symptomClass: cls,
        nExposed: list.length, nExposedFollowed: list.filter(i => followed[c][i]).length,
        nOther: other.length, nOtherFollowed: other.filter(i => followed[c][i]).length,
        ...(ex.length ? { adjustedFor: [...new Set(ex.map(x => groupLabel(features[x].group)))] } : {}),
      });
      if (gi !== undefined && list.length >= ENGINE.minExposed && other.length >= ENGINE.minExposed) {
        fams.push({ c, members, ...splitMembers(members, partly), exposedLists: new Map([[gi, list]]), ...stratify(c, own) });
      }
    });
    const n = gi === undefined ? 0 : analysedIdx.filter(i => exposed[i].includes(gi)).length;
    return { g, n, classes, fams };
  });
  const maxZ = (fams: ClassFamily[], credit: Float32Array[]) => {
    let best = -Infinity, cBest = -1;
    for (const fam of fams) for (const z of zScores(fam, credit[fam.c], known).values()) {
      if (z > best) { best = z; cBest = fam.c; }
    }
    return { z: best, c: cBest };
  };
  const finishChecks = (nulls: Float32Array[][] | null, excludedBy: Set<number>[], found: Suspect[]) => {
    const checkFams = buildChecks(excludedBy, found);
    // Step-down max test across the user's own list (as for the engine's
    // suspects): the strongest named group must beat the strongest of all of
    // them under every day shift, the next one the strongest of the rest, and
    // so on. Controls the chance of any false "supported" across the list.
    const obsT = checkFams.map(cf => (nulls && cf.n >= ENGINE.checkMinExposed && cf.fams.length) ? maxZ(cf.fams, obs) : null);
    const order = obsT.map((t, i) => [t, i] as const).filter((x): x is readonly [{ z: number; c: number }, number] => !!x[0])
      .sort((a, b) => b[0].z - a[0].z);
    const nullT = nulls ? nulls.map(nc => checkFams.map(cf => (cf.fams.length ? maxZ(cf.fams, nc).z : -Infinity))) : [];
    const adjusted = new Map<number, number>();
    let running = 0;
    order.forEach(([t, i], j) => {
      const rest = order.slice(j).map(([, k]) => k);
      let atLeast = 0;
      for (const row of nullT) if (Math.max(...rest.map(k => row[k])) >= t.z) atLeast++;
      running = Math.max(running, (1 + atLeast) / (1 + nullT.length));
      adjusted.set(i, running);
    });
    const raw = obsT.map(t => ({ c: t ? t.c : -1 }));
    base.checks = checkFams.map((cf, i): GroupCheck => {
      const label = GROUP_LABEL[cf.g] ?? cf.g;
      const p = adjusted.get(i);
      const bestCls = raw[i].c >= 0 ? SYMPTOM_CLASSES[raw[i].c] : undefined;
      const best = cf.classes.find(x => x.symptomClass === bestCls)
        ?? [...cf.classes].sort((a, b) =>
          b.nExposedFollowed / Math.max(1, b.nExposed) - a.nExposedFollowed / Math.max(1, a.nExposed))[0];
      let verdict: GroupCheck['verdict'];
      if (!ready) verdict = 'not-ready';
      else if (p === undefined) verdict = 'too-few';
      else if (p <= alpha && best
        && best.nExposedFollowed / best.nExposed > best.nOtherFollowed / Math.max(1, best.nOther)) verdict = 'supported';
      else if (cf.classes.length > 0 && cf.classes.every(x => x.nExposed >= ENGINE.unlikelyMinExposed &&
        rateDifference(x.nExposedFollowed, x.nExposed, x.nOtherFollowed, x.nOther).hi < ENGINE.unlikelyMaxDiff
        && rateRatio(x.nExposedFollowed, x.nExposed, x.nOtherFollowed, x.nOther).hi < ENGINE.unlikelyMaxRatio)) verdict = 'unlikely';
      else verdict = 'unclear';
      return { group: cf.g, label, nExposed: cf.n, verdict, pValue: p, best, classes: cf.classes };
    });
  };

  const noneExcluded = Array.from({ length: NC }, () => new Set<number>());
  if (!ready) { finishChecks(null, noneExcluded, []); return { state: base, addLikelihoods: () => {} }; }

  // --- permutation shifts (whole days, circular) ---
  const nShifts = Math.min(nDays - 1, ENGINE.maxPermutations);
  const shifts = Array.from({ length: nShifts }, (_, j) => 1 + Math.floor((j * (nDays - 1)) / nShifts));
  const nullCredits: Float32Array[][] = shifts.map(() => Array.from({ length: NC }, () => new Float32Array(eats.length)));
  const weight: (Float32Array | null)[] = Array.from({ length: NC }, () => null);
  const reattribute = () => {
    attribute(times, ra, t0, span, 0, obs, undefined, weight);
    shifts.forEach((s, j) => attribute(times, ra, t0, span, s, nullCredits[j], undefined, weight));
  };
  reattribute();
  base.nPermutations = nShifts;

  // --- step-down rounds ---
  const excluded: Set<number>[] = Array.from({ length: NC }, () => new Set<number>());
  // features that beat chance but had too few meals behind them (ENGINE.minSupport)
  const rejected: Set<number>[] = Array.from({ length: NC }, () => new Set<number>());
  const suspects: Suspect[] = [];
  const expMeals: number[][] = [];  // each suspect's meals, in its round
  const expFeat: number[] = [];     // ...and the feature that won it
  // a quick-logged meal, or a food-list meal (its additives aren't known),
  // that may contain a found suspect can't be placed in a stratum
  const fullMembers = (c: number) => {
    const m: number[] = [];
    for (let i = 0; i < eats.length; i++)
      if (analysed[i] && (!stratumOpen(i) || [...excluded[c]].every(g => known(i, g)))) m.push(i);
    return m;
  };

  // pairs with no known mechanism (lib/mechanisms.ts) score a little lower
  const plausibleF = SYMPTOM_CLASSES.map(cls => features.map(f => plausible(f.group, cls)));
  const score = (c: number, g: number, z: number) => (plausibleF[c][g] ? z : z - ENGINE.offMapPenalty);
  const buildFamily = (c: number): ClassFamily | null => {
    if (classReactions[c] < ENGINE.minReactions) return null;
    const members = fullMembers(c);
    const lists = new Map<number, number[]>();
    for (const i of members) for (const g of exposed[i]) {
      if (excluded[c].has(g) || rejected[c].has(g)) continue;
      let l = lists.get(g); if (!l) lists.set(g, (l = [])); l.push(i);
    }
    const fam: ClassFamily = { c, members, ...splitMembers(members, partly), exposedLists: lists, ...stratify(c, new Set()) };
    const found = adjust.filter(a => a.c === c).map(a => a.level);
    for (const [g, l] of lists) {
      if (l.length < ENGINE.minExposed || comparable(fam, g, known) - l.length < ENGINE.minExposed) { lists.delete(g); continue; }
      // A food that (almost) only ever comes with a trigger already found
      // can't be told from that trigger's own dose: it stays with it.
      const nested = l.filter(i => found.some(lv => lv[i] >= 2)).length;
      if (found.length && nested >= (1 - ENGINE.aliasFrac) * l.length) lists.delete(g);
    }
    return lists.size ? fam : null;
  };

  for (let round = 0, tries = 0; round < ENGINE.maxSuspects && tries < 4 * ENGINE.maxSuspects; round++, tries++) {
    const fams = SYMPTOM_CLASSES.map((_, c) => buildFamily(c)).filter((f): f is ClassFamily => !!f);
    if (!fams.length) break;

    let best: { fam: ClassFamily; g: number; z: number; s: number } | null = null;
    const zObs = new Map<number, Map<number, number>>();
    for (const fam of fams) {
      const zs = zScores(fam, obs[fam.c], known);
      zObs.set(fam.c, zs);
      for (const [g, z] of zs) {
        const sc = score(fam.c, g, z);
        if (!best || sc > best.s) best = { fam, g, z, s: sc };
      }
    }
    if (!best || !(best.s > 0)) break;

    let atLeast = 0;
    for (const nc of nullCredits) {
      let mx = -Infinity;
      for (const fam of fams) for (const [g, z] of zScores(fam, nc[fam.c], known)) { const sc = score(fam.c, g, z); if (sc > mx) mx = sc; }
      if (mx >= best.s) atLeast++;
    }
    const p = (1 + atLeast) / (1 + nShifts);
    if (p > alpha) break;

    // A plausible winner standing in for an off-map food it's mostly eaten
    // with (granola with sorbitol, followed by hives): the off-map one fits
    // the same symptoms better before its penalty, so the logs point at it.
    // Set the winner aside; the off-map food is judged on its own score next.
    {
      const { fam: f0, g: g0 } = best;
      const win = f0.exposedLists.get(g0) ?? [];
      const inWin = new Set(win);
      let shadowed = false;
      for (const [h, z] of zObs.get(f0.c) ?? []) {
        if (plausibleF[f0.c][h] || z <= best.z) continue;
        const both = (f0.exposedLists.get(h) ?? []).filter(i => inWin.has(i)).length;
        if (both >= ENGINE.shadowFrac * win.length) { shadowed = true; break; }
      }
      if (shadowed) { rejected[f0.c].add(g0); round--; continue; }
    }

    // Enough meals behind it? Counted as the result card shows them.
    {
      const { fam: f0, g: g0 } = best;
      const fl0 = followed[f0.c];
      const ex0 = f0.members.filter(i => exposed[i].includes(g0));
      const ot0 = f0.members.filter(i => !exposed[i].includes(g0) && known(i, g0));
      const nf = ex0.filter(i => fl0[i]).length;
      const rateIn = nf / Math.max(1, ex0.length);
      const rateOut = ot0.filter(i => fl0[i]).length / Math.max(1, ot0.length);
      if (nf < ENGINE.minSupport || !(rateIn > rateOut)) {
        rejected[f0.c].add(g0);
        round--; // not a suspect: look again without it
        continue;
      }
    }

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
      const a = fam.members.filter(i => has(i, gBest) && !has(i, h) && known(i, h)).length;
      const b = fam.members.filter(i => has(i, h) && !has(i, gBest) && known(i, gBest)).length;
      if (a <= Math.max(1, ENGINE.aliasFrac * nBest) && b <= Math.max(1, ENGINE.aliasFrac * nH)) setGroups.push(h);
    }

    const inSet = (i: number) => setGroups.some(g => has(i, g));
    const exp = fam.members.filter(inSet);
    const other = fam.members.filter(i => !inSet(i) && setGroups.every(g => known(i, g)));
    const fl = followed[fam.c];
    const refDoseGrams: Record<string, number> = {};
    const minGrams: Record<string, number> = {};
    for (const g of setGroups) {
      const name = features[g].group;
      const doses = exp.filter(i => fl[i] && has(i, g) && !noAmt(i, name))
        .map(i => amt(i, name)).sort((a, b) => a - b);
      if (doses.length) refDoseGrams[name] = quantile(doses, ENGINE.refDoseQuantile);
      if (features[g].minGrams > 0) minGrams[name] = features[g].minGrams;
    }
    expMeals.push(exp); expFeat.push(gBest);
    suspects.push({
      symptomClass: SYMPTOM_CLASSES[fam.c],
      groups: setGroups.map(g => features[g].group),
      labels: setGroups.map(g => groupLabel(features[g].group)),
      minGrams,
      pValue: p,
      nExposed: exp.length,
      nExposedFollowed: exp.filter(i => fl[i]).length,
      rateOther: other.length ? other.filter(i => fl[i]).length / other.length : 0,
      nOther: other.length,
      nOtherFollowed: other.filter(i => fl[i]).length,
      refDoseGrams,
    });
    // Later rounds compare meals within levels of the suspect: its amount in
    // quarters (2-5; 6 = quick log, amount unknown), 1 = eaten within the hour
    // of it, 0 = none. Otherwise whatever comes in fixed proportion with it
    // (lemon juice in an egg mayonnaise) stands in for its dose, and any
    // smaller dose's symptoms are pinned on that companion.
    const anyOf = setGroups.map(g => anyFeature.get(features[g].group) ?? g);
    for (const g of [...setGroups, ...anyOf]) excluded[fam.c].add(g);
    const dose = (i: number) => setGroups.reduce((a, g) => a + amt(i, features[g].group), 0);
    const unknownDose = (i: number) => setGroups.some(g => noAmt(i, features[g].group));
    const doses = fam.members.filter(i => !unknownDose(i) && dose(i) > 0).map(dose).sort((a, b) => a - b);
    const cuts = [0.25, 0.5, 0.75].map(q => quantile(doses, q));
    const level = new Uint8Array(eats.length);
    for (let i = 0; i < eats.length; i++) {
      if (!anyOf.some(g => has(i, g))) continue;
      const d = dose(i);
      level[i] = unknownDose(i) ? 6 : 2 + cuts.filter(cut => d > cut).length;
      sameSitting(i, j => { if (!level[j]) level[j] = 1; });
    }
    adjust.push({ c: fam.c, groups: setGroups.map(g => features[g].group), level });
    // Its meals take a share of later reactions in proportion to how much
    // more often symptoms follow them, so meals eaten hours before it aren't
    // credited with its symptoms.
    {
      const rateIn = (exp.filter(i => fl[i]).length + 0.5) / (exp.length + 1);
      const rateOut = (other.filter(i => fl[i]).length + 0.5) / (other.length + 1);
      const rr = Math.min(5, Math.max(1, rateIn / rateOut));
      const wt = weight[fam.c] ?? (weight[fam.c] = new Float32Array(eats.length).fill(1));
      for (let i = 0; i < eats.length; i++) if (inSet(i)) wt[i] *= rr;
      reattribute();
    }
  }

  // A suspect found earlier that (almost) only ever comes with one found
  // later was tested before that one was known. Test it again, comparing
  // meals with and without it at the same level of the later one (and of the
  // others). If that no longer beats chance, the two can't be told apart:
  // report them as one, like aliases.
  const holdsApart = (a: number): boolean => {
    const c = adj[a].c, g = expFeat[a];
    const members = fullMembers(c);
    const list = members.filter(i => exposed[i].includes(g));
    const fam: ClassFamily = { c, members, ...splitMembers(members, partly),
      exposedLists: new Map([[g, list]]), ...stratify(c, new Set(suspects[a].groups)) };
    const z = zScores(fam, obs[c], known).get(g) ?? 0;
    if (!(z > 0)) return false;
    let atLeast = 0;
    for (const nc of nullCredits) if ((zScores(fam, nc[c], known).get(g) ?? 0) >= z) atLeast++;
    return (1 + atLeast) / (1 + nShifts) <= alpha;
  };
  const adj = [...adjust];
  for (let b = suspects.length - 1; b > 0; b--) {
    for (let a = 0; a < b; a++) {
      if (adj[a].c !== adj[b].c) continue;
      const l = expMeals[a];
      if (!l.length || l.filter(i => adj[b].level[i] >= 2).length < (1 - ENGINE.aliasFrac) * l.length) continue;
      if (holdsApart(a)) continue;
      const A = suspects[a], B = suspects[b];
      suspects[b] = {
        ...B,
        groups: [...B.groups, ...A.groups], labels: [...B.labels, ...A.labels],
        minGrams: { ...A.minGrams, ...B.minGrams }, refDoseGrams: { ...A.refDoseGrams, ...B.refDoseGrams },
        pValue: Math.min(A.pValue, B.pValue),
      };
      suspects.splice(a, 1); adj.splice(a, 1); expMeals.splice(a, 1); expFeat.splice(a, 1);
      b--; a--;
    }
  }

  // Does more of it bring symptoms more often? Scanned meals are split into
  // thirds by amount, so each bar can say how much it was. Quick logs have no
  // amount; when there aren't enough scanned meals, they go by the size the
  // person picked. From the scanned meals also: the amount from which symptoms
  // start to follow it, when the logs show one clearly.
  suspects.forEach((sus, k) => {
    const fl = followed[SYMPTOM_CLASSES.indexOf(sus.symptomClass)];
    const amount = (i: number) => sus.groups.reduce((a, g) => a + amt(i, g), 0);
    const meals = expMeals[k];
    const scannedMeals = meals.filter(i => !sus.groups.some(g => noAmt(i, g)) && amount(i) > 0);
    const scanned = scannedMeals.map(amount).sort((a, b) => a - b);
    const cuts: [number, number] = [quantile(scanned, 1 / 3), quantile(scanned, 2 / 3)];
    const count = (lvl: (i: number) => number) => {
      const steps = [0, 1, 2].map(() => ({ meals: 0, followed: 0 }));
      for (const i of meals) {
        const l = lvl(i);
        if (l < 0) continue;
        steps[l].meals++; if (fl[i]) steps[l].followed++;
      }
      return steps.every(st => st.meals >= ENGINE.minDoseMeals) ? steps : null;
    };
    const byAmount = cuts[0] < cuts[1]
      ? count(i => (sus.groups.some(g => noAmt(i, g)) || !(amount(i) > 0) ? -1 : cuts.filter(c => amount(i) > c).length)) : null;
    const bySize = byAmount ? null : count(i => {
      const size = isQuick[i] ? eats[i].size : undefined;
      return size === 'small' ? 0 : size === 'normal' ? 1 : size === 'large' ? 2 : -1;
    });
    const steps = byAmount ?? bySize;
    if (steps) {
      // "more of it, more often" only when each bar is at least the one before
      const shape = doseShape(steps, ENGINE.doseTrendZ);
      sus.dose = {
        steps, basis: byAmount ? 'amount' : 'size', ...(byAmount ? { cuts } : {}),
        rising: shape === 'rising', ...(shape === 'top' ? { topOnly: true } : {}),
      };
    }
    const th = findThreshold(scannedMeals.map(i => ({ amount: amount(i), followed: !!fl[i] })), sus.rateOther);
    if (th) sus.threshold = th;
  });

  // meal patterns are shown apart from foods, worded as patterns
  const foodSuspects = suspects.filter(s => !s.groups.some(isPatternKey));
  const patterns = suspects.filter(s => s.groups.some(isPatternKey));
  base.suspects = foodSuspects;
  if (mealKeys.length || sleep) base.patterns = patterns;
  finishChecks(nullCredits, excluded, suspects);
  base.tests = suggestTests(foods, foodSuspects, reactions);
  if (!windows) base.timing = learnTiming(eats, times, reactions, ra, suspects, amt, shifts, t0, span);

  // All foods at once (see bayes.ts): each food's chance of being involved.
  // Run only on the final pass, as it takes the longest.
  const addLikelihoods = () => {
    const out: ClassLikelihoods[] = [];
    const causes: CauseLink[] = [];
    const rows = analysedIdx.filter(i => !isQuick[i]);
    const rowOf = new Int32Array(eats.length).fill(-1);
    rows.forEach((i, r) => { rowOf[i] = r; });
    const count = new Int32Array(features.length);
    for (const i of rows) for (const f of exposed[i]) count[f]++;
    const col = new Int32Array(features.length).fill(-1);
    const cols: number[] = [];
    features.forEach((_, f) => {
      if (count[f] >= ENGINE.minExposed && rows.length - count[f] >= ENGINE.minExposed) { col[f] = cols.length; cols.push(f); }
    });
    if (!cols.length) return;
    // Other causes marked for the day (poor sleep, stress...) are judged like
    // foods: each has its own small starting chance of playing a part, so the
    // model says how likely each is to be involved, beside the foods, with the
    // same guard against chance links. They come after the foods' columns.
    const causeRows = causeIdx.map((_, k) => rows.filter(i => causesOf[i].includes(k)).length);
    const causeCols = causeIdx.map((_, k) => k)
      .filter(k => causeRows[k] >= ENGINE.minExposed && rows.length - causeRows[k] >= ENGINE.minExposed);
    const causeCol = new Int32Array(causeIdx.length).fill(-1);
    causeCols.forEach((k, j) => { causeCol[k] = cols.length + j; });
    const feats = rows.map(i => [...exposed[i].filter(f => col[f] >= 0).map(f => col[f]),
      ...causesOf[i].filter(k => causeCol[k] >= 0).map(k => causeCol[k])]);
    // covariates: time of day (7 columns after the first block)
    const NT = 7;
    const covs = rows.map(i => {
      if (!sleep) return timeBin[i] ? [timeBin[i] - 1] : [];
      // With a bedtime set, the blocks run from it instead of from midnight,
      // and the 3 hours before bed share a block with the 3 before those, so
      // eating late is judged against other evening meals (as in the chance
      // check), not soaked up by its own time-of-day term. Reference: the
      // block 9 to 12 hours after bed (breakfast for most people).
      const d = new Date(eats[i].timestamp);
      const rb = Math.floor((((d.getHours() * 60 + d.getMinutes()) - sleep.bed + 180 + 1440) % 1440) / 180);
      const code = rb === 0 ? 7 : rb;
      return code === 4 ? [] : [code - 1];
    });
    const foodNames = [...new Set(cols.map(f => features[f].group))];
    const causeKeys = causeCols.map(k => CAUSE_PREFIX + causeIdx[k]);
    // every column's name: a food (group) for the foods, "cause:..." for the causes
    const colName = [...cols.map(f => features[f].group), ...causeKeys];
    const groupOf = Int32Array.from(colName, (g, j) => (j < cols.length ? foodNames.indexOf(g) : foodNames.length + j - cols.length));
    SYMPTOM_CLASSES.forEach((cls, c) => {
      if (classReactions[c] < ENGINE.minReactions) return;
      const y = Uint8Array.from(rows, i => followed[c][i]);
      // each symptom of the class, with the model's meals in its window and their timing weights
      const cands: { rows: Int32Array; k: Float64Array }[] = [];
      for (let r = 0; r < ra.t.length; r++) {
        if (ra.cls[r] !== c) continue;
        const t = ra.t[r], lo = ra.lo[r], hi = ra.hi[r];
        const rr: number[] = [], kk: number[] = [];
        for (let i = lowerBound(times, t - hi * HOUR); i < times.length && times[i] <= t - lo * HOUR; i++) {
          const ri = rowOf[i];
          if (ri >= 0) { rr.push(ri); kk.push(kernel((t - times[i]) / HOUR, lo, hi)); }
        }
        if (rr.length) cands.push({ rows: Int32Array.from(rr), k: Float64Array.from(kk) });
      }
      if (!cands.length) return;
      const nCov = NT;
      const input = { y, feats, covs, nFeat: colName.length, nCov,
        // a food or cause with no known route to this kind of symptom starts with a smaller chance
        priorInclusion: [
          ...foodNames.map(g => Math.min(0.5, BAYES_PRIOR_FOODS / foodNames.length) * (plausible(g, cls) ? 1 : IMPLAUSIBLE_PRIOR)),
          ...causeCols.map(k => CAUSE.prior * (causePlausible(causeIdx[k] as OtherCause, cls) ? 1 : IMPLAUSIBLE_PRIOR)),
        ],
        groupOf, cands };
      // which foods are involved comes from the first fit; how much they
      // raise the chance (scan chances, guided tests) from the second, which
      // holds effects back less (see BAYES.predictSlabSd)
      const fit = fitBayes(input, 1 + c);
      const sizeFit = fitBayes(input, 1 + c, BAYES.predictSlabSd);
      const q = 1 + nCov; // intercept + covariates
      // Chance a set of groups is involved: in the model, with its features
      // together raising the odds of symptoms after its meals on average (a
      // food can be in with a smaller amount lowering and a larger raising them).
      const sig = (x: number) => 1 / (1 + Math.exp(-x));
      // time of day only: chances are for an ordinary day, with none of the other causes
      const timeEff = (smp: Float32Array, r: number) => (covs[r].length && covs[r][0] < NT ? smp[1 + covs[r][0]] : 0);
      const judge = (names: string[]) => {
        const mine = new Set(colName.map((g, j) => (names.includes(g) ? j : -1)).filter(j => j >= 0));
        const its: { r: number; fs: number[] }[] = [];
        feats.forEach((fs, r) => { const m = fs.filter(j => mine.has(j)); if (m.length) its.push({ r, fs: m }); });
        const read = (f: typeof fit) => {
          let hit = 0, s0 = 0, s1 = 0, n1 = 0;
          f.samples.forEach((smp, k) => {
            // chance of a symptom after one of its meals with the food left out
            let base0 = 0;
            for (const { r } of its) base0 += sig(smp[0] + timeEff(smp, r));
            base0 /= Math.max(1, its.length);
            s0 += base0;
            let anyIn = false;
            for (const j of mine) if (f.inSample[k][j]) { anyIn = true; break; }
            if (!anyIn) return;
            let sum = 0, withIt = 0;
            for (const { r, fs } of its) {
              let e = 0; for (const j of fs) e += smp[q + j];
              sum += e; withIt += sig(smp[0] + timeEff(smp, r) + e);
            }
            if (sum > 0) { hit++; s1 += withIt / Math.max(1, its.length); n1++; }
          });
          const S = f.samples.length;
          return { p: hit / S, riskWithout: s0 / S, riskWith: n1 ? s1 / n1 : s0 / S };
        };
        const size = read(sizeFit);
        return {
          p: read(fit).p,
          // the chance of a symptom of this kind after one of its meals, without it and (if it's involved) with it
          riskWithout: size.riskWithout, riskWith: size.riskWith,
          mealsPerDay: its.length / Math.max(1, nDays),
        };
      };
      const foods: FoodChance[] = foodNames.map(g => ({ group: g, label: groupLabel(g), ...judge([g]) }))
        .filter(x => x.p >= 0.02).sort((a, b) => b.p - a.p);
      // A compact copy of the model for predictions (scan risk, guided tests):
      // the features that were ever in, the time-of-day effect averaged into
      // the base, one row of coefficients per kept sample.
      const keepCols = cols.map((_, j) => j).filter(j => Math.max(fit.pip[j], sizeFit.pip[j]) >= 0.02);
      const samples = sizeFit.samples.map(smp => {
        let t = 0; for (let r = 0; r < rows.length; r++) t += timeEff(smp, r);
        return [smp[0] + t / Math.max(1, rows.length), ...keepCols.map(j => smp[q + j])].map(v => Math.round(v * 1000) / 1000);
      });
      // the usual rate: meals with none of the foods it gives a real chance
      const linked = new Set(foods.filter(f => f.p >= 0.2).map(f => f.group));
      const plainRows = rows.filter(i => !exposed[i].some(f => linked.has(features[f].group)));
      const usual = plainRows.length ? plainRows.reduce((a, i) => a + followed[c][i], 0) / plainRows.length : undefined;
      out.push({ symptomClass: cls, meals: rows.length, foods,
        posterior: { features: keepCols.map(j => ({ group: features[cols[j]].group, minGrams: features[cols[j]].minGrams })), samples,
          ...(usual != null ? { usual: Math.round(usual * 1000) / 1000 } : {}) } });
      for (const s of [...base.suspects, ...(base.patterns ?? [])]) if (s.symptomClass === cls) s.probability = judge(s.groups).p;
      // other causes the model gives a real chance of playing a part
      causeCols.forEach((k, j) => {
        const cause = causeIdx[k] as OtherCause;
        if (!causeReported(cause, cls)) return;
        const on = rows.filter(i => causesOf[i].includes(k)), off = rows.filter(i => !causesOf[i].includes(k));
        const nMealsFollowed = on.filter(i => followed[c][i]).length, nOtherFollowed = off.filter(i => followed[c][i]).length;
        const nDays = new Set(checkins.filter(ci => !illDay(ci.day) && ci.causes?.includes(cause)).map(ci => ci.day)).size;
        if (nDays < CAUSE.minDays || nMealsFollowed < ENGINE.minSupport
          || !(nMealsFollowed / on.length > nOtherFollowed / Math.max(1, off.length))) return;
        const r = judge([causeKeys[j]]);
        if (r.p < CAUSE.show) return;
        causes.push({ cause, symptomClass: cls, probability: r.p, riskWithout: r.riskWithout, riskWith: r.riskWith,
          nDays, nMeals: on.length, nMealsFollowed, nOther: off.length, nOtherFollowed });
      });
    });
    base.likelihoods = out;
    if (causeIdx.length) base.causes = causes.sort((a, b) => b.probability - a.probability);
  };
  return { state: base, addLikelihoods };
}

/** Foods expected to be involved per kind of symptom before seeing any logs. */
export const BAYES_PRIOR_FOODS = 1;
/**
 * Other causes in the all-foods model (see addLikelihoods): the starting
 * chance each plays a part in a kind of symptom, and what it takes to be
 * shown: marked on at least minDays days, and at least `show` chance.
 */
export const CAUSE = { prior: 0.3, minDays: 5, show: 0.5 };
const CAUSE_PREFIX = 'cause:';

/**
 * How long after eating this person's symptoms start, per kind of symptom,
 * from the meals of a food already found for that kind. For each symptom,
 * the times since every such meal in the last two days are counted on a log
 * scale; the same count with the symptoms moved by whole days (the chance
 * check's shifts) says how many of those times come from meals that just
 * happen to be nearby, and what is left over is the onset. The window becomes
 * the middle 80% of it, widened to twice as wide on each side, and is kept only when
 * at least TIMING.minExcess symptoms' worth is left over and the window
 * differs clearly from the general one.
 */
function learnTiming(
  eats: EatEvent[], times: Float64Array, reactions: ReactionEvent[], ra: ReactionArrays, suspects: Suspect[],
  amt: (i: number, name: string) => number, shifts: number[], t0: number, span: number,
): Timing[] {
  const out: Timing[] = [];
  const { bins, minH, maxH } = TIMING;
  const lmin = Math.log(minH), lmax = Math.log(maxH);
  const bin = (h: number) => Math.min(bins - 1, Math.floor(((Math.log(h) - lmin) / (lmax - lmin)) * bins));
  SYMPTOM_CLASSES.forEach((cls, c) => {
    const groups = [...new Set(suspects.filter(s => s.symptomClass === cls).flatMap(s => s.groups))];
    if (!groups.length) return;
    const meal = Uint8Array.from(eats.map((_, i) => (groups.some(g => amt(i, g) > 0) ? 1 : 0)));
    const count = (shift: number) => {
      const h = new Float64Array(bins);
      for (let r = 0; r < ra.t.length; r++) {
        if (ra.cls[r] !== c) continue;
        let t = ra.t[r];
        if (shift) t = t0 + ((t - t0 + shift * DAY) % span);
        // the latest such meal before the symptom only
        const lim = Math.min(maxH, 2 * ra.hi[r]);
        for (let i = lowerBound(times, t - minH * HOUR) - 1; i >= 0 && times[i] >= t - lim * HOUR; i--) {
          if (meal[i]) { h[bin((t - times[i]) / HOUR)]++; break; }
        }
      }
      return h;
    };
    const obsH = count(0);
    const nullH = new Float64Array(bins);
    for (const sh of shifts) { const h = count(sh); for (let b = 0; b < bins; b++) nullH[b] += h[b] / shifts.length; }
    const excess = Array.from(obsH, (v, b) => Math.max(0, v - nullH[b]));
    const total = excess.reduce((a, b) => a + b, 0);
    if (total < TIMING.minExcess) return;
    const q = (p: number) => {
      let acc = 0;
      for (let b = 0; b < bins; b++) {
        acc += excess[b];
        if (acc >= p * total) {
          const frac = excess[b] ? 1 - (acc - p * total) / excess[b] : 0.5;
          return Math.exp(lmin + ((b + frac) / bins) * (lmax - lmin));
        }
      }
      return maxH;
    };
    const lo = Math.max(minH, q(0.1) / 2), hi = Math.min(maxH, q(0.9) * 2);
    const symptoms = [...new Set(reactions.filter(r => classOf(r.symptom) === cls).map(r => r.symptom))]
      // a symptom whose general window doesn't overlap the learned one (constipation) keeps its own
      .filter(k => { const [a, b] = symptomDef(k).windowHours; return a < hi && b > lo; });
    if (!symptoms.length) return;
    const differs = symptoms.some(k => { const [a, b] = symptomDef(k).windowHours; return Math.abs(Math.log(hi / lo) - Math.log(b / a)) > Math.log(1.5); });
    if (!differs) return;
    out.push({ symptomClass: cls, symptoms, lo, hi, median: q(0.5), basis: total });
  });
  return out;
}

export const TIMING = { bins: 24, minH: 0.1, maxH: 48, minExcess: 20 };

/** Foods logged within ENGINE.sittingMinutes of a sitting's first food, merged
 * into one meal (amounts added). Quick logs and unscanned foods stay apart. */
export function toSittings(foods: EatEvent[]): EatEvent[] {
  const out: EatEvent[] = [];
  const win = ENGINE.sittingMinutes * 60_000;
  let cur: EatEvent | null = null;
  for (const e of foods) {
    const plain = !e.quick && !e.unscanned;
    if (cur && plain && e.timestamp - cur.timestamp <= win) {
      cur = mergeSitting(cur, e);
      out[out.length - 1] = cur;
    } else {
      out.push(e);
      cur = plain ? e : null;
    }
  }
  return out;
}

function mergeSitting(a: EatEvent, e: EatEvent): EatEvent {
  const exposures: Record<string, number> = { ...a.exposures };
  for (const [g, v] of Object.entries(e.exposures)) exposures[g] = (exposures[g] ?? 0) + v;
  const rough = [...new Set([...(a.rough ?? []), ...(e.rough ?? [])])];
  // a sitting's calories and macros are known only where every food's are
  const nut: Record<string, number> = {};
  for (const k of Object.keys(a.nut ?? {})) if (e.nut?.[k] !== undefined) nut[k] = a.nut![k] + e.nut[k];
  const { nut: _drop, ...rest } = a;
  void _drop;
  return {
    ...rest, productName: `${a.productName} + ${e.productName}`, portionGrams: a.portionGrams + e.portionGrams, exposures,
    ...(rough.length ? { rough } : {}), ...(a.openAdditives || e.openAdditives ? { openAdditives: true } : {}),
    ...(Object.keys(nut).length ? { nut } : {}),
  };
}

interface Adjustment { c: number; groups: string[]; level: Uint8Array }

/**
 * Totals eaten over the LOAD.hours before each meal, the meal included.
 * Histamine intolerance and FODMAP sensitivity are usually about how much
 * builds up across meals, not one food: cheese at lunch may be fine and
 * cheese, cured meat and wine by evening not. FODMAP groups are on different
 * scales (grams of fructose, a little garlic), so each counts in the
 * person's own typical servings (its median amount per meal) before adding.
 * Quick logs have no amounts and add nothing; their own total stays unset.
 */
export function loadTotals(eats: EatEvent[], isQuick: Uint8Array): { values: Record<string, Float64Array>; scale: Record<string, number> } {
  const scale: Record<string, number> = {};
  // a group whose amount is only a rough guess adds nothing
  const gr = (e: EatEvent, g: string) => (e.rough?.includes(g) ? 0 : (e.exposures[g] ?? 0));
  const part = (e: EatEvent, p: string) => (p === LOAD.histamine ? gr(e, p) : fodmapPart(e.exposures, p, e.rough));
  for (const p of [...Object.keys(FODMAP_PARTS), LOAD.histamine]) {
    const d = eats.filter((e, i) => !isQuick[i] && !e.unscanned).map(e => part(e, p)).filter(v => v > 0).sort((a, b) => a - b);
    if (d.length) scale[p] = d[Math.floor(d.length / 2)];
  }
  const own = (e: EatEvent, key: string) => key === LOAD_KEYS.histamine
    ? gr(e, LOAD.histamine)
    : Object.keys(FODMAP_PARTS).reduce((a, p) => a + (scale[p] ? part(e, p) / scale[p] : 0), 0);
  const values: Record<string, Float64Array> = {};
  const win = LOAD.hours * HOUR;
  for (const key of Object.values(LOAD_KEYS)) {
    const v = new Float64Array(eats.length);
    let any = 0;
    for (let i = 0, j = 0, sum = 0; i < eats.length; i++) {
      if (!isQuick[i] && !eats[i].unscanned) sum += own(eats[i], key);
      while (eats[i].timestamp - eats[j].timestamp >= win) {
        if (!isQuick[j] && !eats[j].unscanned) sum -= own(eats[j], key);
        j++;
      }
      // a meal adds to the total only if it has some itself, so a plain meal
      // after a cheese lunch isn't counted as a histamine meal
      v[i] = isQuick[i] || own(eats[i], key) <= 0 ? 0 : Math.max(0, sum);
      if (v[i] > 0) any++;
    }
    if (any) values[key] = v;
  }
  return { values, scale };
}

/** Tests that would help the logs tell a suspect from what it's eaten with. */
function suggestTests(eats: EatEvent[], suspects: Suspect[], reactions: ReactionEvent[]): TestSuggestion[] {
  const out: TestSuggestion[] = [];
  const times = eats.map(e => e.timestamp);
  const sitWin = ENGINE.sittingMinutes * 60_000;
  const sameSitting = (i: number, cb: (j: number) => void) => {
    for (let j = i - 1; j >= 0 && times[i] - times[j] <= sitWin; j--) cb(j);
    for (let j = i + 1; j < eats.length && times[j] - times[i] <= sitWin; j++) cb(j);
  };
  const allSuspectGroups = new Set(suspects.flatMap(s => s.groups));
  suspects.forEach(s => {
    const severe = reactions.some(r => r.severity === 3 && classOf(r.symptom) === s.symptomClass);
    const base = { symptomClass: s.symptomClass, suspectGroups: s.groups, suspectLabels: s.labels, severe };
    if (s.groups.length > 1) out.push({ kind: 'aliased', ...base });

    const inS = (i: number) => s.groups.some(g => (eats[i].exposures[g] ?? 0) > 0);
    // co-eaten foods: scanned, with none of any suspect's groups
    const eligible = (j: number) => {
      const e = eats[j];
      return !e.unscanned && !e.quick && !inS(j) && !Object.keys(e.exposures).some(g => allSuspectGroups.has(g));
    };
    const nearS = new Uint8Array(eats.length);
    const together = new Map<string, { n: number; name: string; with: Map<string, number> }>();
    for (let i = 0; i < eats.length; i++) {
      if (!inS(i)) continue;
      const seen = new Set<string>();
      sameSitting(i, j => {
        if (inS(j)) return;
        nearS[j] = 1;
        if (!eligible(j) || seen.has(eats[j].barcode)) return;
        seen.add(eats[j].barcode);
        let t = together.get(eats[j].barcode);
        if (!t) together.set(eats[j].barcode, (t = { n: 0, name: eats[j].productName, with: new Map() }));
        t.n++;
        t.with.set(eats[i].productName, (t.with.get(eats[i].productName) ?? 0) + 1);
      });
    }
    const apart = new Map<string, number>();
    for (let j = 0; j < eats.length; j++) {
      const b = eats[j].barcode;
      if (together.has(b) && !inS(j) && !nearS[j]) apart.set(b, (apart.get(b) ?? 0) + 1);
    }
    [...together.entries()]
      .map(([barcode, t]) => ({ barcode, t, nApart: apart.get(barcode) ?? 0 }))
      .filter(x => x.t.n >= ENGINE.testMinTogether && x.t.n / (x.t.n + x.nApart) >= ENGINE.testTogetherFrac
        && x.nApart < ENGINE.testMaxApart)
      .sort((a, b) => b.t.n - a.t.n)
      .slice(0, 2)
      .forEach(x => out.push({
        kind: 'apart', ...base, barcode: x.barcode, foodName: x.t.name,
        withFoods: [...x.t.with.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 2),
        nTogether: x.t.n, nApart: x.nApart,
      }));
  });
  return out;
}

// ---------- scan time ----------

type Match = RiskAssessment['matches'][number];

export function scoreProduct(model: ModelState, product: Product, portionGrams: number): RiskAssessment {
  const out = scoreProductCore(model, product, portionGrams);
  if (out.status !== 'ok' || !model.likelihoods?.length) return out;
  const exposures = exposuresForPortion(product, portionGrams);
  const predictions: RiskPrediction[] = [];
  for (const l of model.likelihoods) {
    if (!l.posterior?.samples.length) continue;
    const on = mealFeatures(l.posterior, exposures);
    if (!on.length) continue;
    const s = spread(chanceAfter(l.posterior, on));
    const usual = l.posterior.usual ?? spread(riskSamples(l.posterior, [])).mid;
    if (s.hi < usual + ENGINE.riskShown) continue; // makes no real difference
    predictions.push({ symptomClass: l.symptomClass, ...s, usual });
  }
  predictions.sort((a, b) => b.mid - a.mid);
  return predictions.length ? { ...out, predictions } : out;
}

function scoreProductCore(model: ModelState, product: Product, portionGrams: number): RiskAssessment {
  const readiness = model.readiness;
  if (!model.ready) return { status: 'insufficient-data', matches: [], readiness };

  const exposures = exposuresForPortion(product, portionGrams);
  const matches: Match[] = [];
  for (const s of model.suspects) for (const g of s.groups) {
    // a total across meals: this product adds to it if it has any of its groups
    const parts = g === LOAD_KEYS.histamine ? [LOAD.histamine] : g === LOAD_KEYS.fodmap ? Object.keys(FODMAP_PARTS) : null;
    if (parts) {
      const grams = g === LOAD_KEYS.histamine ? exposures[LOAD.histamine] ?? 0 : parts.reduce((a, x) => a + fodmapPart(exposures, x), 0);
      if (grams > 0) matches.push({ group: g, label: groupLabel(g), grams, suspect: s, partOfTotal: true });
      continue;
    }
    const grams = exposures[g] ?? 0;
    if (grams > 0) matches.push({ group: g, label: groupLabel(g), grams, refGrams: s.refDoseGrams[g], suspect: s });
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
  const enough = (m: Match) => !m.partOfTotal && (m.refGrams == null || m.grams >= ENGINE.doseFloorFrac * m.refGrams);
  const total = matches.find(m => m.partOfTotal);
  const totalOnly = () => total && !matches.some(m => !m.partOfTotal);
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
  if (totalOnly()) {
    return { status: 'ok', verdict: 'caution', matches, readiness,
      headline: `Adds to your ${total!.label.split(',')[0].toLowerCase()} total for the day`,
      detail: 'Your symptoms seem to follow how much builds up over several meals, not one food. Whether this one matters depends on what else you eat today.' };
  }
  const small = matches.filter(m => !enough(m) && !m.partOfTotal);
  if (small.length) {
    const m = small[0];
    return { status: 'ok', verdict: 'caution', matches, readiness,
      headline: `Contains a small amount of a suspected trigger: ${amount(m)}`,
      detail: `That is less than the amounts that were followed by symptoms before (about ${fmtGrams(m.refGrams!)} or more).` };
  }
  const m = matches.find(x => !x.partOfTotal) ?? matches[0];
  return { status: 'ok', verdict: 'caution', matches, readiness,
    headline: `Contains part of a suspected trigger set: ${amount(m)}`,
    detail: `Your logs point to ${m.suspect.labels.join(' + ')} together and cannot tell which one it is.` };
}
