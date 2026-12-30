// Drinks logged like foods: what the name rules tag in each drink, the drink
// logger's entries, and the engine counting alcohol once, as the day's.
// Run: npx tsx test/drinks.test.ts
//
// Before and after is measured by test/measure-drinks.ts (it runs on main
// too). Against main at a11a61c, 300 users per case, drinks on 35% of days
// (beer, red wine, cider, vodka and tonic): alcohol bringing stomach pain on
// drink days, not ticked: found 2% (as a food) -> 100% (as a day with
// alcohol); ticked: 100% -> 100%. 1,000 users: gluten from bread and beer
// found 100% -> 100%, false food links 7% -> 6%, false other causes 2% -> 2%;
// drinks that do nothing: false food links 3% -> 4%, false other causes
// 2% -> 3% (alcohol 0% -> 1%), since alcohol is now judged on every drink
// day, as it already was for anyone who ticked it.
import { usdaNameGroups, groupsRuledOutByName } from '../src/lib/foodGroups';
import { singleFoodGroups, type FdcFood } from '../src/lib/foodBuild';
import { groupsForIngredient } from '../src/lib/triggers';
import { readFileSync } from 'node:fs';
import { amountText, decodeFoods, FOODS_FILE, type GenericFood } from '../src/lib/foods';
import { DRINKS, MIXERS, drinkFood, drinkMeal, isAlcoholicDrink, pourGrams } from '../src/lib/drinks';
import { trainModel } from '../src/lib/inference';
import { BEYOND_BASE, SLEEP_2300_0700, simulateBeyond, type BeyondScenario } from './sim/beyond';

process.env.TZ = 'UTC';
let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const has = (name: string, ...gs: string[]) => { const g = usdaNameGroups(name); return gs.every(x => g.includes(x)); };
const lacks = (name: string, ...gs: string[]) => { const g = usdaNameGroups(name); return gs.every(x => !g.includes(x)); };
const show = (name: string) => usdaNameGroups(name).join(',');

// ---------- what survives into the glass ----------
const BEER = 'Alcoholic beverage, beer, regular, all';
check('beer: alcohol and gluten, no fructans', has(BEER, 'alcohol', 'gluten') && lacks(BEER, 'fructans'), show(BEER));
check('alcohol-free beer: gluten, no alcohol', has('Beer, nonalcoholic', 'gluten') && lacks('Beer, nonalcoholic', 'alcohol'), show('Beer, nonalcoholic'));
check('malt beverage with alcohol-free beer: gluten, no alcohol',
  has('Malt beverage, includes non-alcoholic beer', 'gluten') && lacks('Malt beverage, includes non-alcoholic beer', 'alcohol'));
check('malt liquor: alcohol and gluten, no fructans',
  has('Beverages, Malt liquor beverage', 'alcohol', 'gluten') && lacks('Beverages, Malt liquor beverage', 'fructans'), show('Beverages, Malt liquor beverage'));
check('gluten-free beer: no gluten', lacks('Beer, gluten-free', 'gluten'));
for (const n of ['Alcoholic beverage, distilled, whiskey, 86 proof', 'Alcoholic beverage, distilled, vodka, 80 proof', 'Whiskey', 'Scotch', 'Gin', 'Tequila', 'Brandy'])
  check(`${n}: alcohol, no gluten`, has(n, 'alcohol') && lacks(n, 'gluten'), show(n));
check('malt whisky on a label: no gluten', !groupsForIngredient('', 'single malt scotch whisky').includes('gluten'));
check('malt extract on a label: still gluten', groupsForIngredient('', 'barley malt extract').includes('gluten')
  && groupsForIngredient('', 'malted barley flour').includes('gluten'));
