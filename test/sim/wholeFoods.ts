// Synthetic users who eat whole foods and simple home dishes by their USDA
// names, for testing the FODMAP subgroups and leftovers. A food's groups come
// from a mapping function passed in (usdaNameGroups, from this branch or an
// older one), so the same users can be run through two mappings.
//
// What sets symptoms off is decided here, from what each food is known to
// hold (FOOD_TRUTH), never from the mapping: a mapping that misses a group
// misses the trigger, as it would for a real person.
import type { EatEvent, ReactionEvent, CheckIn, SymptomKey } from '../../src/types';
import { mulberry } from './simulate';

const HOUR = 3600_000, DAY = 24 * HOUR;

/** What a food holds, for deciding reactions: the FODMAP subgroups, dairy and wheat protein. */
export type Truth = 'lactose' | 'milk_protein' | 'gluten' | 'fructans' | 'fructose' | 'sorbitol' | 'mannitol' | 'gos';

// USDA names (from the bundled food file), a usual serving in grams, and what
// each food holds per Barrett & Gibson 2012 (table 1) and Gibson & Shepherd 2010.
export const FOOD_TRUTH: [string, number, Truth[]][] = [
  ['Milk, whole, 3.25% milkfat, with added vitamin D', 240, ['lactose', 'milk_protein']],
  ['Milk, lactose free, reduced fat (2%)', 240, ['milk_protein']],
  ['Yogurt, Greek, plain, whole milk', 170, ['lactose', 'milk_protein']],
  ['Cheese, cottage, creamed, large or small curd', 110, ['lactose', 'milk_protein']],
  ['Ice creams, vanilla', 70, ['lactose', 'milk_protein']],
  ['Cheese, cheddar', 30, ['milk_protein']],
  ['Butter, salted', 10, ['milk_protein']],
  ['Bread, whole-wheat, commercially prepared', 60, ['gluten', 'fructans']],
  ['Pasta, cooked, enriched, without added salt', 200, ['gluten', 'fructans']],
  ['Bread, gluten-free, white, made with tapioca starch and brown rice flour', 60, []],
  ['Rice, white, long-grain, regular, cooked, enriched, with salt', 180, []],
  ['Oats, whole grain, rolled, old fashioned', 40, []],
  ['Onions, raw', 40, ['fructans']],
  ['Garlic, raw', 6, ['fructans']],
  ['Apples, raw, gala, with skin (Includes foods for USDA\'s Food Distribution Program)', 180, ['fructose', 'sorbitol']],
  ['Pears, raw, bartlett', 170, ['fructose', 'sorbitol']],
  ['Mangos, raw', 165, ['fructose']],
  ['Peaches, yellow, raw', 150, ['sorbitol']],
  ['Plums, raw', 66, ['sorbitol']],
  ['Avocados, raw, all commercial varieties', 50, ['sorbitol']],
  ['Mushrooms, white, raw', 70, ['mannitol']],
  ['Cauliflower, raw', 100, ['mannitol']],
  ['Bananas, raw', 120, []],
  ['Strawberries, raw', 150, []],
  ['Oranges, raw, navels', 140, []],
  ['Carrots, raw', 60, []],
  ['Potatoes, boiled, cooked without skin, flesh, with salt', 170, []],
  ['Tomatoes, red, ripe, raw, year round average', 120, []],
  ['Lettuce, cos or romaine, raw', 50, []],
  ['Cucumber, with peel, raw', 50, []],
  ['Eggs, Grade A, Large, egg whole', 100, []],
  ['Chicken, broilers or fryers, breast, meat only, cooked, roasted', 120, []],
  ['Beef, ground, 85% lean meat / 15% fat, patty, cooked, broiled', 110, []],
  ['Fish, salmon, Atlantic, farmed, cooked, dry heat', 120, []],
  ['Tofu, raw, firm, prepared with calcium sulfate', 120, []],
  ['Lentils, mature seeds, cooked, boiled, without salt', 150, ['gos']],
  ['Peanut butter, smooth style, with salt (Includes foods for USDA\'s Food Distribution Program)', 32, []],
  ['Oil, olive, extra virgin', 10, []],
];

const idx = (prefix: string) => {
  const i = FOOD_TRUTH.findIndex(f => f[0].startsWith(prefix));
  if (i < 0) throw new Error(`no food ${prefix}`);
  return i;
};

