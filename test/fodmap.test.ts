// FODMAP subgroups and leftovers: the food-name rules, the leftover groups,
// the FODMAP total, and the engine on whole-food users.
// Run: npx tsx test/fodmap.test.ts
//
// Before and after is measured by test/sim/fodmapBeforeAfter.ts; the rates
// checked here are the "after" side with fewer users, so they leave room.
// Measured against main at 7f4b270, 150 users per case, 60 days (named by
// its own group, before -> after): lactose 0 -> 92% (94% before only as
// "milk"), wheat/onion/garlic fructans 0 -> 100% (77% before also blamed
// something unrelated), excess fructose 0 -> 100%, sorbitol 0 -> 89%,
// mannitol 0 -> 99%, leftovers 0 -> 100%; milk protein 91 -> 95%, gluten
// 100 -> 99%, no trigger 1% -> 1%. With HARD=1 (reactions half the time, 40
// days, half the days checked in): lactose 0 -> 34%, fructans 0 -> 59%,
// fructose 0 -> 38%, sorbitol 0 -> 38%, mannitol 0 -> 11%, leftovers 0 -> 23%,
// gluten 69 -> 60%, milk protein 11 -> 9%, no trigger 2% -> 3%.
import { usdaNameGroups } from '../src/lib/foodGroups';
import { singleFoodGroups, type FdcFood } from '../src/lib/foodBuild';
import { trainModel, loadTotals, withLeftover, leftoverDays, fodmapPart, LOAD_KEYS } from '../src/lib/inference';
import { plausible } from '../src/lib/mechanisms';
import { simulateWholeFoods, WHOLE_BASE, type WholeScenario } from './sim/wholeFoods';
import type { EatEvent } from '../src/types';

process.env.TZ = 'UTC';
let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const has = (name: string, ...gs: string[]) => { const g = usdaNameGroups(name); return gs.every(x => g.includes(x)); };
const lacks = (name: string, ...gs: string[]) => { const g = usdaNameGroups(name); return gs.every(x => !g.includes(x)); };

// ---------- food names ----------
check('whole milk: lactose and milk', has('Milk, whole, 3.25% milkfat, with added vitamin D', 'lactose', 'milk'));
check('lactose-free milk: milk, no lactose', has('Milk, lactose free, whole', 'milk') && lacks('Milk, lactose free, whole', 'lactose'));
check('cheddar: milk, no lactose, histamine', has('Cheese, cheddar', 'milk', 'histamine') && lacks('Cheese, cheddar', 'lactose'));
check('butter: milk, no lactose', has('Butter, salted', 'milk') && lacks('Butter, salted', 'lactose'));
check('ice cream (USDA plural): lactose', has('Ice creams, vanilla', 'lactose', 'milk'));
check('wheat bread: gluten and fructans', has('Bread, whole-wheat, commercially prepared', 'gluten', 'fructans'));
check('beer: gluten, no fructans', has('Alcoholic beverage, beer, regular, all', 'gluten') && lacks('Alcoholic beverage, beer, regular, all', 'fructans'));
check('soy sauce: no fructans', lacks('Soy sauce made from soy and wheat (shoyu)', 'fructans'));
check('gluten-free bread: neither', lacks('Bread, gluten-free, white, made with tapioca starch and brown rice flour', 'gluten', 'fructans'));
check('onion and garlic: fructans', has('Onions, raw', 'fructans', 'onion') && has('Garlic, raw', 'fructans', 'garlic'));
check('apple: excess fructose and sorbitol', has('Apples, raw, gala, with skin', 'fructose', 'sorbitol', 'polyols'));
check('mango: excess fructose, no sorbitol', has('Mangos, raw', 'fructose') && lacks('Mangos, raw', 'sorbitol'));
check('peach, plum, avocado: sorbitol', has('Peaches, yellow, raw', 'sorbitol') && has('Plums, raw', 'sorbitol') && has('Avocados, raw, all commercial varieties', 'sorbitol'));
check('mushroom, cauliflower, snow peas: mannitol', has('Mushrooms, white, raw', 'mannitol') && has('Cauliflower, raw', 'mannitol') && has('Peas, edible-podded, raw', 'mannitol'));
check('banana, strawberry, orange, carrot: none of them', ['Bananas, raw', 'Strawberries, raw', 'Oranges, raw, navels', 'Carrots, raw']
  .every(n => lacks(n, 'fructose', 'sorbitol', 'mannitol', 'polyols', 'fructans', 'lactose')));
