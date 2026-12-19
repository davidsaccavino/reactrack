// Tests for generic foods from USDA FoodData Central: trigger groups by name
// (src/lib/foodGroups.ts), building the bundled file (src/lib/foodBuild.ts),
// search, amounts and meal entries (src/lib/foods.ts), and saved meals in
// backups (src/db.ts).
// Run: npx tsx test/foods.test.ts
import { usdaNameGroups, groupFractions } from '../src/lib/foodGroups';
import { buildFoodFile, datasetFromJson, portionsOf, splitLeadingAmount, nutrientsOf, type FdcFood } from '../src/lib/foodBuild';
import {
  amountText, buildIndex, decodeFoods, defaultAmount, fmtAmount, foodMeal, gramsFor, measures, parseAmount,
  personalBoost, pluralUnit, recipeItem, recipeMeal, recipeTotals, searchFoods, OZ, type GenericFood,
  foodExposures, roughGroups, roughOf, upgradeFoodMeal,
} from '../src/lib/foods';
import { mealNutrients } from '../src/lib/nutrition';
import { parseBundle } from '../src/db';
import { trainModel, dayKey } from '../src/lib/inference';
import { MAPPING_VERSION } from '../src/lib/triggers';
import { BASE, simulate, mulberry } from './sim/simulate';
import type { EatEvent, Recipe } from '../src/types';

process.env.TZ = 'America/New_York';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const has = (name: string, g: string) => usdaNameGroups(name).includes(g);

// ---------- trigger groups from USDA names ----------
{
  check('"Milk, whole" maps to milk', has('Milk, whole, 3.25% milkfat, with added vitamin D', 'milk'));
  check('white bread maps to gluten', has('Bread, white, commercially prepared', 'gluten'));
  check('spaghetti maps to gluten', has('Pasta, cooked, enriched, spaghetti', 'gluten') || has('Spaghetti, cooked', 'gluten'));
  check('rice crackers are not gluten', !has('Crackers, rice', 'gluten') && !has('Rice crackers', 'gluten'));
  check('rice noodles are not gluten', !has('Rice noodles, cooked', 'gluten'));
  check('corn tortilla is not gluten', !has('Tortilla, corn', 'gluten') && !has('Corn tortilla', 'gluten'));
  check('gluten-free bread is not gluten', !has('Bread, gluten-free, white', 'gluten'));
  check('cheddar maps to milk', has('Cheese, cheddar', 'milk'));
  check('almond milk is not milk', !has('Almond milk, unsweetened', 'milk'), usdaNameGroups('Almond milk, unsweetened').join(','));
  check('almond milk is a tree nut', has('Almond milk, unsweetened', 'tree_nut') || has('Almond milk, unsweetened', 'almond'),
    usdaNameGroups('Almond milk, unsweetened').join(','));
  check('soy cheese is not milk', !has('Soy cheese', 'milk'));
  check('peanut butter is peanut, not milk', has('Peanut butter, smooth style, with salt', 'peanut') && !has('Peanut butter, smooth style, with salt', 'milk'),
    usdaNameGroups('Peanut butter, smooth style, with salt').join(','));
  check('coffee has caffeine', has('Coffee, brewed', 'caffeine'));
  check('decaf coffee has no caffeine', !has('Coffee, decaffeinated, brewed', 'caffeine'));
  check('herbal tea has no caffeine', !has('Tea, herbal, brewed', 'caffeine'));
  check('beer has alcohol and gluten', has('Beer, regular', 'alcohol') && has('Beer, regular', 'gluten'));
  check('root beer has neither', !has('Root beer', 'alcohol') && !has('Root beer', 'gluten'));
  check('ginger ale has no alcohol', !has('Ginger ale', 'alcohol'));
  check('mayonnaise maps to egg', has('Mayonnaise, regular', 'egg'));
  // "orange" as a colour is not the fruit
  check('orange-fleshed sweet potato is not citrus', !has('Sweet potatoes, orange flesh, without skin, raw', 'citrus'));
  check('orange bell pepper is not citrus', !has('Peppers, bell, orange, raw', 'citrus'));
  check('orange roughy is fish, not citrus', !has('Fish, roughy, orange, raw', 'citrus') && has('Fish, roughy, orange, raw', 'fish'));
  check('orange juice and marmalade are citrus', has('Orange juice, raw', 'citrus') && has('Marmalade, orange', 'citrus'));
  check('a meat "roll" is not bread', !has('Chicken breast, roll, oven-roasted', 'gluten') && has('Rolls, dinner, plain', 'gluten'));
  check('plain apple maps to nothing', usdaNameGroups('Apples, raw, with skin').every(g => g !== 'gluten' && g !== 'milk' && g !== 'egg'));

  const f = groupFractions([{ grams: 60, groups: ['gluten'] }, { grams: 20, groups: ['milk'] }, { grams: 120, groups: [] }]);
  check('dish shares by grams', f.gluten === 0.3 && f.milk === 0.1, JSON.stringify(f));
  check('a dish inside a dish brings its own shares', groupFractions([{ grams: 50, groups: { egg: 0.9, soy: 0.1 } }, { grams: 50, groups: ['gluten'] }]).soy === 0.05);
  check('a pinch still counts', groupFractions([{ grams: 0.1, groups: ['milk'] }, { grams: 999, groups: [] }]).milk === 0.001);
}

