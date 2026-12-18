// Guided tests: the few things the person could eat (or skip) that would
// teach the app the most about the foods it is still unsure of.
//
// An eat test is one of the person's own logged products, eaten on its own a
// few times. Each of the all-foods model's samples says how likely a symptom
// is after it, and which unsure foods are involved. A test is scored by the
// information the symptom count would give about which unsure foods are
// involved (mutual information, in bits). A product that one explanation
// says will set symptoms off and the other says won't scores highest; one
// every explanation agrees on scores nothing, even if it holds an unsure
// food. Products with a food already linked to the symptom are never
// suggested, so a test never means eating a known trigger.
//
// Never a test with a diagnosed allergy. If a symptom of that kind was ever
// logged as severe soon enough after eating the food to come from it (and
// with no food already linked to it eaten in that time), the test is to skip the
// food for two weeks, not to eat it.
import type { EatEvent, ModelState, ReactionEvent, SymptomClass } from '../types';
import { CLASS_OF } from '../types';
import { LOAD, LOAD_KEYS } from './inference';
import { mealFeatures, riskSamples, spread } from './predict';

/** The groups a food stands for: a daily total stands for the groups that make it up. */
const membersOf = (g: string): string[] =>
  g === LOAD_KEYS.histamine ? [LOAD.histamine] : g === LOAD_KEYS.fodmap ? [...LOAD.fodmap] : [g];
const has = (e: EatEvent, g: string) => membersOf(g).some(m => e.exposures[m] > 0);

export interface GuidedTest {
  id: string;                 // kind:class:group, stable across retrains
  kind: 'eat' | 'skip';
  symptomClass: SymptomClass;
  group: string;
  label: string;              // the unsure food it settles most
  chance: number;             // the model's chance for it now
  tests: string[];            // every unsure food it says something about
  testLabels: string[];
  meals?: number;             // eat: times to eat it, each on its own
  days?: number;              // skip: days to go without it
  foodName?: string;          // eat: the product to eat on its own (one the person has logged)
  gain: number;               // expected information about which unsure foods are involved, in bits
  ifInvolved: number;         // eat: the higher end of the chance of a symptom after each test meal; skip: with the food
  ifNot: number;              // ...the lower end; skip: without it
}

export const GUIDED = {
  minChance: 0.1, maxChance: 0.9,  // foods worth testing
  minDiff: 0.05,                   // smallest rise in symptom chance worth testing for
  maxMeals: 8, minMeals: 3,
  skipDays: 14,
  severeHours: 8,                  // without learned timing: a severe symptom this soon after the food rules out eating it as a test
  enough: 0.7,                     // stop adding meals once a test is expected to settle this share of the question
  max: 3,
  minGain: 0.05,                   // bits; below this a test isn't worth the trouble
};

const H = (p: number) => (p <= 0 || p >= 1 ? 0 : -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p)));

function logChoose(n: number, k: number) {
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log((n - k + i) / i);
  return s;
}

/** Expected information (bits) from k meals with symptom chance r1 if involved, r0 if not. */
export function eatGain(p: number, r1: number, r0: number, k: number): number {
  let eh = 0;
  for (let s = 0; s <= k; s++) {
    const c = Math.exp(logChoose(k, s));
    const l1 = c * r1 ** s * (1 - r1) ** (k - s);
    const l0 = c * r0 ** s * (1 - r0) ** (k - s);
    const m = p * l1 + (1 - p) * l0;
    if (m > 0) eh += m * H((p * l1) / m);
  }
  return H(p) - eh;
}

/** Expected information (bits) from counting symptoms over a stretch: Poisson mean m1 if involved, m0 if not. */
export function skipGain(p: number, m1: number, m0: number): number {
  let eh = 0;
  const top = Math.ceil(Math.max(m0, m1) * 3 + 10);
  let l1 = Math.exp(-m1), l0 = Math.exp(-m0);
  for (let n = 0; n <= top; n++) {
    if (n > 0) { l1 *= m1 / n; l0 *= m0 / n; }
    const m = p * l1 + (1 - p) * l0;
    if (m > 0) eh += m * H((p * l1) / m);
  }
  return H(p) - eh;
}

