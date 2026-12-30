// Turns USDA FoodData Central JSON downloads into the app's compact food
// file (see foods.ts). Used by scripts/build-foods.ts at build time, never in
// the app. Kept here so it's type-checked and testable.
//
// Inputs, from https://fdc.nal.usda.gov/download-datasets (all U.S. public
// domain): Foundation Foods, SR Legacy and FNDDS survey foods, as JSON.

import { MAPPING_VERSION } from './triggers';
import { usdaNameGroups, groupFractions, groupsRuledOutByName, wholeFood, type DishPart } from './foodGroups';
import { FOOD_NUTRIENTS, type FoodFile, type FoodNutrient, type RawFood } from './foods';

// ---------- the parts of FDC's JSON this reads ----------

export interface FdcNutrient { nutrient?: { id?: number; number?: string; unitName?: string }; amount?: number }
export interface FdcPortion {
  amount?: number; gramWeight?: number; modifier?: string; portionDescription?: string;
  measureUnit?: { name?: string; abbreviation?: string };
  sequenceNumber?: number;
}
export interface FdcInputFood {
  ingredientCode?: number; ingredientDescription?: string; ingredientWeight?: number;
  amount?: number; unit?: string; foodDescription?: string;
  inputFood?: { fdcId?: number; description?: string; foodCode?: string | number };
}
export interface FdcFood {
  fdcId: number;
  description: string;
  dataType?: string;
  ndbNumber?: number | string;
  foodCode?: number | string;
  foodNutrients?: FdcNutrient[];
  foodPortions?: FdcPortion[];
  inputFoods?: FdcInputFood[];
}

/** One downloaded file's foods, by which USDA dataset they come from. */
export interface FdcDataset { kind: 'foundation' | 'sr' | 'survey'; release: string; foods: FdcFood[] }

/** The foods array inside one of FDC's JSON files, whichever dataset it is. */
export function datasetFromJson(json: unknown, release: string): FdcDataset {
  const o = (json ?? {}) as Record<string, unknown>;
  if (Array.isArray(o.FoundationFoods)) return { kind: 'foundation', release, foods: o.FoundationFoods as FdcFood[] };
  if (Array.isArray(o.SRLegacyFoods)) return { kind: 'sr', release, foods: o.SRLegacyFoods as FdcFood[] };
  if (Array.isArray(o.SurveyFoods)) return { kind: 'survey', release, foods: o.SurveyFoods as FdcFood[] };
  throw new Error(`${release}: not a Foundation, SR Legacy or survey (FNDDS) JSON file`);
}

// ---------- nutrients ----------

// FDC nutrient numbers, in order of preference. Foundation foods often give
// energy only as Atwater factors (958 specific, 957 general).
const NUTRIENT_NUMBERS: Record<FoodNutrient, string[]> = {
  kcal: ['208', '958', '957'],
  protein: ['203'], fat: ['204'], carbs: ['205', '205.2'], fiber: ['291'],
  sugars: ['269', '269.3'], satFat: ['606'], sodium: ['307'], alcohol: ['221'], caffeine: ['262'],
};

const r1 = (x: number) => Math.round(x * 10) / 10;

export function nutrientsOf(food: FdcFood): (number | null)[] {
  const byNumber = new Map<string, number>();
  for (const n of food.foodNutrients ?? []) {
    const num = n.nutrient?.number;
    if (!num || typeof n.amount !== 'number' || !Number.isFinite(n.amount)) continue;
    // energy also comes in kJ under 268; skip anything not in kcal for the energy numbers
    if ((num === '208' || num === '957' || num === '958') && n.nutrient?.unitName && !/kcal/i.test(n.nutrient.unitName)) continue;
    if (!byNumber.has(num)) byNumber.set(num, n.amount);
  }
  return FOOD_NUTRIENTS.map(k => {
    for (const num of NUTRIENT_NUMBERS[k]) {
      const v = byNumber.get(num);
      if (v !== undefined) return r1(v);
    }
    return null;
  });
}

// ---------- portions ----------