// ---------- building the file from FDC JSON ----------
const nut = (number: string, amount: number, unitName = 'G') => ({ nutrient: { number, unitName }, amount });
const sr: FdcFood[] = [
  { fdcId: 1, ndbNumber: 1077, description: 'Milk, whole, 3.25% milkfat, with added vitamin D',
    foodNutrients: [nut('208', 61, 'KCAL'), nut('268', 255, 'kJ'), nut('203', 3.15), nut('204', 3.25), nut('205', 4.8), nut('269', 5.05)],
    foodPortions: [{ amount: 1, gramWeight: 244, modifier: 'cup', measureUnit: { name: 'undetermined' }, sequenceNumber: 1 },
      { amount: 1, gramWeight: 30.5, modifier: 'fl oz', measureUnit: { name: 'undetermined' }, sequenceNumber: 2 }] },
  { fdcId: 2, ndbNumber: 18350, description: 'Rolls, hamburger or hotdog, plain',
    foodNutrients: [nut('208', 279, 'KCAL'), nut('203', 9.5), nut('204', 3.8), nut('205', 50.1)],
    foodPortions: [{ amount: 1, gramWeight: 44, modifier: 'roll', measureUnit: { name: 'undetermined' } }] },
  { fdcId: 3, ndbNumber: 1001, description: 'Cheese, pasteurized process, American',
    foodNutrients: [nut('208', 366, 'KCAL'), nut('203', 18), nut('204', 31), nut('205', 1.6)], foodPortions: [] },
  { fdcId: 4, ndbNumber: 23557, description: 'Beef, ground, 80% lean meat / 20% fat, patty, cooked, broiled',
    foodNutrients: [nut('208', 254, 'KCAL'), nut('203', 25.8), nut('204', 16.4), nut('205', 0)], foodPortions: [] },
];
const survey: FdcFood[] = [
  { fdcId: 10, foodCode: 27510210, description: 'Cheeseburger, plain, on bun',
    foodNutrients: [nut('208', 270, 'KCAL'), nut('203', 15), nut('204', 13), nut('205', 22)],
    foodPortions: [{ portionDescription: '1 cheeseburger', gramWeight: 130, sequenceNumber: 1 },
      { portionDescription: 'Quantity not specified', gramWeight: 130, sequenceNumber: 2 }],
    inputFoods: [
      { ingredientCode: 18350, ingredientDescription: 'Rolls, hamburger or hotdog, plain', ingredientWeight: 44 },
      { ingredientCode: 23557, ingredientDescription: 'Beef, ground, patty, cooked', ingredientWeight: 70 },
      { ingredientCode: 1001, ingredientDescription: 'Cheese, pasteurized process, American', ingredientWeight: 16 },
    ] },
  { fdcId: 11, foodCode: 11111000, description: 'Milk, whole',
    foodNutrients: [nut('208', 61, 'KCAL')],
    foodPortions: [{ portionDescription: '1 cup', gramWeight: 244 }, { portionDescription: '1-1/2 cups', gramWeight: 366 }],
    inputFoods: [{ ingredientCode: 1077, ingredientDescription: 'Milk, whole, 3.25% milkfat', ingredientWeight: 100 }] },
  { fdcId: 13, foodCode: 32105000, description: 'Egg omelet or scrambled egg, fat added',
    inputFoods: [{ ingredientCode: 1123, ingredientDescription: 'Egg, whole, raw, fresh', ingredientWeight: 90 },
      { ingredientCode: 4044, ingredientDescription: 'Oil, soybean, salad or cooking', ingredientWeight: 10 }] },
  { fdcId: 14, foodCode: 32202000, description: 'Egg sandwich on white bread',
    inputFoods: [{ ingredientCode: 32105000, ingredientDescription: 'Egg omelet or scrambled egg, fat added', ingredientWeight: 50 },
      { ingredientCode: 51101010, ingredientDescription: 'Bread, white', ingredientWeight: 50 }] },
  { fdcId: 12, foodCode: 58106210, description: 'Pizza, cheese, NFS',
    foodNutrients: [nut('208', 266, 'KCAL')],
    inputFoods: [{ ingredientCode: 99, ingredientDescription: 'Wheat flour, white' }, { ingredientCode: 1001, ingredientDescription: 'Cheese' }] },
];
{
  check('portion "1-1/2 cups"', JSON.stringify(splitLeadingAmount('1-1/2 cups')) === JSON.stringify({ amount: 1.5, rest: 'cups' }));
  check('portion "1/2 cup"', splitLeadingAmount('1/2 cup').amount === 0.5);
  check('"2% milk" is not an amount', splitLeadingAmount('2% milk').amount === 1);
  const milkPortions = portionsOf(sr[0], 'sr');
  check('SR portions per unit', milkPortions[0][0] === 'cup' && milkPortions[0][1] === 244, JSON.stringify(milkPortions));
  check('survey portions are scaled to one unit', JSON.stringify(portionsOf(survey[1], 'survey')) === JSON.stringify([['cup', 244]]), JSON.stringify(portionsOf(survey[1], 'survey')));
  check('"Quantity not specified" reads as usual serving', portionsOf(survey[0], 'survey').some(([u]) => u === 'usual serving'));
  check('energy in kJ is skipped', nutrientsOf(sr[0])[0] === 61);

  check('reads FDC files by kind', datasetFromJson({ SRLegacyFoods: sr }, 'sr').kind === 'sr'
    && datasetFromJson({ SurveyFoods: survey }, 'fndds').kind === 'survey');
  let threw = false;
  try { datasetFromJson({ Foo: [] }, 'x'); } catch { threw = true; }
  check('rejects other JSON', threw);

  const { file, check: dc } = buildFoodFile([datasetFromJson({ SRLegacyFoods: sr }, 'sr'), datasetFromJson({ SurveyFoods: survey }, 'fndds')], '2026-12-18');
  check('file keeps the mapping version', file.mappingVersion === MAPPING_VERSION);
  const foods = decodeFoods(JSON.parse(JSON.stringify(file)));
  const burger = foods.find(f => f.id === '10')!;
  check('cheeseburger maps to gluten and milk', burger.groups.gluten > 0 && burger.groups.milk > 0, JSON.stringify(burger.groups));
  check('cheeseburger shares come from ingredient grams', Math.abs(burger.groups.gluten - 44 / 130) < 0.002 && Math.abs(burger.groups.milk - 16 / 130) < 0.002, JSON.stringify(burger.groups));
  check('survey milk maps to milk', foods.find(f => f.id === '11')!.groups.milk === 1);
  const pizza = foods.find(f => f.id === '12')!;
  check('unweighted dish: groups kept as whole food', pizza.groups.gluten === 1 && pizza.groups.milk === 1, JSON.stringify(pizza.groups));
  const eggSandwich = foods.find(f => f.id === '14')!;
  check('egg sandwich: oil counted at its share of the egg, not the whole egg', eggSandwich.groups.egg === 0.45 && eggSandwich.groups.gluten === 0.5 && eggSandwich.groups.soy === 0.05, JSON.stringify(eggSandwich.groups));
  check('dish weight check counted', dc.dishes === 5 && dc.allWeighted === 4 && dc.noneWeighted === 1 && dc.examples.length >= 1, JSON.stringify({ ...dc, examples: dc.examples.length }));
  check('nutrients per 100 g decoded', foods.find(f => f.id === '1')!.per100.kcal === 61 && Math.abs(foods.find(f => f.id === '1')!.per100.sugars! - 5.05) < 0.06);
}

