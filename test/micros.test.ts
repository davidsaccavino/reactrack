// Tests for vitamin and mineral coverage (src/lib/micros/): reading USDA
// records, building and reading the bundled file (estimates marked), Open
// Food Facts amounts, reference intakes, each meal's nutrients, the closest
// USDA food for a scanned product, multi-day coverage and its statuses, and
// food suggestions that leave out allergies and linked foods. Also checks
// the on-screen wording names no conditions and doesn't push supplements.
// Run: npx tsx test/micros.test.ts
import { readFileSync } from 'node:fs';
import { buildMicroFile, microsOf, nameKey, sig3 } from '../src/lib/micros/build';
import { decodeMicros, type MicroFile } from '../src/lib/micros/file';
import { FILE_MICROS, MICROS, convertUnit, fmtMicro } from '../src/lib/micros/nutrients';
import { referenceFor, bandFor } from '../src/lib/micros/dri';
import { offMicros, sodiumFromSalt } from '../src/lib/micros/offMicros';
import { CHLORIDE_PER_SODIUM, makeMatcher, mealMicros, productWords } from '../src/lib/micros/meals';
import { coverage, pickDays, statusOf, MIN_DAYS } from '../src/lib/micros/coverage';
import { blockedGroups, gapsToFill, linkedNutrients, suggestFoods, suggestPortion, textBlocks } from '../src/lib/micros/suggest';
import { buildIndex, foodMeal, type GenericFood } from '../src/lib/foods';
import { parseNutritionSettings } from '../src/lib/nutrition';
import type { FdcDataset, FdcFood } from '../src/lib/foodBuild';
import type { EatEvent, ModelState, Product, Recipe } from '../src/types';
import type { KnownAllergy } from '../src/lib/allergies';

process.env.TZ = 'America/New_York';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

const nut = (number: string, amount: number, unitName: string) => ({ nutrient: { number, unitName }, amount });

// ---------- reading a USDA record ----------
{
  const f: FdcFood = {
    fdcId: 1, description: 'Fish, salmon, cooked',
    foodNutrients: [
      nut('208', 206, 'KCAL'), nut('304', 30, 'MG'), nut('312', 320, 'UG'), nut('324', 400, 'IU'),
      nut('629', 0.4, 'G'), nut('621', 1.1, 'G'), nut('421', 90, 'MG'), nut('435', 25, 'UG'), nut('417', 99, 'UG'),
    ],
  };
  const v = microsOf(f);
  const at = (k: string) => v[FILE_MICROS.indexOf(k as typeof FILE_MICROS[number])];
  check('magnesium read in mg', at('magnesium') === 30);
  check('copper given in µg is stored in mg', near(at('copper')!, 0.32));
  check('vitamin D in IU only becomes µg (40 IU = 1 µg)', near(at('vitD')!, 10));
  check('EPA + DHA summed and turned into mg', near(at('epaDha')!, 1500));
  check('folate prefers DFE over total folate', at('folate') === 25);
  check('choline read', at('choline') === 90);
  check('missing nutrients are null', at('iodine') === null && at('vitC') === null);
  check('µg spelled mcg converts', convertUnit(1, 'mcg', 'mg') === 0.001);
  check('sig3 keeps three figures', sig3(1234.5) === 1230 && sig3(0.012345) === 0.0123);
  check('nameKey is the first two parts', nameKey('Beef, ground, 80% lean, raw') === 'beef, ground');
  check('fmtMicro rounds for reading', fmtMicro(1234, 'mg') === `${(1230).toLocaleString()} mg` && fmtMicro(2.44, 'µg') === '2.4 µg');
}