const RED = 'Alcoholic beverage, wine, table, red';
check('red wine: alcohol, histamine, sulfites', has(RED, 'alcohol', 'histamine', 'sulfites') && lacks(RED, 'gluten', 'fructose'), show(RED));
check('white wine: sulfites', has('Alcoholic beverage, wine, table, white', 'sulfites'));
check('alcohol-free wine: sulfites, no alcohol', has('Beverages, Wine, non-alcoholic', 'sulfites') && lacks('Beverages, Wine, non-alcoholic', 'alcohol'));
check('sweet dessert wine: excess fructose', has('Alcoholic beverage, wine, dessert, sweet', 'fructose', 'sulfites'));
check('dry dessert wine: no fructose', lacks('Alcoholic beverage, wine, dessert, dry', 'fructose'));
check('late harvest wine: excess fructose', has('Alcoholic beverage, wine, table, white, late harvest', 'fructose'));
check('rum: excess fructose', has('Alcoholic beverage, distilled, rum, 80 proof', 'fructose') && has('Rum', 'fructose'));
check('mixed spirits list: no fructose', lacks('Alcoholic beverage, distilled, all (gin, rum, vodka, whiskey) 80 proof', 'fructose'));
check('hard cider: apple sugars and sulfites, no gluten',
  has('Hard cider', 'alcohol', 'fructose', 'sorbitol', 'polyols', 'sulfites') && lacks('Hard cider', 'gluten'), show('Hard cider'));
check('sweet apple cider (no alcohol): no sulfites added by the drink rule', lacks('Apple cider', 'sulfites', 'alcohol'));
for (const n of ['Fruit cocktail, canned, heavy syrup, drained', 'Cranberry juice cocktail, bottled', 'Vegetable juice cocktail, canned',
  'Sauce, cocktail, ready-to-serve', 'Beverages, Whiskey sour mix, bottled', 'Vinegar, red wine', 'Margarita mix, nonalcoholic'])
  check(`${n}: no alcohol`, lacks(n, 'alcohol'), show(n));
check('red wine vinegar: no sulfites from the drink rule', lacks('Vinegar, red wine', 'sulfites'));
check('cocktails keep alcohol', has('Alcoholic beverage, whiskey sour', 'alcohol') && has('Alcoholic beverage, daiquiri, canned', 'alcohol'));
check('cola without caffeine: no caffeine', lacks('Beverages, carbonated, cola, without caffeine', 'caffeine')
  && has('Beverages, carbonated, cola, regular', 'caffeine'));
check('hard seltzer: ruled out of gluten by name, malt seltzer not', groupsRuledOutByName('Hard seltzer').includes('gluten')
  && !groupsRuledOutByName('Hard seltzer, malt').length && lacks('Hard seltzer', 'gluten'));
check('root beer and ginger beer: no gluten', lacks('Beverages, carbonated, root beer', 'gluten') && lacks('Ginger beer', 'gluten'));

// USDA's alcohol figure decides where it has one
const fdc = (description: string, alcohol?: number): FdcFood => ({
  fdcId: 1, description, foodNutrients: alcohol === undefined ? [] : [{ nutrient: { number: '221' }, amount: alcohol }],
});
check('measured no alcohol: no alcohol', !singleFoodGroups(fdc('Some cocktail of fruit, canned', 0)).includes('alcohol'));
check('measured alcohol: kept', singleFoodGroups(fdc(RED, 10.6)).includes('alcohol'));

// ---------- the drink logger ----------
const food = (id: string, name: string, per100: GenericFood['per100'], groups: Record<string, number>, flOz = 29.4): GenericFood =>
  ({ id, source: 'sr', name, per100, portions: [{ unit: 'fl oz', grams: flOz }], groups });