// ---------- search ----------
const food = (id: string, name: string, extra: Partial<GenericFood> = {}): GenericFood =>
  ({ id, name, source: 'sr', per100: { kcal: 100, protein: 5, fat: 2, carbs: 15 }, portions: [], groups: {}, ...extra });
{
  const foods = [
    food('1', 'Bananas, raw', { source: 'foundation', portions: [{ unit: 'medium (7" to 7-7/8" long)', grams: 118 }] }),
    food('2', 'Banana bread, prepared from recipe, made with margarine'),
    food('3', 'Babyfood, fruit, bananas and tapioca, strained'),
    food('4', 'Chicken, broilers or fryers, breast, meat only, cooked, roasted'),
    food('5', 'Egg, whole, raw, fresh'),
    food('6', 'Eggs, scrambled'),
    food('7', 'Catsup'),
    food('8', 'Potatoes, french fried, frozen, oven-heated'),
    food('9', 'Bread, white, commercially prepared (includes soft bread crumbs)'),
    food('10', 'Egg sandwich on white bread'),
    food('11', 'Rice milk'),
    food('12', 'Rice, white, long-grain, regular, enriched, cooked'),
  ];
  const ix = buildIndex(foods);
  const top = (q: string) => searchFoods(ix, q)[0]?.food.id;
  check('"banana" finds raw bananas first', top('banana') === '1', searchFoods(ix, 'banana').map(h => h.food.name).join(' | '));
  check('"bananas" (plural) works', top('bananas') === '1');
  check('prefix while typing: "chick bre"', top('chick bre') === '4');
  check('"eggs" finds eggs', ['5', '6'].includes(top('eggs') ?? ''));
  check('"white bread" finds bread before sandwiches', top('white bread') === '9', searchFoods(ix, 'white bread').map(h => h.food.name).join(' | '));
  check('"rice" finds rice before rice milk', top('rice') === '12', searchFoods(ix, 'rice').map(h => h.food.name).join(' | '));
  check('every word must match', searchFoods(ix, 'banana chicken').length === 0);
  check('synonym: ketchup -> catsup', top('ketchup') === '7');
  check('synonym: fries -> french fried', top('fries') === '8');
  const eats = [foodMeal(foods[1], 1, 'g', Date.now() - 86_400_000)];
  check('your own food ranks first', searchFoods(ix, 'banana', personalBoost(eats))[0].food.id === '2');

  // speed: 10,000 foods, every keystroke of several queries
  const r = mulberry(7);
  const words = ['chicken', 'beef', 'pork', 'rice', 'bread', 'milk', 'cheese', 'apple', 'banana', 'yogurt', 'pasta', 'salad', 'soup',
    'raw', 'cooked', 'fried', 'baked', 'boiled', 'frozen', 'canned', 'whole', 'skim', 'low', 'fat', 'sauce', 'tomato', 'potato', 'egg',
    'bean', 'corn', 'oat', 'wheat', 'sweet', 'sugar', 'salt', 'butter', 'cream', 'ham', 'turkey', 'fish', 'tuna', 'salmon', 'shrimp'];
  const pick = () => words[Math.floor(r() * words.length)];
  const big: GenericFood[] = Array.from({ length: 10_000 }, (_, i) =>
    food(String(i), `${pick()}, ${pick()} ${pick()}, ${pick()}, ${pick()}${i % 7 === 0 ? `, ${pick()} ${pick()}` : ''}`));
  let t = performance.now();
  const bigIx = buildIndex(big);
  const buildMs = performance.now() - t;
  const queries = ['chicken breast cooked', 'whole milk', 'cheese pizza', 'brown rice', 'apple', 'low fat yogurt'];
  let worst = 0, n = 0;
  for (const q of queries) for (let k = 1; k <= q.length; k++) {
    t = performance.now(); searchFoods(bigIx, q.slice(0, k)); const ms = performance.now() - t;
    worst = Math.max(worst, ms); n++;
  }
  // Phones run several times slower than this machine; 100 ms per keystroke is the target there.
  check('search on 10,000 foods: under 20 ms per keystroke here', worst < 20, `worst ${worst.toFixed(1)} ms over ${n} keystrokes; index built in ${buildMs.toFixed(0)} ms`);
}