// ---------- building the file, with estimates marked ----------
{
  const sr: FdcFood[] = [
    { fdcId: 10, ndbNumber: 100, description: 'Spinach, cooked, boiled', foodNutrients: [nut('208', 23, 'KCAL'), nut('304', 87, 'MG'), nut('421', 19, 'MG')] },
    { fdcId: 11, ndbNumber: 101, description: 'Rice, white, cooked', foodNutrients: [nut('208', 130, 'KCAL'), nut('304', 12, 'MG'), nut('421', 2, 'MG')] },
    // choline missing here, but a similar food has it
    { fdcId: 12, ndbNumber: 102, description: 'Beef, ground, 90% lean, cooked', foodNutrients: [nut('208', 200, 'KCAL'), nut('304', 20, 'MG')] },
    { fdcId: 13, ndbNumber: 103, description: 'Beef, ground, 80% lean, cooked', foodNutrients: [nut('208', 250, 'KCAL'), nut('304', 19, 'MG'), nut('421', 80, 'MG')] },
    // too different in calories to borrow from
    { fdcId: 14, ndbNumber: 104, description: 'Milk, dry, whole', foodNutrients: [nut('208', 496, 'KCAL'), nut('421', 100, 'MG')] },
    { fdcId: 15, ndbNumber: 105, description: 'Milk, dry, skim', foodNutrients: [nut('208', 160, 'KCAL')] },
  ];
  const survey: FdcFood[] = [{
    fdcId: 20, foodCode: 200, description: 'Spinach and rice',
    foodNutrients: [nut('208', 90, 'KCAL'), nut('304', 40, 'MG')],
    inputFoods: [{ ingredientCode: 100, ingredientWeight: 50 }, { ingredientCode: 101, ingredientWeight: 150 }],
  }];
  const ds: FdcDataset[] = [{ kind: 'sr', release: 'sr', foods: sr }, { kind: 'survey', release: 'survey', foods: survey }];
  const { file, report } = buildMicroFile(ds, '2026-12-22');
  const table = decodeMicros(JSON.parse(JSON.stringify(file)) as MicroFile);
  const dish = table.get('20')!;
  check('a dish keeps its own value', dish.per100.magnesium === 40 && !dish.estimated.has('magnesium'));
  check('a dish missing choline gets it from its weighed ingredients', near(dish.per100.choline!, (19 * 50 + 2 * 150) / 200), String(dish.per100.choline));
  check('...marked as an estimate', dish.estimated.has('choline'));
  const lean = table.get('12')!;
  check('a food missing choline borrows it from a similar food, scaled by calories', near(lean.per100.choline!, 80 * 200 / 250), String(lean.per100.choline));
  check('...marked as an estimate', lean.estimated.has('choline'));
  check('no borrowing across a calorie gap of more than 2x', table.get('15')!.per100.choline === undefined);
  check('measured values are not marked', !table.get('13')!.estimated.has('choline'));
  check('report counts sources', report.perNutrient.choline.real === 4 && report.perNutrient.choline.fromIngredients === 1
    && report.perNutrient.choline.fromSimilar === 1 && report.perNutrient.choline.missing === 1, JSON.stringify(report.perNutrient.choline));
  check('everyday foods counted by the dishes that use them', table.get('10')!.uses === 1 && table.get('11')!.uses === 1 && table.get('12')!.uses === 0);
  check('file lists nutrients and units', file.nutrients.length === FILE_MICROS.length && file.units[FILE_MICROS.indexOf('selenium')] === 'µg');
}

// ---------- Open Food Facts ----------
{
  const m = offMicros({ potassium_100g: 0.35, calcium_100g: '0.12', 'vitamin-d_100g': 0.0000025, iron_100g: 900, 'docosahexaenoic-acid_100g': 0.5, 'eicosapentaenoic-acid_100g': 0.2 })!;
  check('OFF potassium grams become mg', near(m.potassium!, 350));
  check('OFF numbers given as text are read', near(m.calcium!, 120));
  check('OFF vitamin D grams become µg', near(m.vitD!, 2.5));
  check('implausible OFF amounts are dropped', m.iron === undefined);
  check('OFF EPA + DHA summed', near(m.epaDha!, 700));
  check('nothing listed gives undefined', offMicros({ fat_100g: 3 }) === undefined);
  check('sodium from salt (40%)', sodiumFromSalt(1.25) === 500);
}

