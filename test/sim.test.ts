// Rate tests: run the engine on many simulated users and check how often it
// flags something false, and how often it finds a planted trigger.
// Run: npx tsx test/sim.test.ts
//
// Users are deterministic (seeded), so these numbers don't change between
// runs. The figures in comments were measured with 200 users per scenario.
// The engine's chance check allows a 5% family-wise error by design, so a
// no-trigger rate between 3% and 5% is the test working as intended.
import { trainModel, scoreProduct } from '../src/lib/inference';
import { simulate, BASE, CATALOG, type Scenario } from './sim/simulate';
import type { Product } from '../src/types';

const N = 200;
// These checks are about which suspects are named; the all-foods model's
// chances are checked in calibration.test.ts.
const NO_MODEL = { likelihoods: false };
// Day boundaries are local time; pin the zone so results match on every machine.
process.env.TZ = 'UTC';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

const products: { grams: Record<string, number>; p: Product }[] = CATALOG.map(c => ({
  grams: c,
  p: {
    barcode: 'p', name: 'p', allergenTags: [], nutriments: {}, fetchedAt: 0, source: 'manual',
    ingredients: Object.entries(c).map(([g, grams], i) => ({
      id: g, text: g, rank: i, massFrac: grams / 100, groups: [g], estimateSource: 'rank-model' as const })),
  },
}));

interface Rates { ready: number; found: number; falseUser: number; highOnTrigger: number; highOnClean: number }