// ---------- amounts and meal entries ----------
{
  check('plural unit', pluralUnit('cup, chopped', 2) === 'cups, chopped' && pluralUnit('slice', 1) === 'slice' && pluralUnit('medium', 2) === 'medium');
  check('amount text', amountText(1.5, 'cup') === '1½ cups' && amountText(120, 'g') === '120 g', amountText(1.5, 'cup'));
  check('fractions', fmtAmount(0.25) === '¼' && fmtAmount(2) === '2' && fmtAmount(2.4) === '2.4');
  check('parse amounts', parseAmount('1½') === 1.5 && parseAmount('1 1/2') === 1.5 && parseAmount('2.5') === 2.5 && parseAmount('¾') === 0.75 && Number.isNaN(parseAmount('abc')));

  const milk = food('1077', 'Milk, whole', { per100: { kcal: 61, protein: 3.2, fat: 3.3, carbs: 4.8 }, portions: [{ unit: 'cup', grams: 244 }], groups: { milk: 1 } });
  check('ounces first for pound users', measures(milk, 'lb')[1].unit === 'oz' && measures(milk, 'kg')[1].unit === 'g');
  check('grams for an ounce', Math.abs(gramsFor(milk, 2, 'oz') - 2 * OZ) < 1e-9);
  check('default is USDA\'s first measure', JSON.stringify(defaultAmount(milk, [], 'lb')) === JSON.stringify({ amount: 1, unit: 'cup' }));
  check('default with no measures: 4 oz or 100 g', defaultAmount(food('x', 'X'), [], 'lb').unit === 'oz' && defaultAmount(food('x', 'X'), [], 'kg').amount === 100);

  const m = foodMeal(milk, 1.5, 'cup', 1000);
  check('meal grams', m.portionGrams === 366);
  check('meal nutrients from grams', m.nutrition!.kcal === 223 && m.nutrition!.protein === 11.7, JSON.stringify(m.nutrition));
  check('daily totals read the meal\'s nutrients', mealNutrients(m, undefined)?.kcal === 223);
  check('meal counts by its grams, like a scanned product', !m.quick && m.exposures.milk === 366 && !m.absent && !m.unscanned && !m.food?.rough, JSON.stringify(m.exposures));
  check('meal keeps the food and amount', m.food?.source === 'usda' && m.food.id === '1077' && m.food.amount === 1.5 && m.food.unit === 'cup');
  check('last amount is preselected', JSON.stringify(defaultAmount(milk, [m], 'kg')) === JSON.stringify({ amount: 1.5, unit: 'cup' }));

  const bread = food('2', 'Bread, white', { per100: { kcal: 266, protein: 8, fat: 3, carbs: 50 }, portions: [{ unit: 'slice', grams: 25 }], groups: { gluten: 1 } });
  const items = [recipeItem(milk, 1, 'cup'), recipeItem(bread, 4, 'slice')];
  const tot = recipeTotals(items);
  check('recipe grams and groups', tot.grams === 344 && Math.abs(tot.groups.milk - 244 / 344) < 0.002 && Math.abs(tot.groups.gluten - 100 / 344) < 0.002, JSON.stringify(tot));
  const recipe: Recipe & { id: number } = { id: 5, name: 'Milk and toast', servings: 2, items, createdAt: 0 };
  const rm = recipeMeal(recipe, 1, 2000);
  check('one of two servings is half the recipe', rm.portionGrams === 172 && Math.abs(rm.nutrition!.kcal - tot.nutrition.kcal / 2) <= 1, JSON.stringify(rm.nutrition));
  check('saved meal counts both groups by grams', Math.abs(rm.exposures.milk - 122) < 0.2 && Math.abs(rm.exposures.gluten - 50) < 0.2 && !rm.quick && rm.food?.source === 'recipe', JSON.stringify(rm.exposures));
  check('saved meal of whole foods has no rough groups', JSON.stringify(rm.food?.rough) === '[]');

  // mixed foods matched by name: the file says "all gluten, all garlic"
  const garlicBread = food('3', 'Garlic bread, frozen', { per100: { kcal: 350 }, portions: [{ unit: 'slice', grams: 30 }], groups: { garlic: 1, gluten: 1, milk: 0.2 } });
  check('rough groups: two or more at 100%', JSON.stringify(roughGroups(garlicBread.groups)) === '["garlic","gluten"]'
    && roughGroups(milk.groups).length === 0 && roughGroups({ gluten: 0.4, milk: 0.4 }).length === 0);
  const gb = foodMeal(garlicBread, 2, 'slice', 3000);
  check('a rough food keeps which groups are guesses', JSON.stringify(gb.food?.rough) === '["garlic","gluten"]' && gb.exposures.milk === 12);
  const rg = recipeMeal({ id: 6, name: 'Bread and milk', servings: 1, items: [recipeItem(garlicBread, 1, 'slice'), recipeItem(milk, 1, 'cup')], createdAt: 0 }, 1, 4000);
  check('a saved meal with a rough food carries its rough groups', JSON.stringify(rg.food?.rough) === '["garlic","gluten"]');

  // meals saved before the engine read grams (stored like a quick log) are brought up to date
  const old: EatEvent = { ...m, quick: true, exposures: { milk: 1 } };
  const up = upgradeFoodMeal(old);
  check('old food meal upgraded to grams', !up.quick && up.exposures.milk === 366 && up.food === old.food);
  check('a quick log or scanned meal is left alone', upgradeFoodMeal({ ...old, food: undefined }).quick === true && upgradeFoodMeal(m) === m);
  check('rough groups worked out for an old meal', JSON.stringify(roughOf({ ...gb, food: { ...gb.food!, rough: undefined } })) === '["garlic","gluten"]');
  check('food exposures skip empty groups and round', JSON.stringify(foodExposures({ milk: 0.5, egg: 0 }, 101.1111)) === '{"milk":50.556}');

  // backups carry saved meals
  const base = { app: 'reactrack', version: 2, exportedAt: 0, products: [], eats: [m], reactions: [] };
  const b = parseBundle({ ...base, recipes: [recipe] });
  check('backup keeps saved meals and the food on a meal', b.recipes?.length === 1 && b.eats[0].food?.id === '1077');
  let threw = false;
  try { parseBundle({ ...base, recipes: [{ name: 'bad', servings: 0, items: [] }] }); } catch { threw = true; }
  check('backup rejects a broken saved meal', threw);
}