// ---------- reference intakes ----------
{
  check('age bands', bandFor(17) === '14-18' && bandFor(26) === '19-30' && bandFor(50) === '31-50' && bandFor(71) === '71+');
  check('magnesium, man of 26: 400 mg', referenceFor('magnesium', { sex: 'male', age: 26 }).target === 400);
  check('magnesium, man of 40: 420 mg', referenceFor('magnesium', { sex: 'male', age: 40 }).target === 420);
  check('iron, woman of 35: 18 mg; of 60: 8 mg', referenceFor('iron', { sex: 'female', age: 35 }).target === 18 && referenceFor('iron', { sex: 'female', age: 60 }).target === 8);
  check('calcium, woman of 55: 1,200 mg', referenceFor('calcium', { sex: 'female', age: 55 }).target === 1200);
  check('choline: 550 mg men, 425 mg women', referenceFor('choline', { sex: 'male', age: 30 }).target === 550 && referenceFor('choline', { sex: 'female', age: 30 }).target === 425);
  check('potassium AI: 3,400 mg men', referenceFor('potassium', { sex: 'male', age: 30 }).target === 3400);
  check('no sex set: midway between', referenceFor('choline', {}).target === (550 + 425) / 2);
  check('sodium limit 2,300 mg', referenceFor('sodium', { sex: 'male', age: 30 }).limit === 2300 && referenceFor('sodium', {}).limitKind === 'cdrr');
  check('no food UL for magnesium or folate', referenceFor('magnesium', {}).limit === undefined && referenceFor('folate', {}).limit === undefined);
  check('vitamin A limit sits on retinol', referenceFor('vitA', {}).limit === undefined && referenceFor('retinol', {}).limit === 3000);
  check('K2 has no reference', referenceFor('k2', {}).target === undefined);
  check('EPA + DHA is guidance, not a DRI', referenceFor('epaDha', {}).kind === 'guide');
  check('every shown nutrient has a label', Object.values(MICROS).every(d => d.label.length > 2));
}

// ---------- settings ----------
{
  const s = parseNutritionSettings({ dri: { sex: 'female', birthYear: 1990 } }, 'en-US');
  check('age and sex for reference intakes are kept', s.dri?.sex === 'female' && s.dri?.birthYear === 1990);
  check('a bad sex is dropped', parseNutritionSettings({ dri: { sex: 'x', birthYear: 1990 } }, 'en-US').dri === undefined);
}

// ---------- foods for the meal tests ----------
const food = (id: string, name: string, per100: GenericFood['per100'], portions: [string, number][] = [['cup', 150]], groups: Record<string, number> = {}, source: GenericFood['source'] = 'sr'): GenericFood =>
  ({ id, source, name, per100, portions: portions.map(([unit, grams]) => ({ unit, grams })), groups });