function run(s: Scenario): Rates {
  let ready = 0, found = 0, falseUser = 0, hiT = 0, nT = 0, hiC = 0, nC = 0;
  for (let k = 1; k <= N; k++) {
    const { eats, reactions, checkins } = simulate(k * 7919, s);
    const m = trainModel(eats, reactions, checkins, [], NO_MODEL);
    if (!m.ready) continue;
    ready++;
    if (s.trigger && m.suspects.some(x => x.groups.includes(s.trigger!))) found++;
    if (m.suspects.some(x => !s.trigger || !x.groups.includes(s.trigger))) falseUser++;
    for (const { grams, p } of products) {
      const v = scoreProduct(m, p, 100).verdict;
      const g = s.trigger ? grams[s.trigger] ?? 0 : 0;
      if (s.trigger && g >= s.thresh) { nT++; if (v === 'high') hiT++; }
      else if (g === 0) { nC++; if (v === 'high') hiC++; }
    }
  }
  return {
    ready: ready / N, found: found / Math.max(ready, 1), falseUser: falseUser / Math.max(ready, 1),
    highOnTrigger: hiT / Math.max(nT, 1), highOnClean: hiC / Math.max(nC, 1),
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

// ---------- no trigger at all: how often is something flagged? ----------
{
  const r = run({ ...BASE, bgPerDay: 0.3 });                         // measured 3.5%
  check('no trigger, 30 days: users with any suspect < 5%', r.falseUser < 0.05, pct(r.falseUser));
  check('no trigger, 30 days: "high" on scans < 1%', r.highOnClean < 0.01, pct(r.highOnClean));
}
{
  // 90 days allows more day-shifts, so the check's error rate sits closer to its 5% design level
  const r = run({ ...BASE, bgPerDay: 0.3, days: 90 });               // measured 5.5% (design level 4.4% with 90 shifts)
  check('no trigger, 90 days: users with any suspect < 8%', r.falseUser < 0.08, pct(r.falseUser));
}
{
  const r = run({ ...BASE, bgPerDay: 0.3, reactSym: 'headache' });
  check('no trigger, headaches: users with any suspect < 5%', r.falseUser < 0.05, pct(r.falseUser));
}
{
  // stomach bugs: 2-4 days in a row of symptoms, unrelated to food
  const r = run({ ...BASE, bgPerDay: 0.1, illnessPerDay: 0.05, days: 60 });
  check('no trigger, illness streaks: users with any suspect < 8%', r.falseUser < 0.08, pct(r.falseUser));
}
{
  const r = run({ ...BASE, bgPerDay: 0.3, reactionLogProb: 0.7, checkinProb: 0.7, days: 60 });
  check('no trigger, 70% of symptoms logged, 70% check-ins: any suspect < 8%', r.falseUser < 0.08, pct(r.falseUser));
}

// ---------- planted trigger: is it found, and are innocents left alone? ----------
{
  const r = run({ ...BASE, trigger: 'milk' });                       // measured 100% / 4.0%
  check('milk, 30 days: found in ≥ 95% of users', r.found >= 0.95, pct(r.found));
  check('milk, 30 days: users with another suspect ≤ 8%', r.falseUser <= 0.08, pct(r.falseUser));
  check('milk, 30 days: "high" on milk products ≥ 90%', r.highOnTrigger >= 0.9, pct(r.highOnTrigger));
  check('milk, 30 days: "high" on milk-free products < 3%', r.highOnClean < 0.03, pct(r.highOnClean));
}
{
  const r = run({ ...BASE, trigger: 'milk', mealsPerDay: 1, bgPerDay: 0.06 });
  check('milk, 1 meal a day: found in ≥ 85%', r.found >= 0.85, pct(r.found));
}
{
  // only large amounts cause symptoms: the "larger amounts" feature should pick it up
  const r = run({ ...BASE, trigger: 'milk', thresh: 20 });
  check('milk ≥ 20 g only: found in ≥ 85%', r.found >= 0.85, pct(r.found));
  check('milk ≥ 20 g only: users with another suspect ≤ 15%', r.falseUser <= 0.15, pct(r.falseUser));
}
{
  const r = run({ ...BASE, trigger: 'milk', scanProb: 0.7, logUnscanned: true });
  check('milk, 30% of meals unscanned but logged: found in ≥ 90%', r.found >= 0.9, pct(r.found));
}
{
  const r = run({ ...BASE, trigger: 'milk', reactionLogProb: 0.7, checkinProb: 0.7, days: 60 });
  check('milk, 70% of symptoms logged, 70% check-ins, 60 days: found in ≥ 90%', r.found >= 0.9, pct(r.found));
}
{
  // 40% of meals logged by picking ingredients: the main ones only, or all of them
  for (const logQuick of ['main', 'all'] as const) {
    const r = run({ ...BASE, trigger: 'milk', scanProb: 0.6, logQuick });
    check(`milk, 40% of meals quick-logged (${logQuick}): found in ≥ 90%`, r.found >= 0.9, pct(r.found));
    check(`milk, 40% of meals quick-logged (${logQuick}): users with another suspect ≤ 8%`, r.falseUser <= 0.08, pct(r.falseUser));
  }
  const r = run({ ...BASE, bgPerDay: 0.3, scanProb: 0.6, logQuick: 'main' });
  check('no trigger, 40% quick-logged: users with any suspect < 5%', r.falseUser < 0.05, pct(r.falseUser));
}
{
  // a trace additive that always comes with other groups in this food catalog
  const r = run({ ...BASE, trigger: 'carrageenan', thresh: 0.05 });
  check('carrageenan (trace, co-occurring): found, alone or in a set, in ≥ 90%', r.found >= 0.9, pct(r.found));
}
{
  const r = run({ ...BASE, trigger: 'gluten' });
  check('gluten, 30 days: found in ≥ 90%', r.found >= 0.9, pct(r.found));
}

// ---------- a total built up across meals ----------
{
  // Hives once the histamine eaten over 12 hours reaches 35 g. Deli meat
  // (40 g) gets there alone; cheese (30 g) only with more. The engine that
  // judged each food alone found histamine in 15% at 60 days and flagged
  // something else in 60% (mostly nitrites, i.e. the deli meat itself).
  // Measured with totals: 36% / 44.5%.
  let ready = 0, found = 0;
  for (let k = 1; k <= N; k++) {
    const { eats, reactions, checkins } = simulate(k * 7919, { ...BASE, reactSym: 'hives', days: 60,
      load: { group: 'histamine', thresh: 35, hours: 12 } });
    const m = trainModel(eats, reactions, checkins, [], NO_MODEL);
    if (!m.ready) continue;
    ready++;
    if (m.suspects.some(x => x.groups.includes('load:histamine') || x.groups.includes('histamine'))) found++;
  }
  check('histamine total over 12 h, 60 days: found in ≥ 30%', found / Math.max(ready, 1) >= 0.3, pct(found / Math.max(ready, 1)));
}

// ---------- foods eaten in the same sitting, scanned separately ----------
{
  // a granola bar (oats, tree nuts) eaten with most yogurts, five minutes apart,
  // used to pick up the yogurt's symptoms and come out as a second suspect
  // (measured before the same-sitting rule: 27% at 30 days, 62% at 60 days)
  const companion = { with: 2, add: 9, p: 0.8 };
  for (const days of [30, 60]) {
    let ready = 0, granola = 0, other = 0, suggested = 0;
    for (let k = 1; k <= N; k++) {
      const { eats, reactions, checkins } = simulate(k * 7919, { ...BASE, trigger: 'milk', days, companion });
      const m = trainModel(eats, reactions, checkins, [], NO_MODEL);
      if (!m.ready) continue;
      ready++;
      const o = m.suspects.filter(x => !x.groups.includes('milk'));
      if (o.length) other++;
      if (o.some(x => x.groups.includes('oats') || x.groups.includes('tree_nut'))) granola++;
      if (m.tests.some(t => t.kind === 'apart' && t.barcode === 'c9')) suggested++;
    }
    const d = Math.max(ready, 1);
    check(`yogurt + granola, ${days} days: granola flagged ≤ 2%`, granola / d <= 0.02, pct(granola / d));
    check(`yogurt + granola, ${days} days: users with another suspect ≤ 15%`, other / d <= 0.15, pct(other / d));
    // at 30 days some users have eaten them together fewer than 3 times (measured 87.5% / 100%)
    const want = days === 30 ? 0.8 : 0.9;
    check(`yogurt + granola, ${days} days: "eat the granola bar apart" suggested ≥ ${want * 100}%`, suggested / d >= want, pct(suggested / d));
  }
}

// ---------- sensitivities the user names in advance ----------
function runChecks(s: Scenario, named: string[]) {
  let ready = 0;
  const sup: Record<string, number> = {}, unl: Record<string, number> = {};
  for (let k = 1; k <= N; k++) {
    const { eats, reactions, checkins } = simulate(k * 7919, s);
    const m = trainModel(eats, reactions, checkins, named, NO_MODEL);
    if (!m.ready) continue;
    ready++;
    for (const c of m.checks) {
      if (c.verdict === 'supported') sup[c.group] = (sup[c.group] ?? 0) + 1;
      if (c.verdict === 'unlikely') unl[c.group] = (unl[c.group] ?? 0) + 1;
    }
  }
  const d = Math.max(ready, 1);
  return { supported: (g: string) => (sup[g] ?? 0) / d, unlikely: (g: string) => (unl[g] ?? 0) / d };
}
{
  const r = runChecks({ ...BASE, bgPerDay: 0.3 }, ['milk', 'gluten']);
  check('no trigger, named milk + gluten: "supported" for either < 5%',
    r.supported('milk') + r.supported('gluten') < 0.05, `${pct(r.supported('milk'))} + ${pct(r.supported('gluten'))}`);
}
{
  const r = runChecks({ ...BASE, bgPerDay: 0.3, days: 90 }, ['milk']);
  check('no trigger, named milk, 90 days: "supported" < 6%', r.supported('milk') < 0.06, pct(r.supported('milk')));
  console.log(`      (named milk, no trigger, 90 days: "no sign in your logs" for ${pct(r.unlikely('milk'))})`);
}
{
  const r = runChecks({ ...BASE, trigger: 'milk' }, ['milk', 'gluten']);
  check('milk trigger, named milk: supported in ≥ 90%', r.supported('milk') >= 0.9, pct(r.supported('milk')));
  check('milk trigger, named gluten (eaten with milk): supported ≤ 8%', r.supported('gluten') <= 0.08, pct(r.supported('gluten')));
  check('milk trigger, named milk: never "no sign"', r.unlikely('milk') === 0, pct(r.unlikely('milk')));
}

console.log(failures === 0 ? '\nALL SIMULATION CHECKS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