// ---------- the engine reads food-list meals by their grams ----------
// Home cooking logged from the food list (with grams) in place of quick logs
// (a nominal 1 g per picked group): each meal now also counts as free of the
// groups it doesn't hold, so more meals are compared without the trigger.
{
  let foundQ = 0, foundF = 0, otherQ = 0, otherF = 0, same = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const sim = simulate(seed, { ...BASE, trigger: 'milk', thresh: 5, scanProb: 0.5, logQuick: 'main', days: 40 });
    // the same meals from the food list, as a 300 g plate
    const withFoods: EatEvent[] = sim.eats.map(e => {
      if (!e.quick) return e;
      const groups = Object.fromEntries(Object.keys(e.exposures).map(g => [g, 0.2]));
      return { ...e, quick: undefined, barcode: 'usda:1', portionGrams: 300, exposures: foodExposures(groups, 300),
        food: { source: 'usda', id: '1', amount: 300, unit: 'g', groups } };
    });
    const a = trainModel(sim.eats, sim.reactions, sim.checkins);
    const c = trainModel(withFoods, sim.reactions, sim.checkins);
    const ma = a.suspects.find(x => x.groups.includes('milk')), mc = c.suspects.find(x => x.groups.includes('milk'));
    if (ma) { foundQ++; otherQ += ma.nOther; }
    if (mc) { foundF++; otherF += mc.nOther; }
    // the same meals stored the old way (quick, 1 g) are read as food-list meals by grams
    const old = withFoods.map(e => (e.food ? { ...e, quick: true, exposures: Object.fromEntries(Object.keys(e.exposures).map(g => [g, 1])) } : e));
    const strip = (x: unknown) => JSON.stringify(x, (k, v) => (k === 'trainedAt' || k === 'computedAt' ? undefined : v));
    if (strip(trainModel(old, sim.reactions, sim.checkins, [], { likelihoods: false }).suspects)
      === strip(trainModel(withFoods, sim.reactions, sim.checkins, [], { likelihoods: false }).suspects)) same++;
  }
  check('milk still found with food-list meals', foundF >= foundQ, `quick ${foundQ}/8, food list ${foundF}/8`);
  check('more meals compared without milk once food-list meals count against it', otherF > otherQ, `quick ${otherQ}, food list ${otherF}`);
  check('meals saved the old way are read by grams', same === 8, `${same}/8`);
}

