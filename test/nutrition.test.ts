// Tests for calorie and macro totals (src/lib/nutrition.ts) and the backup
// file's nutrition fields (src/db.ts).
// Run: npx tsx test/nutrition.test.ts
import {
  dailyTotals, defaultWeightUnit, fromKg, kcalPer100g, labelLooksOff, macroShares, mealNutrients,
  parseNutritionSettings, quickAddNutrients, shouldAskNutrition, toKg,
} from '../src/lib/nutrition';
import { parseBundle } from '../src/db';
import type { EatEvent, Product } from '../src/types';

process.env.TZ = 'America/New_York';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const near = (a: number, b: number, tol = 0.051) => Math.abs(a - b) <= tol;

const product = (barcode: string, nutriments: Product['nutriments']): Product => ({
  barcode, name: barcode, ingredients: [], allergenTags: [], nutriments, fetchedAt: 0, source: 'off',
});
const yogurt = product('yog', { energyKcal100g: 97, protein100g: 9, fat100g: 5, carbs100g: 4, fiber100g: 0, sugars100g: 4 });
const noKcal = product('mac', { protein100g: 10, fat100g: 10, carbs100g: 10 });
const bare = product('bare', {});
const products = new Map([yogurt, noKcal, bare].map(p => [p.barcode, p]));

const at = (y: number, m: number, d: number, h: number) => new Date(y, m - 1, d, h).getTime();
const eat = (barcode: string, grams: number, t: number, extra: Partial<EatEvent> = {}): EatEvent =>
  ({ barcode, productName: barcode, timestamp: t, portionGrams: grams, exposures: {}, ...extra });

// ---------- one meal ----------
{
  const n = mealNutrients(eat('yog', 170, 0), yogurt)!;
  check('scanned meal scales label per 100 g', n.kcal === 165 && near(n.protein!, 15.3) && near(n.fat!, 8.5) && near(n.carbs!, 6.8),
    JSON.stringify(n));
  check('calories from macros when the label has none', kcalPer100g(noKcal.nutriments) === 170
    && mealNutrients(eat('mac', 50, 0), noKcal)!.kcal === 85);
  check('no calories, no macros: unknown', mealNutrients(eat('bare', 100, 0), bare) === null);
  check('unscanned meal: unknown', mealNutrients(eat('unscanned', 0, 0, { unscanned: true }), undefined) === null);
  check('quick log: unknown', mealNutrients(eat('quick', 0, 0, { quick: true, exposures: { milk: 1 } }), undefined) === null);
  check('missing product: unknown', mealNutrients(eat('gone', 100, 0), undefined) === null);
  const qa = eat('quickadd', 0, 0, { unscanned: true, nutrition: { kcal: 420, protein: 20 } });
  check('quick add carries its own numbers', mealNutrients(qa, undefined)?.kcal === 420);
}

// ---------- daily totals ----------
{
  const eats = [
    eat('yog', 170, at(2026, 12, 17, 8)),
    eat('mac', 50, at(2026, 12, 17, 12)),
    eat('unscanned', 0, at(2026, 12, 17, 19), { unscanned: true }),
    eat('quickadd', 0, at(2026, 12, 18, 9), { unscanned: true, nutrition: { kcal: 300 } }),
    eat('yog', 100, at(2026, 12, 18, 0)),           // just after midnight counts for the 18th
  ];
  const days = dailyTotals(eats, products, new Set(['2026-12-17']));
  check('one entry per day, newest first', days.length === 2 && days[0].day === '2026-12-18' && days[1].day === '2026-12-17',
    days.map(d => d.day).join(','));
  const d17 = days[1], d18 = days[0];
  check('day calories add up', d17.kcal === 165 + 85 && d18.kcal === 300 + 97, `${d17.kcal} ${d18.kcal}`);
  check('day macros add up', near(d17.protein, 15.3 + 5) && near(d17.fat, 8.5 + 5) && near(d17.carbs, 6.8 + 5),
    `${d17.protein} ${d17.fat} ${d17.carbs}`);
  check('meals without data are counted apart', d17.counted === 2 && d17.missing === 1);
  check('quick add with calories only marks macros partial', d18.macrosPartial && !d17.macrosPartial);
  check('"logged everything" day is marked', d17.allLogged && !d18.allLogged);
  check('no meals, no days', dailyTotals([], products).length === 0);
}