/** Entropy (bits) of a distribution given as an array of probabilities. */
const Hd = (d: number[]) => d.reduce((a, p) => (p > 0 ? a - p * Math.log2(p) : a), 0);

/** Distribution of the number of symptoms in k meals, each with chance r. */
function binom(k: number, r: number): number[] {
  return Array.from({ length: k + 1 }, (_, s) => Math.exp(logChoose(k, s)) * r ** s * (1 - r) ** (k - s));
}

/**
 * Expected information about which of the unsure foods are involved, from
 * eating a meal k times: samples are grouped by which unsure foods are in,
 * and the information is the mutual information between that and the count.
 */
export function mealGain(risk: number[], pattern: string[], k: number): number {
  const byPat = new Map<string, number[][]>();
  risk.forEach((r, i) => { const l = byPat.get(pattern[i]) ?? []; l.push(binom(k, r)); byPat.set(pattern[i], l); });
  const mix = new Array(k + 1).fill(0);
  let condH = 0;
  for (const ds of byPat.values()) {
    const w = ds.length / risk.length;
    const m = new Array(k + 1).fill(0);
    for (const d of ds) d.forEach((p, s) => { m[s] += p / ds.length; });
    m.forEach((p, s) => { mix[s] += w * p; });
    condH += w * Hd(m);
  }
  return Hd(mix) - condH;
}

export function planGuidedTests(
  model: ModelState, foods: EatEvent[], reactions: ReactionEvent[], avoidGroups: string[] = [],
): GuidedTest[] {
  if (!model.ready || !model.likelihoods) return [];
  const avoid = new Set(avoidGroups);
  const days = model.readiness.days || 1;
  const out: GuidedTest[] = [];
  // products the person has logged (scanned), with their usual amounts
  const products = new Map<string, { name: string; grams: Record<string, number>; n: number }>();
  for (const e of foods) {
    if (e.quick || e.unscanned || !e.productName) continue;
    const key = e.barcode || e.productName;
    const p = products.get(key);
    if (p) p.n++; else products.set(key, { name: e.productName, grams: e.exposures, n: 1 });
  }
  for (const cl of model.likelihoods) {
    const c = cl.symptomClass;
    const post = cl.posterior;
    const severeTimes = reactions.filter(r => CLASS_OF[r.symptom] === c && r.severity === 3).map(r => r.timestamp);
    // how soon after eating a symptom of this kind can come: the person's own timing, else the general window
    const hours = model.timing?.find(t => t.symptomClass === c)?.hi ?? GUIDED.severeHours;
    const perDay = reactions.filter(r => (CLASS_OF[r.symptom] ?? 'other') === c).length / days;
    const unsure = cl.foods.filter(f => f.p >= GUIDED.minChance && f.p <= GUIDED.maxChance && !avoid.has(f.group));
    if (!unsure.length) continue;
    // foods already linked to this kind of symptom: never in a test meal
    const linked = new Set(model.suspects.filter(x => x.symptomClass === c && (x.probability ?? 0) > GUIDED.maxChance).flatMap(x => x.groups));
    for (const f of cl.foods) if (f.p > GUIDED.maxChance) linked.add(f.group);
    // severe symptoms a food could have caused: eaten in the window, with no linked food eaten then
    const severe = (g: string) => severeTimes.some(t => {
      const before = foods.filter(e => e.timestamp <= t && t - e.timestamp <= hours * 3_600_000);
      return before.some(e => has(e, g)) && !before.some(e => [...linked].some(l => l !== g && has(e, l)));
    });
    const unsafe = new Set(unsure.filter(f => severe(f.group) || membersOf(f.group)[0] !== f.group).map(f => f.group));

    // eat tests: a logged product, eaten on its own
    if (post) {
      const safe = unsure.filter(f => !unsafe.has(f.group));
      const idx = safe.map(f => post.features.map((x, j) => (x.group === f.group ? j : -1)).filter(j => j >= 0));
      const pattern = post.samples.map(smp => idx.map(js => (js.some(j => smp[1 + j] !== 0) ? '1' : '0')).join(''));
      for (const p of products.values()) {
        const groups = Object.keys(p.grams).filter(g => p.grams[g] > 0);
        if (groups.some(g => avoid.has(g) || linked.has(g) || unsafe.has(g))) continue;
        const tests = safe.filter(f => groups.includes(f.group));
        if (!tests.length) continue;
        const risk = riskSamples(post, mealFeatures(post, p.grams));
        const full = mealGain(risk, pattern, GUIDED.maxMeals);
        if (full < GUIDED.minGain) continue;
        let k = GUIDED.minMeals, gain = mealGain(risk, pattern, k);
        while (k < GUIDED.maxMeals && gain < GUIDED.enough * full) { k++; gain = mealGain(risk, pattern, k); }
        const main = [...tests].sort((a, b) => H(b.p) - H(a.p))[0];
        const r = spread(risk);
        out.push({
          id: `eat:${c}:${p.name}`, kind: 'eat', symptomClass: c, group: main.group, label: main.label,
          chance: main.p, meals: k, foodName: p.name, gain,
          tests: tests.map(f => f.group), testLabels: tests.map(f => f.label),
          ifInvolved: r.hi, ifNot: r.lo,
        });
      }
    }
    // skip tests: for foods that can't be eaten as a test, and daily totals
    for (const f of unsure) {
      if (!unsafe.has(f.group)) continue;
      const diff = f.riskWith - f.riskWithout;
      if (diff < GUIDED.minDiff) continue;
      const m0 = perDay * GUIDED.skipDays;
      const m1 = Math.max(0.05, perDay - f.mealsPerDay * diff) * GUIDED.skipDays;
      const gain = skipGain(f.p, m1, m0);
      if (gain < GUIDED.minGain) continue;
      out.push({
        id: `skip:${c}:${f.group}`, kind: 'skip', symptomClass: c, group: f.group, label: f.label, chance: f.p,
        days: GUIDED.skipDays, gain, tests: [f.group], testLabels: [f.label],
        ifInvolved: f.riskWith, ifNot: f.riskWithout,
      });
    }
  }
  // the best test for each food it would settle, most informative first
  out.sort((a, b) => b.gain - a.gain);
  const chosen: GuidedTest[] = [];
  const covered = new Set<string>();
  for (const t of out) {
    if (t.tests.every(g => covered.has(`${t.symptomClass}:${g}`))) continue;
    chosen.push(t);
    for (const g of t.tests) covered.add(`${t.symptomClass}:${g}`);
    if (chosen.length >= GUIDED.max) break;
  }
  return chosen;
}