// ---------- food-list meals never count as free of additives ----------
// USDA's records are standard recipes: a stir fry from the list says nothing
// about MSG in the one that was eaten, so it isn't compared as MSG-free.
{
  let fewer = 0, both = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const sim = simulate(seed, { ...BASE, trigger: 'msg', thresh: 0.1, scanProb: 1, days: 45, checkinProb: 0.9 });
    const groups = { soy: 0.02, gluten: 0.03, garlic: 0.01, onion: 0.01, seed_oils: 0.03 };
    const asFood: EatEvent[] = sim.eats.map(e => (e.barcode !== 'c8' ? e : { ...e, barcode: 'usda:9', portionGrams: 150,
      exposures: foodExposures(groups, 150), food: { source: 'usda', id: '9', amount: 150, unit: 'g', groups } }));
    const asScan = asFood.map(e => (e.food ? { ...e, food: undefined, barcode: 'x9' } : e));
    const msgOf = (eats: EatEvent[]) => trainModel(eats, sim.reactions, sim.checkins, [], { likelihoods: false })
      .suspects.find(x => x.groups.includes('msg'));
    const a = msgOf(asScan), b = msgOf(asFood);
    if (a && b) { both++; if (b.nOther < a.nOther) fewer++; }
  }
  check('food-list meals that list no MSG are not compared as MSG-free', both >= 6 && fewer === both, `${fewer} of ${both}`);
}