check('prickly pear, watermelon seeds: not the fruit', lacks('Prickly pears, raw', 'fructose', 'sorbitol') && lacks('Seeds, watermelon seed kernels, dried', 'fructose', 'mannitol'));
check('spinach, canned tuna: histamine', has('Spinach, raw', 'histamine') && has('Fish, tuna, canned', 'histamine'));
check('fresh salmon: no histamine', lacks('Fish, salmon, Atlantic, farmed, cooked, dry heat', 'histamine'));

// USDA's own lactose figure wins over the name
const fdc = (description: string, lactose?: number): FdcFood => ({
  fdcId: 1, description, foodNutrients: lactose === undefined ? [] : [{ nutrient: { number: '213' }, amount: lactose }],
});
check('measured lactose under 1 g: no lactose', !singleFoodGroups(fdc('Cheese, cottage, creamed, large or small curd', 0.4)).includes('lactose'));
check('measured lactose 1 g or more: lactose', singleFoodGroups(fdc('Cheese, mozzarella, whole milk', 2.2)).includes('lactose'));
check('no measurement: the name decides', singleFoodGroups(fdc('Milk, whole, 3.25% milkfat')).includes('lactose'));
check('lactose-free stays lactose-free whatever the figure', !singleFoodGroups(fdc('Milk, lactose free, whole', 0.5)).includes('lactose'));

// ---------- leftovers ----------
const H = 3600_000, D = 24 * H;
const meal = (over: Partial<EatEvent>): EatEvent => ({ barcode: 'x', productName: 'x', timestamp: 10 * D, portionGrams: 300, exposures: { gluten: 200 }, ...over });
check('cooked 6 h before: not leftovers', leftoverDays(meal({ cookedAt: 10 * D - 6 * H })) === 0);
check('cooked yesterday: 1 day', leftoverDays(meal({ cookedAt: 9 * D - 2 * H })) === 1);
{
  const one = withLeftover(meal({ cookedAt: 9 * D }));
  check('1-day leftover: leftover by grams, no histamine', one.exposures.leftover === 300 && !one.exposures.histamine);
  const two = withLeftover(meal({ cookedAt: 8 * D }));
  check('2-day leftover: histamine-rich too', two.exposures.leftover === 300 && two.exposures.histamine === 300);
  const quick = withLeftover(meal({ quick: true, portionGrams: 0, exposures: { gluten: 1 }, absent: ['histamine', 'milk'], cookedAt: 7 * D }));
  check('quick-logged old leftover: nominal 1 g, no longer "free of histamine"', quick.exposures.histamine === 1 && !quick.absent!.includes('histamine') && quick.absent!.includes('milk'));
  check('unscanned meal: unchanged', !withLeftover(meal({ unscanned: true, exposures: {}, cookedAt: 7 * D })).exposures.leftover);
}
check('leftovers: a known route to every kind of symptom', plausible('leftover', 'gi') && plausible('leftover', 'skin') && plausible('leftover', 'neuro'));

// ---------- the FODMAP total counts nested groups once ----------
{
  const eats = [
    meal({ timestamp: 0, exposures: { garlic: 5, fructans: 5 } }),
    meal({ timestamp: H, exposures: { garlic: 5 } }),       // mapped before version 6: garlic only
  ];
  const t = loadTotals(eats, new Uint8Array(2)).values[LOAD_KEYS.fodmap];
  check('garlic counts once, with or without its fructans tag', !!t && Math.abs(t[0] - 1) < 1e-9 && Math.abs(t[1] - 2) < 1e-9, t ? `${t[0]}, ${t[1]}` : 'none');
  check('a part is its main group, or its subgroups together if more', fodmapPart({ polyols: 3, sorbitol: 2, mannitol: 1 }, 'polyols') === 3
    && fodmapPart({ garlic: 2, onion: 3 }, 'fructans') === 5);
}