const red = food('173190', RED, { kcal: 85, alcohol: 10.6 }, { alcohol: 1, histamine: 1, sulfites: 1 });
const naBeer = food('2710610', 'Beer, nonalcoholic', { kcal: 21, alcohol: 0.3 }, { gluten: 1 }, 30);
const tonic = food('171869', 'Beverages, carbonated, tonic water', { kcal: 34, alcohol: 0 }, {}, 30.5);
const vodka = food('174818', 'Alcoholic beverage, distilled, vodka, 80 proof', { kcal: 231, alcohol: 33.4 }, { alcohol: 1 }, 27.8);
const list = [red, naBeer, tonic, vodka];
const def = (k: string) => [...DRINKS, ...MIXERS].find(d => d.key === k)!;
check('drink found by id', drinkFood(list, def('red_wine'))?.id === '173190');
check('drink found by name when the id changed', drinkFood([{ ...naBeer, id: '9999' }], def('na_beer'))?.name === 'Beer, nonalcoholic');
check('a missing drink is left out', drinkFood(list, def('cider')) === undefined);
check('a glass of wine is 5 fl oz', pourGrams(red, def('red_wine')) === 147, String(pourGrams(red, def('red_wine'))));
const two = drinkMeal(red, def('red_wine'), 2, 0);
check('two glasses: grams, name, groups by amount', two.portionGrams === 294 && two.productName === 'Red wine'
  && two.exposures.histamine === 294 && two.food?.unit === 'glass (5 fl oz)', JSON.stringify({ g: two.portionGrams, ex: two.exposures }));
check('two glasses: about two standard drinks of alcohol', two.alcoholG === 31.2 && isAlcoholicDrink(two), String(two.alcoholG));
check('"2 glasses (5 fl oz)"', amountText(2, 'glass (5 fl oz)') === '2 glasses (5 fl oz)', amountText(2, 'glass (5 fl oz)'));
const na = drinkMeal(naBeer, def('na_beer'), 3, 0);
check('alcohol-free beer: not a drink with alcohol, still gluten', !isAlcoholicDrink(na) && na.alcoholG === undefined && na.exposures.gluten > 0);
const shot = drinkMeal(vodka, def('vodka'), 1, 0), mixer = drinkMeal(tonic, def('tonic'), 1, 0, 'Tonic (mixer)');
check('a shot of vodka: 42 g, a drink with alcohol', shot.portionGrams === 42 && isAlcoholicDrink(shot), String(shot.alcoholG));
check('its mixer: its own entry, no alcohol', !isAlcoholicDrink(mixer) && Object.keys(mixer.exposures).length === 0 && mixer.productName === 'Tonic (mixer)');

// ---------- the bundled food file ----------
{
  const bundled = decodeFoods(JSON.parse(readFileSync(new URL(`../public/${FOODS_FILE}`, import.meta.url), 'utf8')));
  const missing = [...DRINKS, ...MIXERS].filter(d => !drinkFood(bundled, d)).map(d => d.key);
  check('every drink and mixer is in the bundled file', missing.length === 0, missing.join(', '));
  const tags = (k: string) => Object.keys(drinkFood(bundled, def(k))?.groups ?? {});
  const want: Record<string, { has: string[]; lacks: string[] }> = {
    beer: { has: ['alcohol', 'gluten'], lacks: ['fructans'] },
    na_beer: { has: ['gluten'], lacks: ['alcohol'] },
    red_wine: { has: ['alcohol', 'histamine', 'sulfites'], lacks: ['gluten'] },
    dessert_wine: { has: ['fructose', 'sulfites'], lacks: ['gluten'] },
    cider: { has: ['alcohol', 'fructose', 'sorbitol', 'sulfites'], lacks: ['gluten'] },
    rum: { has: ['alcohol', 'fructose'], lacks: ['gluten'] },
    whiskey: { has: ['alcohol'], lacks: ['gluten', 'fructose'] },
    seltzer: { has: ['alcohol'], lacks: ['gluten'] },
    vodka: { has: ['alcohol'], lacks: ['gluten', 'fructose'] },
    cranberry: { has: [], lacks: ['alcohol'] },
    tonic: { has: [], lacks: ['alcohol', 'caffeine'] },
  };
  for (const [k, w] of Object.entries(want)) {
    const t = tags(k);
    check(`bundled ${k}: ${w.has.join('+') || 'nothing needed'}, not ${w.lacks.join('/')}`,
      w.has.every(g => t.includes(g)) && !w.lacks.some(g => t.includes(g)), t.join(','));
  }
  const a = drinkMeal(drinkFood(bundled, def('red_wine'))!, def('red_wine'), 1, 0);
  check('bundled red wine: a glass is a drink with alcohol', isAlcoholicDrink(a), String(a.alcoholG));
}