// ---------- fully logged days ----------
// Days ticked "logged everything" let meals that list no trigger count as
// free of it; a handful of ticks changes nothing.
{
  const sc = { ...BASE, trigger: 'milk', thresh: 5, scanProb: 0.8, checkinProb: 0.9, days: 45, bgPerDay: 0.2 };
  let same = 0, found = 0, used = 0;
  const strip = (x: unknown) => JSON.stringify(x, (k, v) => (k === 'trainedAt' || k === 'computedAt' ? undefined : v));
  for (let seed = 1; seed <= 10; seed++) {
    const sim = simulate(seed, sc);
    const perDay = new Map<string, number>();
    for (const e of sim.eats) perDay.set(dayKey(e.timestamp), (perDay.get(dayKey(e.timestamp)) ?? 0) + 1);
    const few = sim.checkins.map((c, k) => (k < 3 ? { ...c, allFood: true } : c));
    const many = sim.checkins.map(c => ({ ...c, allFood: (perDay.get(c.day) ?? 0) >= sc.mealsPerDay }));
    const base = trainModel(sim.eats, sim.reactions, sim.checkins, [], { likelihoods: false });
    const f = trainModel(sim.eats, sim.reactions, few, [], { likelihoods: false });
    const m = trainModel(sim.eats, sim.reactions, many, [], { likelihoods: false });
    if (f.nFullDays === 0 && strip(f.suspects) === strip(base.suspects)) same++;
    if ((m.nFullDays ?? 0) > 0) used++;
    if (m.suspects.some(x => x.groups.includes('milk'))) found++;
  }
  check('three ticked days change nothing', same === 10, `${same}/10`);
  check('enough ticked days are used', used === 10, `${used}/10`);
  check('the trigger is still found with fully logged days', found >= 8, `${found}/10`);
}