/** Meals by slot: each a list of foods (by name prefix). Dinners and lunches can be cooked dishes. */
const BREAKFAST = [
  ['Milk, whole', 'Oats'], ['Milk, lactose free', 'Oats'], ['Yogurt', 'Strawberries'], ['Yogurt', 'Apples'],
  ['Bread, whole-wheat', 'Butter'], ['Bread, gluten-free', 'Peanut butter'], ['Eggs', 'Bread, whole-wheat'],
  ['Eggs', 'Potatoes'], ['Cheese, cottage', 'Peaches'], ['Bananas', 'Peanut butter'], ['Oats', 'Mangos'],
];
const LUNCH = [
  ['Bread, whole-wheat', 'Cheese, cheddar', 'Lettuce'], ['Bread, gluten-free', 'Chicken', 'Lettuce'],
  ['Rice', 'Chicken', 'Carrots'], ['Lentils', 'Rice', 'Onions'], ['Potatoes', 'Beef', 'Cucumber'],
  ['Pasta', 'Tomatoes', 'Garlic'], ['Rice', 'Tofu', 'Mushrooms'], ['Lettuce', 'Avocados', 'Eggs'],
  ['Bread, gluten-free', 'Avocados', 'Tomatoes'],
];
const DINNER = [
  ['Pasta', 'Beef', 'Onions', 'Garlic'], ['Rice', 'Fish, salmon', 'Cauliflower'], ['Potatoes', 'Chicken', 'Mushrooms'],
  ['Rice', 'Beef', 'Carrots'], ['Pasta', 'Cheese, cheddar', 'Butter'], ['Rice', 'Tofu', 'Onions', 'Garlic'],
  ['Potatoes', 'Fish, salmon', 'Lettuce'], ['Rice', 'Chicken', 'Tomatoes', 'Onions'], ['Lentils', 'Potatoes', 'Garlic'],
];
const SNACK = [['Apples'], ['Pears'], ['Bananas'], ['Oranges'], ['Plums'], ['Ice creams'], ['Cheese, cheddar'], ['Strawberries'], ['Yogurt']];
const SLOTS: [number, string[][], boolean][] = [[8, BREAKFAST, false], [12.5, LUNCH, true], [15.5, SNACK, false], [19, DINNER, true]];
const SLOT_FOODS = SLOTS.map(([h, list, cooked]) => [h, list.map(m => m.map(idx)), cooked] as const);

export interface WholeScenario {
  trigger?: Truth | 'leftover';   // what sets symptoms off
  thresh: number;                 // grams of foods holding it in a meal (for leftover: days since cooking)
  pTrig: number;
  sym: SymptomKey;
  bgPerDay: number;
  days: number;
  checkinProb: number;
  leftoverShare: number;          // share of cooked lunches and dinners eaten 1-3 days after cooking
}

export const WHOLE_BASE: WholeScenario = {
  thresh: 1, pTrig: 0.8, sym: 'bloating', bgPerDay: 0.12, days: 60, checkinProb: 0.8, leftoverShare: 0.35,
};

/**
 * One user's logs. `groupsOf` maps a USDA name to its trigger groups; each
 * food is logged as its own entry in the sitting, by grams, as the food search
 * logs it. Portions vary from 0.6 to 1.6 times the usual.
 */
export function simulateWholeFoods(seed: number, s: WholeScenario, groupsOf: (name: string) => string[]) {
  const r = mulberry(seed);
  const t0 = Date.parse('2026-06-01T00:00:00');
  const eats: EatEvent[] = []; const reactions: ReactionEvent[] = []; const checkins: CheckIn[] = [];
  const memo = new Map<string, string[]>();
  const gOf = (n: string) => { let g = memo.get(n); if (!g) memo.set(n, (g = groupsOf(n))); return g; };
  for (let d = 0; d < s.days; d++) {
    const dayStart = t0 + d * DAY;
    let any = false;
    for (const [h, meals, cookable] of SLOT_FOODS) {
      const meal = meals[Math.floor(r() * meals.length)];
      const ts = dayStart + (h + (r() - 0.5)) * HOUR;
      const age = cookable && r() < s.leftoverShare ? 1 + Math.floor(r() * 3) : 0;
      const truthGrams: Record<string, number> = {};
      meal.forEach((fi, k) => {
        const [name, usual, truth] = FOOD_TRUTH[fi];
        const grams = Math.round(usual * (0.6 + r()) * 10) / 10;
        for (const t of truth) truthGrams[t] = (truthGrams[t] ?? 0) + grams;
        const exposures = Object.fromEntries(gOf(name).map(g => [g, grams]));
        eats.push({
          barcode: `usda:${fi}`, productName: name, timestamp: ts + k * 60_000, portionGrams: grams, exposures,
          ...(age ? { cookedAt: ts - age * DAY } : {}),
        });
      });
      const hit = s.trigger === 'leftover' ? age >= s.thresh : !!s.trigger && (truthGrams[s.trigger] ?? 0) >= s.thresh;
      if (hit && r() < s.pTrig) {
        reactions.push({ timestamp: ts + (1 + r() * 4) * HOUR, symptom: s.sym, severity: 2 });
        any = true;
      }
    }
    if (r() < s.bgPerDay) { reactions.push({ timestamp: dayStart + (9 + r() * 13) * HOUR, symptom: s.sym, severity: 1 }); any = true; }
    if (r() < s.checkinProb) checkins.push({ day: new Date(dayStart + 12 * HOUR).toISOString().slice(0, 10), status: any ? 'some' : 'none', at: dayStart + 22 * HOUR });
  }
  return { eats, reactions, checkins };
}