// ---------- shares, label check, quick add ----------
{
  const s = macroShares({ protein: 25, fat: 10, carbs: 50 }); // 100 + 90 + 200 kcal
  check('macro shares by calories', near(s.protein, 100 / 390, 0.001) && near(s.fat, 90 / 390, 0.001) && near(s.carbs, 200 / 390, 0.001));
  check('macro shares of nothing are zero', macroShares({ protein: 0, fat: 0, carbs: 0 }).protein === 0);

  check('a consistent label passes', !labelLooksOff(yogurt.nutriments));
  check('calories far from macros look off', labelLooksOff({ energyKcal100g: 50, protein100g: 10, fat100g: 10, carbs100g: 30 }));
  check('fiber gets slack', !labelLooksOff({ energyKcal100g: 300, protein100g: 10, fat100g: 5, carbs100g: 70, fiber100g: 15 }));
  check('sugar alcohols get slack (sugar-free gum)',
    !labelLooksOff({ energyKcal100g: 190, protein100g: 0, fat100g: 0, carbs100g: 75, polyols100g: 65 })
    && labelLooksOff({ energyKcal100g: 190, protein100g: 0, fat100g: 0, carbs100g: 75 }));
  check('alcohol counts 7 kcal/g', !labelLooksOff({ energyKcal100g: 43, protein100g: 0.5, fat100g: 0, carbs100g: 3.6, alcohol100g: 3.9 }));
  check('near-zero foods are not flagged for rounding', !labelLooksOff({ energyKcal100g: 1, protein100g: 0.1, fat100g: 0, carbs100g: 0.5 }));
  check('label with missing macros is not judged', !labelLooksOff({ energyKcal100g: 999 }));

  check('quick add: calories only', JSON.stringify(quickAddNutrients({ kcal: 450 })) === '{"kcal":450}');
  check('quick add: calories from macros', quickAddNutrients({ protein: 20, fat: 10, carbs: 30 })?.kcal === 290);
  check('quick add: typed calories win over macros', quickAddNutrients({ kcal: 500, protein: 20 })?.kcal === 500);
  check('quick add: nothing given is refused', quickAddNutrients({}) === null);
  check('quick add: zero or absurd calories refused', quickAddNutrients({ kcal: 0 }) === null && quickAddNutrients({ kcal: 50000 }) === null);
  check('quick add: negative macro dropped', quickAddNutrients({ kcal: 100, fat: -3 })?.fat === undefined);
}

// ---------- settings and units ----------
{
  check('pounds on U.S. phones', defaultWeightUnit('en-US') === 'lb');
  check('kilograms in the U.K. and Canada', defaultWeightUnit('en-GB') === 'kg' && defaultWeightUnit('en-CA') === 'kg');
  check('kilograms when the locale is unknown', defaultWeightUnit(undefined) === 'kg' && defaultWeightUnit('xx') === 'kg');
  check('Spanish in the U.S. still pounds', defaultWeightUnit('es-US') === 'lb');

  const fresh = parseNutritionSettings(undefined, 'en-US');
  check('unanswered: enabled undefined, units by locale', fresh.enabled === undefined && fresh.weightUnit === 'lb');
  const saved = parseNutritionSettings({ enabled: true, weightUnit: 'kg', calorieGoal: 2200.4 }, 'en-US');
  check('saved choice kept over locale', saved.enabled === true && saved.weightUnit === 'kg' && saved.calorieGoal === 2200);
  const bad = parseNutritionSettings({ enabled: 'yes', weightUnit: 'stone', calorieGoal: 50 }, 'de-DE');
  check('bad fields dropped', bad.enabled === undefined && bad.weightUnit === 'kg' && bad.calorieGoal === undefined);

  check('lb to kg and back', near(toKg(150, 'lb'), 68.04, 0.01) && near(fromKg(toKg(150, 'lb'), 'lb'), 150, 1e-9) && toKg(70, 'kg') === 70);

  check('new install is asked', shouldAskNutrition(fresh, false));
  check('existing install with logs is not asked (stays off)', !shouldAskNutrition(fresh, true));
  check('answered: not asked again', !shouldAskNutrition({ ...fresh, enabled: false }, false));
}

// ---------- backup files ----------
{
  const base = { version: 2, exportedAt: 1, mappingVersion: 1, products: [], reactions: [], checkins: [] };
  const v2old = parseBundle({ ...base, eats: [eat('yog', 100, 1)] });
  check('a file from before nutrition still loads, with no settings', v2old.eats.length === 1 && v2old.nutrition === undefined);
  const withNut = parseBundle({
    ...base,
    eats: [eat('quickadd', 0, 1, { unscanned: true, nutrition: { kcal: 300, protein: 12 } })],
    checkins: [{ day: '2026-12-17', status: 'none', at: 1, allFood: true }],
    nutrition: { enabled: true, weightUnit: 'lb', calorieGoal: 2000 },
  });
  check('quick add and settings come through', withNut.eats[0].nutrition?.kcal === 300
    && withNut.nutrition?.enabled === true && withNut.nutrition.weightUnit === 'lb' && withNut.nutrition.calorieGoal === 2000);
  check('"logged everything" on a check-in comes through', withNut.checkins[0].allFood === true);
  let threw = false;
  try { parseBundle({ ...base, eats: [eat('x', 0, 1, { nutrition: { kcal: -5 } as never })] }); } catch { threw = true; }
  check('a malformed quick add is refused', threw);
  const v1 = parseBundle({ version: 1, exportedAt: 1, products: [], eats: [eat('yog', 100, 1)], reactions: [] });
  check('a version 1 file still loads', v1.version === 2 && v1.nutrition === undefined);
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
