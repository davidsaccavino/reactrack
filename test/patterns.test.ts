// Tests for meal patterns: the engine's calorie and macro features
// (src/lib/inference.ts), the meals it trains on (engineMeals in
// src/lib/nutrition.ts) and the words for a pattern (src/lib/mealPatterns.ts).
// Run: npx tsx test/patterns.test.ts
process.env.TZ = 'America/New_York';
import { trainModel, toSittings, mealPatternAmounts, MEAL_KEYS } from '../src/lib/inference';
import { engineMeals } from '../src/lib/nutrition';
import { patternName } from '../src/lib/mealPatterns';
import { simulateMeals, MEAL_BASE } from './sim/meals';
import { simulate, BASE } from './sim/simulate';
import type { EatEvent, Product, Suspect } from '../src/types';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

// ---------- the plan's test: meals over 40 g of fat bring on reflux ----------
// Cheese (milk, histamine, phosphates) is in many of the big, fatty meals;
// without meal patterns it gets blamed. 20 versions.
{
  let found = 0, cheese = 0, both = 0, other = 0;
  const CHEESE = ['milk', 'histamine', 'phosphates'];
  for (let v = 0; v < 20; v++) {
    const sim = simulateMeals(1000 + v, MEAL_BASE);
    const m = trainModel(sim.eats, sim.reactions, sim.checkins, [], { likelihoods: false });
    const pat = (m.patterns ?? []).some(p => p.groups.includes(MEAL_KEYS.fat) || p.groups.includes(MEAL_KEYS.kcal));
    const blamed = m.suspects.some(s => s.groups.some(g => CHEESE.includes(g)));
    found += +pat; cheese += +blamed; both += +(pat && !blamed); other += +(m.suspects.length > 0);
  }
  check('high-fat meals found and cheese not blamed in at least 18 of 20', both >= 18, `${both}/20 (pattern ${found}, cheese blamed ${cheese})`);
  check('few other foods blamed', other <= 6, `${other}/20 versions with a food suspect`);
}

// ---------- no patterns without calories ----------
{
  const sim = simulateMeals(1000, MEAL_BASE);
  const bare = sim.eats.map(({ nutrition: _n, ...e }) => e as EatEvent);
  const m = trainModel(bare, sim.reactions, sim.checkins, [], { likelihoods: false });
  check('no calories logged: no meal patterns at all', m.patterns === undefined);
}

// ---------- a food trigger stays a food ----------
// Milk planted as the trigger, with calories on every meal: milk is still
// found, and no meal pattern takes its place.
{
  let milk = 0, pats = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const sim = simulate(seed, { ...BASE, trigger: 'milk', thresh: 5, days: 40, checkinProb: 0.9 });
    const eats = sim.eats.map(e => ({ ...e, nutrition: { kcal: 200 + 10 * Object.keys(e.exposures).length, fat: (e.exposures.seed_oils ?? 0) + 3, fiber: 2, sugars: e.exposures.fructose ?? 0 } }));
    const m = trainModel(eats, sim.reactions, sim.checkins, [], { likelihoods: false });
    milk += +m.suspects.some(s => s.groups.includes('milk'));
    pats += +!!m.patterns?.length;
  }
  check('milk still found with calories on every meal', milk >= 9, `${milk}/10`);
  check('no meal pattern in place of milk', pats <= 1, `${pats}/10`);
}

// ---------- amounts and sittings ----------
{
  const a = mealPatternAmounts({ kcal: 500, fat: 30, sugars: 4 });
  check('meal amounts by key', a[MEAL_KEYS.kcal] === 500 && a[MEAL_KEYS.fat] === 30 && a[MEAL_KEYS.sugars] === 4 && a[MEAL_KEYS.fiber] === undefined);
  const e = (t: number, nut?: Record<string, number>): EatEvent => ({ barcode: 'x', productName: 'x', timestamp: t, portionGrams: 50, exposures: {}, ...(nut ? { nut } : {}) });
  const [s1] = toSittings([e(0, { [MEAL_KEYS.fat]: 10, [MEAL_KEYS.kcal]: 200 }), e(60_000, { [MEAL_KEYS.fat]: 5 })]);
  check('a sitting adds up what every food gives', s1.nut?.[MEAL_KEYS.fat] === 15 && s1.nut?.[MEAL_KEYS.kcal] === undefined, JSON.stringify(s1.nut));
  const [s2] = toSittings([e(0, { [MEAL_KEYS.fat]: 10 }), e(60_000)]);
  check('a sitting with a food of unknown calories has none', s2.nut === undefined);
}

// ---------- the meals the engine trains on ----------
{
  const product = { barcode: 'p1', name: 'Cheese', nutriments: { energyKcal100g: 400, fat100g: 33, protein100g: 25, carbs100g: 1 } } as Product;
  const scanned: EatEvent = { barcode: 'p1', productName: 'Cheese', timestamp: 0, portionGrams: 50, exposures: { milk: 50 } };
  const food: EatEvent = { barcode: 'usda:1', productName: 'Rice', timestamp: 1, portionGrams: 150, exposures: {}, nutrition: { kcal: 195, fat: 0.4 },
    food: { source: 'usda', id: '1', amount: 150, unit: 'g', groups: {} } };
  const quickAdd: EatEvent = { barcode: '', productName: 'Quick add', timestamp: 2, portionGrams: 0, exposures: {}, unscanned: true, nutrition: { kcal: 300 } };
  const products = new Map([['p1', product]]);
  const on = engineMeals([scanned, food, quickAdd], products, true);
  check('nutrition on: scanned meals get their label calories', on[0].nutrition?.kcal === 200 && on[0].nutrition?.fat === 16.5);
  check('nutrition on: other meals as they are', on[1] === food && on[2] === quickAdd);
  const off = engineMeals([scanned, food, quickAdd], products, false);
  check('nutrition off: the engine sees no calories', off[0].nutrition === undefined && off[1].nutrition === undefined && off[2] === quickAdd);
}

// ---------- words ----------
{
  const s = (groups: string[], minGrams: Record<string, number>) => ({ groups, minGrams } as unknown as Suspect);
  check('fat pattern', patternName(s([MEAL_KEYS.fat], { [MEAL_KEYS.fat]: 41.2 })) === 'Meals with about 41 g of fat or more');
  check('calorie pattern', patternName(s([MEAL_KEYS.kcal], { [MEAL_KEYS.kcal]: 880 })) === 'Meals of about 880 kcal or more');
  check('calories hidden', patternName(s([MEAL_KEYS.kcal], { [MEAL_KEYS.kcal]: 880 }), true) === 'Larger meals than you usually have');
  const both = patternName(s(['milk', MEAL_KEYS.fat], { [MEAL_KEYS.fat]: 40 }));
  check('a pattern eaten with a food: the pattern first', both.startsWith('Meals with about 40 g of fat or more, or ') && both.length > 42, both);
  check('no diagnosis words', !/reflux disease|gerd|intoleran|allerg/i.test(patternName(s([MEAL_KEYS.fat], { [MEAL_KEYS.fat]: 40 }))));
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