// ---------- the bundled food file (built in CI from USDA's own files) ----------
{
  const path = new URL('../public/foods/usda-foods-v1.json', import.meta.url);
  const fs = await import('node:fs');
  const file = JSON.parse(fs.readFileSync(path, 'utf8'));
  check('bundled file mapped with the current trigger mapping', file.mappingVersion === MAPPING_VERSION, `file ${file.mappingVersion}, app ${MAPPING_VERSION}`);
  const foods = decodeFoods(file);
  const by = (src: string) => foods.filter(f => f.source === src).length;
  check('bundled file has Foundation, SR Legacy and survey foods', by('foundation') > 100 && by('sr') > 5000 && by('survey') > 3000,
    `foundation ${by('foundation')}, sr ${by('sr')}, survey ${by('survey')}`);
  check('almost every bundled food has calories', foods.filter(f => f.per100.kcal != null).length / foods.length > 0.98);
  const ix = buildIndex(foods);
  const top = (q: string) => searchFoods(ix, q)[0]?.food;
  const milk = top('whole milk');
  check('"whole milk" finds a milk with the milk group', !!milk && /milk/i.test(milk.name) && (milk.groups.milk ?? 0) > 0.5, milk?.name);
  const burger = foods.find(f => /^Cheeseburger/i.test(f.name) && f.source === 'survey');
  check('a survey cheeseburger carries gluten and milk', !!burger && (burger.groups.gluten ?? 0) > 0 && (burger.groups.milk ?? 0) > 0, burger?.name);
  const roll = foods.find(f => /^Chicken breast.*roll/i.test(f.name));
  check('chicken breast roll is not gluten', !roll || !roll.groups.gluten, roll?.name);
  const sweetCitrus = foods.filter(f => /sweet potato/i.test(f.name) && f.groups.citrus && !/orange|lemon|lime|citrus/i.test(f.name.replace(/orange flesh/i, '')));
  check('no bundled sweet potato food is tagged citrus', sweetCitrus.length === 0, sweetCitrus.slice(0, 3).map(f => f.name).join('; '));
  const banana = top('banana');
  check('"banana" finds raw banana first', !!banana && /^Bananas?, raw/i.test(banana.name), banana?.name);
  const t0 = performance.now();
  for (const q of ['chicken', 'cheddar cheese', 'white rice cooked', 'apple', 'peanut butter']) searchFoods(ix, q);
  const ms = (performance.now() - t0) / 5;
  check('search over the full file stays fast', ms < 25, `${ms.toFixed(1)} ms per search`);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