export interface TestProgress { done: number; target: number; slips: number; finished: boolean }

/**
 * How far along a started test is. Eat: times since the start the product
 * was eaten with nothing else within the hour, at least two hours apart
 * (slips are times it was eaten with something else). Skip: whole days since the start;
 * slips are meals with the food in that time.
 */
export function testProgress(t: GuidedTest, startedAt: number, foods: EatEvent[], now = Date.now()): TestProgress {
  const since = foods.filter(e => e.timestamp >= startedAt).sort((a, b) => a.timestamp - b.timestamp);
  if (t.kind === 'skip') {
    const target = t.days ?? GUIDED.skipDays;
    const done = Math.min(target, Math.floor((now - startedAt) / 86_400_000));
    const slips = since.filter(e => has(e, t.group)).length;
    return { done, target, slips, finished: done >= target };
  }
  const target = t.meals ?? GUIDED.minMeals;
  let done = 0, slips = 0, last = -Infinity;
  for (const e of since) {
    if (e.productName !== t.foodName) continue;
    // on its own: no other product within the hour either side (more of the same is fine)
    const near = since.filter(o => o.productName !== t.foodName && Math.abs(o.timestamp - e.timestamp) <= 3_600_000);
    if (near.length) { slips++; continue; }
    if (e.timestamp - last < 2 * 3_600_000) continue;
    done++; last = e.timestamp;
  }
  return { done: Math.min(done, target), target, slips, finished: done >= target };
}