const FOODS: GenericFood[] = [
  food('1', 'Spinach, cooked, boiled, drained, without salt', { kcal: 23, fiber: 2.4, sodium: 70 }, [['cup', 180]]),
  food('2', 'Peanut butter, smooth style, without salt', { kcal: 597, fiber: 5, sodium: 17 }, [['tbsp', 16], ['cup', 258]], { peanut: 1 }),
  food('3', 'Milk, reduced fat, fluid, 2% milkfat', { kcal: 50, sodium: 44 }, [['cup', 244]], { milk: 1 }),
  food('4', 'Seeds, pumpkin and squash seed kernels, dried', { kcal: 559, fiber: 6, sodium: 7 }, [['oz', 28]]),
  food('5', 'Beef, ground, 85% lean meat / 15% fat, raw', { kcal: 215, sodium: 66 }, [['oz', 28], ['patty', 113]]),
  food('6', 'Beverages, nutritional shake, fortified', { kcal: 70 }, [['bottle', 325]]),
  food('7', 'Beans, black, mature seeds, cooked, boiled, without salt', { kcal: 132, fiber: 8.7, sodium: 1 }, [['cup', 172]], { gos_legumes: 1 }),
  food('8', 'Fish, salmon, Atlantic, farmed, cooked, dry heat', { kcal: 206, sodium: 61 }, [['fillet', 178], ['oz', 28]], { fish: 1 }),
  food('9', 'Eggs, whole, cooked, hard-boiled', { kcal: 155, sodium: 124 }, [['large', 50]], { egg: 1 }),
  food('10', 'Lupin beans, boiled', { kcal: 119, sodium: 4 }, [['cup', 166]], { gos_legumes: 1 }),
  food('11', 'Potatoes, baked, flesh and skin, without salt', { kcal: 93, fiber: 2.2, sodium: 10 }, [['potato medium', 173]]),
  food('12', 'Pretzels, hard, salted', { kcal: 380, sodium: 1300 }, [['oz', 28]], { gluten: 1 }),
];
const micro = (vals: Record<string, number>, est: string[] = [], uses = 10) => ({ per100: vals, estimated: new Set(est), uses }) as unknown as ReturnType<typeof decodeMicros> extends Map<string, infer V> ? V : never;
const TABLE = new Map([
  ['1', micro({ magnesium: 87, potassium: 466, calcium: 136, choline: 19, sodium: 70, vitK: 494 })],
  ['2', micro({ magnesium: 154, potassium: 558, choline: 63, sodium: 17 }, ['choline'])],
  ['3', micro({ magnesium: 11, potassium: 140, calcium: 120, choline: 16, sodium: 44, vitD: 1.2 })],
  ['4', micro({ magnesium: 592, potassium: 809, choline: 63, sodium: 7, zinc: 7.8 })],
  ['5', micro({ magnesium: 20, potassium: 270, choline: 70, sodium: 66 })],
  ['6', micro({ magnesium: 120, potassium: 500, calcium: 300, choline: 50 })],
  ['7', micro({ magnesium: 70, potassium: 355, choline: 33, sodium: 1 })],
  ['8', micro({ magnesium: 30, potassium: 384, choline: 95, epaDha: 2150, sodium: 61, vitD: 13 })],
  ['9', micro({ magnesium: 10, potassium: 126, choline: 294, sodium: 124, vitD: 2.2 })],
  ['10', micro({ magnesium: 54, potassium: 245, choline: 30, sodium: 4 })],
  ['11', micro({ magnesium: 28, potassium: 535, choline: 15, sodium: 10 })],
  ['12', micro({ magnesium: 30, potassium: 140, choline: 10, sodium: 1300 })],
]);
const ix = buildIndex(FOODS);

// ---------- one meal's nutrients ----------
const at = (y: number, m: number, d: number, h: number) => new Date(y, m - 1, d, h).getTime();
const product = (barcode: string, name: string, nutriments: Product['nutriments'], extra: Partial<Product> = {}): Product =>
  ({ barcode, name, ingredients: [], allergenTags: [], nutriments, fetchedAt: 0, source: 'off', ...extra });