/** "1-1/2", "1 1/2", "1/2", "2.5" at the start of a measure -> a number and the rest. */
export function splitLeadingAmount(text: string): { amount: number; rest: string } {
  const t = text.trim();
  // a fraction, with or without a whole number before it, then a plain number
  const f = /^(?:(\d+)[\s-]+)?(\d+)\/(\d+)\s*(.*)$/.exec(t);
  const d = f ? null : /^(\d+(?:\.\d+)?)\s*(.*)$/.exec(t);
  let amount: number, rest: string;
  if (f) {
    amount = (f[1] ? Number(f[1]) : 0) + (Number(f[3]) > 0 ? Number(f[2]) / Number(f[3]) : 0);
    rest = f[4];
  } else if (d) {
    amount = Number(d[1]); rest = d[2];
  } else return { amount: 1, rest: t };
  // "2 % milk" style text isn't an amount
  if (!(amount > 0) || /^%/.test(rest)) return { amount: 1, rest: t };
  return { amount, rest: rest.trim() };
}

const cleanUnit = (u: string) => u.replace(/\s+/g, ' ').replace(/^,\s*/, '').trim()
  .replace(/^quantity not specified$/i, 'usual serving')
  .replace(/^undetermined$/i, '');

const KEEP_S = /^(?:fl|oz|lbs?|nfs|ns|glass|mass|piece|grits|molasses|hummus|couscous|asparagus|brussels|swiss|series)$/i;
/** First word of a plural measure, made singular: "cups" -> "cup", "slices" -> "slice", "patties" -> "patty". */
function singular(w: string): string {
  if (KEEP_S.test(w) || !/s$/i.test(w) || w.length < 4) return w;
  if (/ies$/i.test(w)) return w.slice(0, -3) + 'y';
  if (/(?:ches|shes|xes|sses)$/i.test(w)) return w.slice(0, -2);
  const irregular: Record<string, string> = { leaves: 'leaf', loaves: 'loaf', halves: 'half' };
  if (irregular[w.toLowerCase()]) return irregular[w.toLowerCase()];
  return w.slice(0, -1);
}

/** USDA's household measures for a food, each scaled to one unit. */
export function portionsOf(food: FdcFood, kind: FdcDataset['kind']): [string, number][] {
  const out: [string, number][] = [];
  const seen = new Set<string>();
  const list = [...(food.foodPortions ?? [])].sort((a, b) => (a.sequenceNumber ?? 0) - (b.sequenceNumber ?? 0));
  for (const p of list) {
    if (!(typeof p.gramWeight === 'number' && p.gramWeight > 0)) continue;
    let amount = typeof p.amount === 'number' && p.amount > 0 ? p.amount : 1;
    let unit: string;
    if (kind === 'survey' || (p.portionDescription && !p.modifier)) {
      const s = splitLeadingAmount(p.portionDescription ?? '');
      amount = s.amount; unit = s.rest;
    } else {
      const mu = p.measureUnit?.name && !/undetermined/i.test(p.measureUnit.name) ? p.measureUnit.name : '';
      unit = [mu, p.modifier ?? ''].filter(Boolean).join(mu && p.modifier ? ', ' : '');
      // SR puts the whole measure in modifier, sometimes with its own leading amount
      const s = splitLeadingAmount(unit);
      if (s.amount !== 1 || /^\d/.test(unit)) { amount *= s.amount; unit = s.rest; }
    }
    unit = cleanUnit(unit);
    // "1-1/2 cups" is stored per cup
    if (amount !== 1) unit = unit.replace(/^([a-z]+)/i, w => singular(w));
    if (!unit || unit.length > 48 || /^(?:g|gram|grams|oz)$/i.test(unit)) continue;
    const key = unit.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([unit, r1(p.gramWeight / amount)]);
    if (out.length >= 8) break;
  }
  return out;
}

// ---------- FODMAP sugars USDA measured ----------

/** A nutrient's amount per 100 g by FDC number, when the food has it. */
function amountOf(food: FdcFood, num: string): number | undefined {
  for (const n of food.foodNutrients ?? []) if (n.nutrient?.number === num && typeof n.amount === 'number' && Number.isFinite(n.amount)) return n.amount;
  return undefined;
}

/** Lactose (FDC 213), fructose (212) and glucose (211), g per 100 g, where USDA measured them. */
export function sugarsOf(food: FdcFood): { lactose?: number; fructose?: number; glucose?: number } {
  return { lactose: amountOf(food, '213'), fructose: amountOf(food, '212'), glucose: amountOf(food, '211') };
}