// ---------- an older food-list meal isn't counted as free of the new groups ----------
{
  const r = (seed: number) => { let a = seed; return () => ((a = (a * 16807) % 2147483647) / 2147483647); };
  const rnd = r(7);
  const eats: EatEvent[] = []; const reactions = [];
  for (let d = 0; d < 40; d++) for (const h of [8, 13, 19]) {
    const lact = rnd() < 0.35;
    const t = d * D + h * H;
    // half the meals logged from the food list before version 6 (no mv): milk without a lactose tag
    const old = rnd() < 0.5;
    const exposures: Record<string, number> = lact ? (old ? { milk: 200 } : { milk: 200, lactose: 200 }) : { gluten: 80 };
    eats.push({ barcode: `usda:${lact ? 1 : 2}`, productName: 'f', timestamp: t, portionGrams: 200, exposures,
      food: { source: 'usda', id: lact ? '1' : '2', amount: 1, unit: 'cup', groups: Object.fromEntries(Object.keys(exposures).map(g => [g, 1])), ...(old ? {} : { mv: 6 }) } });
    if (lact && rnd() < 0.8) reactions.push({ timestamp: t + 2 * H, symptom: 'bloating' as const, severity: 2 as const });
  }
  const m = trainModel(eats, reactions, [], [], { likelihoods: false });
  check('older milk meals: lactose still found (they are unknown, not lactose-free)', m.suspects.some(s => s.groups.includes('lactose') || s.groups.includes('milk')),
    m.suspects.map(s => s.groups.join('+')).join(', '));
}

// ---------- the engine on whole-food users ----------
function rate(sc: Partial<WholeScenario>, name: string[], n = 40) {
  const s = { ...WHOLE_BASE, ...sc } as WholeScenario;
  let ready = 0, found = 0, any = 0;
  for (let k = 1; k <= n; k++) {
    const { eats, reactions, checkins } = simulateWholeFoods(k * 7919, s, usdaNameGroups);
    const m = trainModel(eats, reactions, checkins, [], { likelihoods: false });
    if (!m.ready) continue;
    ready++;
    if (m.suspects.length) any++;
    if (m.suspects.some(x => x.groups.some(g => name.includes(g)))) found++;
  }
  return { found: found / Math.max(1, ready), any: any / Math.max(1, ready) };
}
const pct = (x: number) => `${Math.round(x * 100)}%`;
{
  const r = rate({}, []);
  check('whole foods, no trigger: users with any suspect < 8%', r.any < 0.08, pct(r.any));
}
for (const [label, sc, name] of [
  ['lactose found by name', { trigger: 'lactose', thresh: 100 }, ['lactose']],
  ['wheat, onion and garlic fructans found by name', { trigger: 'fructans', thresh: 1 }, ['fructans']],
  ['excess fructose (apple, pear, mango) found', { trigger: 'fructose', thresh: 100 }, ['fructose']],
  ['sorbitol found by name', { trigger: 'sorbitol', thresh: 40 }, ['sorbitol']],
  ['mannitol found by name', { trigger: 'mannitol', thresh: 50 }, ['mannitol']],
  ['leftovers cooked 2+ days before (headaches) found', { trigger: 'leftover', thresh: 2, sym: 'headache' }, ['leftover', 'histamine', 'load:histamine']],
  ['milk protein (hives) still found as milk', { trigger: 'milk_protein', thresh: 1, sym: 'hives' }, ['milk']],
  ['gluten still found as gluten', { trigger: 'gluten', thresh: 1 }, ['gluten']],
] as [string, Partial<WholeScenario>, string[]][]) {
  const r = rate(sc, name);
  check(`${label}: ≥ 70%`, r.found >= 0.7, pct(r.found));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll FODMAP checks passed.');
if (failures) process.exit(1);