const pb = product('pb', 'Creamy Peanut Butter 16 oz', { energyKcal100g: 588, salt100g: 1.0, fiber100g: 6 }, { brand: 'Jif' });
const mystery = product('mys', 'Zorblax Bites', { energyKcal100g: 300, salt100g: 0.5 });
const labelled = product('lab', 'Spinach puree', { energyKcal100g: 25 }, { micros: { magnesium: 80 } });
const products = new Map([pb, mystery, labelled].map(p => [p.barcode, p]));
const recipe: Recipe & { id: number } = {
  id: 7, name: 'Bowl', servings: 2, createdAt: 0,
  items: [
    { name: 'Spinach', grams: 180, amount: 1, unit: 'cup', foodId: '1', nutrition: { kcal: 41, fiber: 4.3 }, groups: {} },
    { name: 'Beans', grams: 172, amount: 1, unit: 'cup', foodId: '7', nutrition: { kcal: 227, fiber: 15 }, groups: { gos_legumes: 1 } },
  ],
};
const recipes = new Map([['7', recipe as Recipe]]);
const matcher = makeMatcher(ix, TABLE);
const ctx = { products, recipes, table: TABLE, match: matcher };
{
  check('product words drop brand, sizes and filler', productWords(pb).join(' ') === 'creamy peanut butter', productWords(pb).join(' '));
  const m = matcher(pb);
  check('a scanned peanut butter matches USDA peanut butter', m?.food.id === '2', m?.food.name);
  check('...scaled by calories', !!m && near(m.scale, 588 / 597));
  check('an unknown name finds no match', matcher(mystery) === null);
  const off = matcher(product('x', 'Peanut butter', { energyKcal100g: 100 }));
  check('a match with very different calories is refused', off === null);

  const spin = mealMicros(foodMeal(FOODS[0], 1, 'cup', at(2026, 12, 10, 12)), ctx);
  check('USDA meal: magnesium for 180 g', near(spin.n.magnesium!.amt, 87 * 1.8));
  check('USDA meal: measured covers the whole meal', spin.n.magnesium!.real === 1 && spin.n.magnesium!.est === 0);
  check('USDA meal: fiber from its nutrition', near(spin.n.fiber!.amt, 4.3));
  check('USDA meal: a nutrient the file lacks is unknown', spin.n.iodine === undefined);
  check('chloride worked out from sodium, as an estimate', near(spin.n.chloride!.amt, 70 * 1.8 * CHLORIDE_PER_SODIUM) && spin.n.chloride!.est === 1 && spin.n.chloride!.real === 0);
  const pbMeal = mealMicros(foodMeal(FOODS[1], 2, 'tbsp', at(2026, 12, 10, 8)), ctx);
  check('USDA meal: an estimated value counts as estimated', pbMeal.n.choline!.est === 1 && pbMeal.n.choline!.real === 0);

  const scanned = mealMicros({ barcode: 'pb', productName: 'PB', timestamp: 0, portionGrams: 32, exposures: {} }, ctx);
  check('scanned: sodium from the label is measured', near(scanned.n.sodium!.amt, 400 * 0.32) && scanned.n.sodium!.real === 1);
  check('scanned: magnesium estimated from the match', near(scanned.n.magnesium!.amt, 154 * (588 / 597) * 0.32) && scanned.n.magnesium!.est === 1);
  check('scanned: the match is named', scanned.match === FOODS[1].name);
  const lab = mealMicros({ barcode: 'lab', productName: 'Spinach puree', timestamp: 0, portionGrams: 100, exposures: {} }, ctx);
  check('scanned: a label value beats the estimate', lab.n.magnesium!.amt === 80 && lab.n.magnesium!.real === 1);

  const bowl = mealMicros({ barcode: 'recipe:7', productName: 'Bowl', timestamp: 0, portionGrams: 176, exposures: {},
    food: { source: 'recipe', id: '7', amount: 1, unit: 'serving', groups: {} } }, ctx);
  check('recipe: half of each food for one of two servings', near(bowl.n.magnesium!.amt, (87 * 1.8 + 70 * 1.72) / 2));
  check('recipe: coverage weighted by calories', near(bowl.n.magnesium!.real, 1));
  const quick = mealMicros({ barcode: 'q', productName: 'Quick', timestamp: 0, portionGrams: 0, exposures: { milk: 1 }, quick: true }, ctx);
  check('quick log: nothing known', Object.keys(quick.n).length === 0);
}