// A dairy food USDA measured with less than this much lactose (g/100 g) is
// a low-lactose one (hard cheese, butter); one with this much or more holds it.
const LACTOSE_MIN = 1;
const ALCOHOL_MIN = 0.5;

/**
 * A single food's groups: by name, then lactose set by USDA's own lactose
 * figure where it has one, so a cheese or milk the name rules guess wrong
 * about follows the measurement.
 */
export function singleFoodGroups(food: FdcFood): string[] {
  const groups = new Set(usdaNameGroups(food.description));
  const { lactose } = sugarsOf(food);
  if (groups.has('milk') && lactose !== undefined && !/lactose.?(?:free|reduced)/i.test(food.description)) {
    if (lactose >= LACTOSE_MIN) groups.add('lactose');
    else groups.delete('lactose');
  }
  // alcohol by USDA's own figure where it has one: a name like "Fruit
  // cocktail" or "Whiskey sour mix" holds none (under 0.5 g/100 g, about the
  // US line for "non-alcoholic", 0.5% by volume)
  const alcohol = amountOf(food, '221');
  if (alcohol !== undefined && alcohol < ALCOHOL_MIN) groups.delete('alcohol');
  return [...groups].sort();
}

// ---------- trigger groups ----------

export interface DishCheck {
  dishes: number;               // survey foods with an ingredient list
  allWeighted: number;          // ...where every ingredient has a gram weight
  someWeighted: number;         // ...where only some do
  noneWeighted: number;
  ingredients: number;
  weightedIngredients: number;
  examples: { name: string; parts: { name: string; grams: number | null }[] }[];
}

const gramsOfInput = (i: FdcInputFood): number | null => {
  if (typeof i.ingredientWeight === 'number' && i.ingredientWeight > 0) return i.ingredientWeight;
  if (typeof i.amount === 'number' && i.amount > 0 && /^(?:g|gm|grams?)$/i.test(i.unit ?? '')) return i.amount;
  return null;
};

/** Build the app's food file from FDC datasets, and report on the survey dishes' ingredient weights. */
/**
 * How the name rules for lactose and excess fructose agree with USDA's own
 * sugar figures, over single foods that have them (for the build report).
 */
export interface SugarCheck {
  lactose: { measured: number; tagged: number; taggedLow: number; untaggedHigh: number };
  fructose: { measured: number; tagged: number; taggedNoExcess: number; untaggedExcess: number; examples: string[] };
}