// ---------- the engine: alcohol counted once ----------
const run = (s: BeyondScenario, n: number, f: (m: ReturnType<typeof trainModel>) => boolean) => {
  let ok = 0, ready = 0;
  for (let k = 1; k <= n; k++) {
    const u = simulateBeyond(k * 7919 + 13, s);
    const m = trainModel(u.eats, u.reactions, u.checkins, [], { sleep: SLEEP_2300_0700 } as never);
    if (!m.ready) continue;
    ready++; if (f(m)) ok++;
  }
  return ok / Math.max(1, ready);
};
const pct = (x: number) => `${Math.round(100 * x)}%`;
const TICKS = { stress: 0.25, poor_sleep: 0.2 } as const;
const ALCOHOL = { name: 'alcohol' as const, p: 0.3, sym: 'stomach_pain' as const };
const noAlcoholFood = (m: ReturnType<typeof trainModel>) => ![...m.suspects, ...(m.patterns ?? [])].some(x => x.groups.includes('alcohol'));

// one user by hand: a drink makes the day a day with alcohol, ticked or not
{
  const u = simulateBeyond(7, { ...BEYOND_BASE, ticks: TICKS, cause: ALCOHOL, drinks: { share: 0.35, tick: false } });
  check('drinks logged: no check-in has the tick', !u.checkins.some(c => c.causes?.includes('alcohol')));
  const m = trainModel(u.eats, u.reactions, u.checkins, [], { sleep: SLEEP_2300_0700 } as never);
  check('...and alcohol is still found, as a day with alcohol', !!m.causes?.some(c => c.cause === 'alcohol'), JSON.stringify(m.causes?.map(c => c.cause)));
  check('...not as a food', noAlcoholFood(m));
}
const unticked = run({ ...BEYOND_BASE, ticks: TICKS, cause: ALCOHOL, drinks: { share: 0.35, tick: false } }, 40,
  m => !!m.causes?.some(c => c.cause === 'alcohol' && c.symptomClass === 'gi') && noAlcoholFood(m));
check('alcohol on drink days, not ticked: found once, as the day\'s, in ≥ 90%', unticked >= 0.9, pct(unticked));
const ticked = run({ ...BEYOND_BASE, ticks: TICKS, cause: ALCOHOL, drinks: { share: 0.35, tick: true } }, 40,
  m => !!m.causes?.some(c => c.cause === 'alcohol') && noAlcoholFood(m));
check('ticked as well: still found once in ≥ 90%', ticked >= 0.9, pct(ticked));
const gluten = run({ ...BEYOND_BASE, food: { group: 'gluten', thresh: 1, p: 0.6, sym: 'bloating' }, ticks: TICKS, drinks: { share: 0.35, tick: false } }, 40,
  m => m.suspects.some(x => x.groups.includes('gluten')) && !m.causes?.some(c => c.cause === 'alcohol') && noAlcoholFood(m));
check('gluten from bread and beer: gluten found, alcohol not blamed, in ≥ 90%', gluten >= 0.9, pct(gluten));
const nothing = run({ ...BEYOND_BASE, ticks: TICKS, drinks: { share: 0.35, tick: false } }, 40,
  m => !m.suspects.length && !m.causes?.length);
check('drinks that do nothing: no links in ≥ 90%', nothing >= 0.9, pct(nothing));

console.log(failures ? `\n${failures} check(s) failed` : '\nAll drink checks passed.');
if (failures) process.exit(1);