// ---------- coverage over several days ----------
const DAY = (d: number, h: number) => at(2026, 12, d, h);
const NOW = DAY(22, 9);
function day(d: number, extra: EatEvent[] = []): EatEvent[] {
  return [
    foodMeal(FOODS[0], 1, 'cup', DAY(d, 12)),        // spinach
    foodMeal(FOODS[11], 6, 'oz', DAY(d, 15)),        // pretzels: lots of sodium
    foodMeal(FOODS[4], 1, 'patty', DAY(d, 19)),      // beef
    ...extra,
  ];
}
{
  const kcal = new Map([['2026-12-20', 2000], ['2026-12-19', 900], ['2026-12-18', 2100], ['2026-12-17', 1900], ['2026-12-22', 800]]);
  const p = pickDays(kcal, new Set(), NOW, 1200);
  check('days: today left out, short days left out', p.days.join(',') === '2026-12-17,2026-12-18,2026-12-20' && !p.full);
  const full = pickDays(kcal, new Set(['2026-12-19', '2026-12-18', '2026-12-17']), NOW, 1200);
  check('days: "logged everything" days used when there are 3', full.full && full.days.includes('2026-12-19'));

  check('status: above the limit is high', statusOf('calcium', 3000, 0, { target: 1000, limit: 2500 }) === 'high');
  check('status: met even with missing data', statusOf('calcium', 1100, 0.5, { target: 1000 }) === 'met');
  check('status: short with missing data is unclear', statusOf('calcium', 500, 0.5, { target: 1000 }) === 'unclear');
  check('status: low under 70%', statusOf('calcium', 600, 0, { target: 1000 }) === 'low');
  check('status: close from 70%', statusOf('calcium', 800, 0, { target: 1000 }) === 'close');
  check('status: low sodium is not called low', statusOf('sodium', 900, 0, { target: 1500, limit: 2300 }) === 'info');

  const eats = [17, 18, 19, 20, 21].flatMap(d => day(d));
  const c = coverage(eats, e => mealMicros(e, ctx), { sex: 'male', age: 26 }, { now: NOW, fullDays: new Set(), minKcal: 800 });
  check('coverage: five days averaged', c.days.length === 5, String(c.days.length));
  const na = c.nutrients.sodium!;
  check('coverage: sodium above 2,300 mg is high', na.status === 'high', String(Math.round(na.avg)));
  check('coverage: sodium sources lead with pretzels', na.sources[0]?.name.startsWith('Pretzels'));
  const mg = c.nutrients.magnesium!;
  check('coverage: magnesium average', near(mg.avg, 87 * 1.8 + 30 * 1.68 + 20 * 1.13, 0.02), String(mg.avg));
  check('coverage: magnesium measured for every meal', near(mg.real, 1) && mg.missing < 0.001);
  check('coverage: magnesium low for a man of 26', mg.status === 'low', `${Math.round(mg.share! * 100)}%`);
  check('coverage: iodine has no data, so unclear', c.nutrients.iodine!.status === 'unclear' && c.nutrients.iodine!.missing > 0.99);
  check('coverage: potassium-to-sodium balance is low', !!c.balance && c.balance.status === 'low' && c.balance.ratio < 1, String(c.balance?.ratio));

  // quick logs push meals to "no data"
  const withQuick = [17, 18, 19, 20, 21].flatMap(d => day(d, [
    { barcode: 'q', productName: 'Takeout', timestamp: DAY(d, 20), portionGrams: 0, exposures: {}, quick: true },
    { barcode: 'q', productName: 'Takeout', timestamp: DAY(d, 21), portionGrams: 0, exposures: {}, quick: true },
    { barcode: 'q', productName: 'Takeout', timestamp: DAY(d, 22), portionGrams: 0, exposures: {}, quick: true },
    { barcode: 'q', productName: 'Takeout', timestamp: DAY(d, 23), portionGrams: 0, exposures: {}, quick: true },
  ]));
  const cq = coverage(withQuick, e => mealMicros(e, ctx), { sex: 'male', age: 26 }, { now: NOW, fullDays: new Set(), minKcal: 800 });
  check('coverage: quick logs count as calories with no data', cq.nutrients.magnesium!.missing > 0.3, String(cq.nutrients.magnesium!.missing));
  check('coverage: a shortfall with that much missing is unclear', cq.nutrients.magnesium!.status === 'unclear');

  const few = coverage(day(21), e => mealMicros(e, ctx), {}, { now: NOW, fullDays: new Set(), minKcal: 800 });
  check(`coverage: fewer than ${MIN_DAYS} days shows nothing`, Object.keys(few.nutrients).length === 0);

  // ---------- suggestions ----------
  const gaps = gapsToFill(c);
  check('gaps: priority nutrients first', gaps.length > 0 && ['potassium', 'magnesium', 'calcium', 'choline', 'fiber', 'vitD', 'epaDha'].includes(gaps[0].key), gaps.map(g => g.key).join(','));
  check('gaps: never sodium or chloride', !gaps.some(g => g.key === 'sodium' || g.key === 'chloride'));
  const allergies: KnownAllergy[] = [{ id: 'peanut', group: 'peanut', kind: 'diagnosed' }, { id: 'text:lupin', text: 'lupin', kind: 'suspected' }];
  const model = { suspects: [{ groups: ['fish'] }], patterns: [{ groups: ['meal:fiber'] }], likelihoods: [{ foods: [{ group: 'egg', p: 0.6 }, { group: 'milk', p: 0.1 }] }] } as unknown as ModelState;
  const blocked = blockedGroups(allergies, model);
  check('blocked: allergies, linked foods and likely ones', blocked.has('peanut') && blocked.has('fish') && blocked.has('egg') && !blocked.has('milk') && !blocked.has('meal:fiber'));
  check('linked nutrients: a fiber meal pattern', linkedNutrients(model).has('fiber'));
  const ideas = suggestFoods(c, FOODS, TABLE, { blocked, blockText: textBlocks(allergies), eaten: new Set([FOODS[0].name]), skip: linkedNutrients(model) });
  const all = ideas.flatMap(g => g.ideas);
  const names = all.map(i => i.food.name);
  check('suggestions found', all.length > 0, names.join(' | '));
  check('never a diagnosed allergen (peanut)', !names.some(n => /peanut/i.test(n)));
  check('never a linked food (fish)', !names.some(n => /fish|salmon/i.test(n)));
  check('never a likely trigger (egg)', !names.some(n => /egg/i.test(n)));
  check('never a free-text allergy (lupin)', !names.some(n => /lupin/i.test(n)));
  check('never a fortified shake', !names.some(n => /shake/i.test(n)));
  check('never raw meat', !names.some(n => /beef.*raw/i.test(n)));
  check('nothing salty while sodium is high', !names.some(n => /pretzel/i.test(n)));
  check('no fiber suggestions when fiber meals are linked', !ideas.some(g => g.gap.key === 'fiber'));
  const magIdeas = ideas.find(g => g.gap.key === 'magnesium');
  check('magnesium: pumpkin seeds suggested', !!magIdeas?.ideas.some(i => i.food.id === '4'), magIdeas?.ideas.map(i => i.name).join(', '));
  check('magnesium: portion in everyday units', magIdeas?.ideas.find(i => i.food.id === '4')?.portion.unit === 'oz');
  check('suggestion marks foods already eaten', all.some(i => i.food.id === '1' && i.eatsAlready));
  check('suggestPortion skips tiny and huge measures', suggestPortion(food('z', 'Z', { kcal: 1 }, [['tsp', 2], ['RACC', 30], ['cup', 120]]))?.unit === 'cup');
  const steak = suggestPortion(food('s', 'Beef, round, steak, cooked', { kcal: 1 }, [['steak', 277]]));
  check('suggestPortion: 3 oz of meat, not a whole steak', steak?.amount === 3 && steak.unit === 'oz' && Math.round(steak.grams) === 85);
  check('suggestPortion: an ounce of seeds', suggestPortion(FOODS[3])?.amount === 1 && suggestPortion(FOODS[3])?.unit === 'oz');
  check('an SR food few dishes use is not suggested', !suggestFoods(c, [FOODS[3]], new Map([['4', micro({ magnesium: 592 }, [], 1)]]),
    { blocked: new Set(), blockText: [], eaten: new Set() }).some(g => g.ideas.length > 0));
  check('flours and bran are not suggested', !names.some(n => /flour|bran/i.test(n)));
  check('unsalted and unsweetened foods are not left out', suggestFoods(c, [food('u', 'Nuts, almonds, unsalted, unsweetened', { kcal: 579, fiber: 12 }, [['oz', 28]])],
    new Map([['u', micro({ magnesium: 270 })]]), { blocked: new Set(), blockText: [], eaten: new Set() }).some(g => g.ideas.length > 0));
}

// ---------- wording ----------
{
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  const text = ['src/pages/MicroCards.tsx', 'src/lib/micros/suggest.ts', 'src/lib/micros/nutrients.ts'].map(p => strip(readFileSync(p, 'utf8'))).join('\n');
  const banned = /deficien|anemi|anaemi|osteopor|hypertens|blood pressure|diabet|heart disease|disease|cancer|\bcures?\b|\btreat|prevent|diagnos|take a supplement|supplements? (?:can|may|will)|\bpills?\b|multivitamin/i;
  const hit = banned.exec(text);
  check('coverage wording names no conditions and pushes no supplements', !hit, hit ? hit[0] : '');
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