export function buildFoodFile(datasets: FdcDataset[], built: string): { file: FoodFile; check: DishCheck; groupCounts: Record<string, number>; sugars: SugarCheck } {
  const kindIndex = { foundation: 0, sr: 1, survey: 2 } as const;
  // ingredient codes: SR NDB numbers and FNDDS food codes
  const byNdb = new Map<string, FdcFood>();
  const byFoodCode = new Map<string, FdcFood>();
  for (const d of datasets) for (const f of d.foods) {
    if (d.kind === 'sr' && f.ndbNumber != null) byNdb.set(String(f.ndbNumber), f);
    if (d.kind === 'survey' && f.foodCode != null) byFoodCode.set(String(f.foodCode), f);
  }

  const memo = new Map<number, Record<string, number>>();
  const visiting = new Set<number>();
  const check: DishCheck = { dishes: 0, allWeighted: 0, someWeighted: 0, noneWeighted: 0, ingredients: 0, weightedIngredients: 0, examples: [] };

  const groupsOf = (f: FdcFood): Record<string, number> => {
    const hit = memo.get(f.fdcId);
    if (hit) return hit;
    const inputs = f.inputFoods ?? [];
    let res: Record<string, number>;
    if (!inputs.length || visiting.has(f.fdcId)) {
      res = wholeFood(singleFoodGroups(f));
    } else {
      visiting.add(f.fdcId);
      const parts: (DishPart & { name: string; known: boolean })[] = inputs.map(i => {
        const code = i.ingredientCode != null ? String(i.ingredientCode) : '';
        const sub = byFoodCode.get(code) ?? byNdb.get(code);
        const name = i.ingredientDescription ?? i.foodDescription ?? i.inputFood?.description ?? '';
        const g = gramsOfInput(i);
        // an ingredient that is itself a dish brings its own shares, not 100% of each group
        const groups = sub && sub.fdcId !== f.fdcId ? groupsOf(sub) : usdaNameGroups(name);
        return { name, grams: g ?? 0, known: g !== null, groups };
      });
      visiting.delete(f.fdcId);
      const nKnown = parts.filter(p => p.known).length;
      if (nKnown === parts.length) {
        res = groupFractions(parts);
      } else {
        // some weights missing: every group present, shares unknown (counted as the whole dish)
        res = wholeFood([...new Set([...parts.flatMap(p => (Array.isArray(p.groups) ? p.groups : Object.keys(p.groups))), ...usdaNameGroups(f.description)])]);
      }
      // groups a dish's own name rules out, whatever USDA's recipe lists
      const drop = groupsRuledOutByName(f.description);
      if (drop.length) res = Object.fromEntries(Object.entries(res).filter(([g]) => !drop.includes(g)));
    }
    memo.set(f.fdcId, res);
    return res;
  };

  const countDish = (f: FdcFood) => {
    const inputs = f.inputFoods ?? [];
    const known = inputs.filter(i => gramsOfInput(i) !== null).length;
    check.dishes++;
    check.ingredients += inputs.length;
    check.weightedIngredients += known;
    if (known === inputs.length) check.allWeighted++;
    else if (known > 0) check.someWeighted++;
    else check.noneWeighted++;
    if (inputs.length >= 3 && check.examples.length < 3 && /burger|sandwich|pizza|burrito|lasagna/i.test(f.description))
      check.examples.push({
        name: f.description,
        parts: inputs.map(i => ({ name: i.ingredientDescription ?? i.foodDescription ?? i.inputFood?.description ?? '', grams: gramsOfInput(i) })),
      });
  };

  const groupKeys: string[] = [];
  const gIndex = new Map<string, number>();
  const groupCounts: Record<string, number> = {};
  const foods: RawFood[] = [];
  for (const d of datasets) {
    for (const f of d.foods) {
      if (!f.description || typeof f.fdcId !== 'number') continue;
      const groups = groupsOf(f);
      if (d.kind === 'survey' && f.inputFoods?.length) countDish(f);
      const pairs: number[] = [];
      for (const [g, share] of Object.entries(groups).sort()) {
        let gi = gIndex.get(g);
        if (gi === undefined) { gi = groupKeys.length; groupKeys.push(g); gIndex.set(g, gi); }
        pairs.push(gi, Math.max(1, Math.round(share * 1000)));
        groupCounts[g] = (groupCounts[g] ?? 0) + 1;
      }
      foods.push([f.fdcId, kindIndex[d.kind], f.description.trim(), nutrientsOf(f), portionsOf(f, d.kind), pairs]);
    }
  }
  const sugars: SugarCheck = {
    lactose: { measured: 0, tagged: 0, taggedLow: 0, untaggedHigh: 0 },
    fructose: { measured: 0, tagged: 0, taggedNoExcess: 0, untaggedExcess: 0, examples: [] },
  };
  for (const d of datasets) for (const f of d.foods) {
    if (!f.description || f.inputFoods?.length) continue;
    const g = singleFoodGroups(f);
    const { lactose, fructose, glucose } = sugarsOf(f);
    if (lactose !== undefined && g.includes('milk')) {
      sugars.lactose.measured++;
      if (g.includes('lactose')) { sugars.lactose.tagged++; if (lactose < LACTOSE_MIN) sugars.lactose.taggedLow++; }
      else if (lactose >= LACTOSE_MIN) sugars.lactose.untaggedHigh++;
    }
    if (fructose !== undefined && glucose !== undefined) {
      sugars.fructose.measured++;
      // excess: at least 0.5 g more fructose than glucose per 100 g
      const excess = fructose - glucose >= 0.5;
      if (g.includes('fructose')) { sugars.fructose.tagged++; if (!excess) sugars.fructose.taggedNoExcess++; }
      else if (excess && fructose >= 2) {
        sugars.fructose.untaggedExcess++;
        if (sugars.fructose.examples.length < 15) sugars.fructose.examples.push(`${f.description} (${fructose} fructose, ${glucose} glucose)`);
      }
    }
  }
  return {
    file: {
      v: 1, mappingVersion: MAPPING_VERSION, built, releases: datasets.map(d => d.release),
      nutrients: [...FOOD_NUTRIENTS], groups: groupKeys, foods,
    },
    check, groupCounts, sugars,
  };
}
