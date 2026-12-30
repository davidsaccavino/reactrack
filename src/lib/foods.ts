// Generic foods from USDA FoodData Central, bundled with the app, searched
// on the device. Open Food Facts allows only about 10 searches a minute, so
// it stays for barcodes; typing a food's name searches this list instead,
// offline and as you type.
//
// The file is built by scripts/build-foods.ts. Pure functions here, apart
// from loadFoods(), which fetches the file once.

import type { EatEvent, FoodRef, MealNutrients, Recipe, RecipeItem } from '../types';

export const FOODS_FILE = 'foods/usda-foods-v1.json';

/** Nutrients kept per 100 g, in this order in the file. */
export const FOOD_NUTRIENTS = ['kcal', 'protein', 'fat', 'carbs', 'fiber', 'sugars', 'satFat', 'sodium', 'alcohol', 'caffeine'] as const;
export type FoodNutrient = typeof FOOD_NUTRIENTS[number];

export type FoodSource = 'foundation' | 'sr' | 'survey';
const SOURCES: FoodSource[] = ['foundation', 'sr', 'survey'];

/** A measure for a food: "cup, chopped" weighing 160 g. */
export interface Portion { unit: string; grams: number }

export interface GenericFood {
  id: string;                 // FoodData Central id
  source: FoodSource;
  name: string;
  per100: Partial<Record<FoodNutrient, number>>;  // grams, except kcal and sodium and caffeine (mg)
  portions: Portion[];        // USDA's household measures, one unit each
  groups: Record<string, number>;  // share of its mass in each trigger group (0-1)
  mv?: number;                // the file's mapping version
}

/** One food in the file: [id, source, name, nutrients per 100 g, portions, groups]. */
export type RawFood = [number, number, string, (number | null)[], [string, number][], number[]];

export interface FoodFile {
  v: 1;
  mappingVersion: number;     // triggers.ts MAPPING_VERSION the groups were mapped with
  built: string;              // YYYY-MM-DD
  releases: string[];         // the USDA files it was built from
  nutrients: string[];        // FOOD_NUTRIENTS, as written
  groups: string[];           // group keys; foods give [index, share x 1000] pairs
  foods: RawFood[];
}

export function decodeFoods(file: FoodFile): GenericFood[] {
  if (!file || file.v !== 1 || !Array.isArray(file.foods)) throw new Error('Unknown food file');
  const nIdx = FOOD_NUTRIENTS.map(k => file.nutrients.indexOf(k));
  return file.foods.map(([id, src, name, n, portions, g]) => {
    const per100: GenericFood['per100'] = {};
    FOOD_NUTRIENTS.forEach((k, i) => {
      const v = nIdx[i] >= 0 ? n[nIdx[i]] : null;
      if (typeof v === 'number' && Number.isFinite(v)) per100[k] = v;
    });
    const groups: Record<string, number> = {};
    for (let i = 0; i + 1 < g.length; i += 2) groups[file.groups[g[i]]] = g[i + 1] / 1000;
    return {
      id: String(id), source: SOURCES[src] ?? 'sr', name, per100,
      portions: portions.map(([unit, grams]) => ({ unit, grams })),
      groups, mv: file.mappingVersion,
    };
  });
}

// ---------- search ----------

const STOP = new Set(['and', 'or', 'with', 'without', 'in', 'of', 'the', 'a', 'an', 'to', 'for', 'from', 'ns', 'nfs']);
// Everyday words for what USDA calls something else.
const SYNONYMS: Record<string, string> = {
  ketchup: 'catsup', soda: 'carbonated', pop: 'carbonated', fries: 'french',
  yoghurt: 'yogurt', donut: 'doughnut',
  zucchini: 'squash', courgette: 'squash', aubergine: 'eggplant', prawn: 'shrimp',
};

/** Rough singular, so "eggs" finds "Egg" and "tomatoes" finds "Tomato". */
export function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && /(?:oes|ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

export function tokens(text: string): string[] {
  return text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9%]+/).filter(t => t && !STOP.has(t)).map(stem);
}

export interface FoodIndex {
  foods: GenericFood[];
  words: string[];            // every word in a name, sorted
  postings: Int32Array[];     // per word: the foods whose names have it
  head: string[][];           // per food: the words before its first comma
  nameLen: Uint16Array;
}

export function buildIndex(foods: GenericFood[]): FoodIndex {
  const byWord = new Map<string, number[]>();
  const head: string[][] = [];
  const nameLen = new Uint16Array(foods.length);
  foods.forEach((f, i) => {
    const ws = new Set(tokens(f.name));
    for (const w of ws) {
      let l = byWord.get(w);
      if (!l) byWord.set(w, (l = []));
      l.push(i);
    }
    head.push(tokens(f.name.split(',')[0]));
    nameLen[i] = Math.min(f.name.length, 65535);
  });
  const words = [...byWord.keys()].sort();
  return { foods, words, postings: words.map(w => Int32Array.from(byWord.get(w)!)), head, nameLen };
}

/** First index in sorted `words` that is >= w. */
function lowerBound(words: string[], w: string): number {
  let lo = 0, hi = words.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (words[m] < w) lo = m + 1; else hi = m; }
  return lo;
}

export interface SearchHit { food: GenericFood; score: number }

/**
 * Foods whose names have every word typed, each word as the start of a
 * word in the name ("chick bre" finds "Chicken, breast"). Ranked: the
 * person's own foods first (`boost`, by food id), then names that start with
 * what was typed, then short, plain names before long, specific ones.
 */
export function searchFoods(ix: FoodIndex, query: string, boost: Map<string, number> = new Map(), limit = 30): SearchHit[] {
  const raw = query.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9%]+/).filter(t => t && !STOP.has(t));
  if (!raw.length) return [];
  // Each typed word as the prefixes it may match. The last word may be half
  // typed, so it's tried as typed as well as cut down to its stem ("bananas"
  // finds "banana", "chick" still finds "chicken").
  const qs = raw.map((t, i) => {
    const s = SYNONYMS[t] ?? t;
    return i === raw.length - 1 && stem(s) !== s ? [s, stem(s)] : [stem(s)];
  });
  const n = ix.foods.length;
  const count = new Uint8Array(n);
  const stamp = new Int32Array(n).fill(-1);
  let cands: number[] = [];
  qs.forEach((alts, qi) => {
    const next: number[] = [];
    for (const q of alts) {
      for (let w = lowerBound(ix.words, q); w < ix.words.length && ix.words[w].startsWith(q); w++) {
        for (const f of ix.postings[w]) {
          if (stamp[f] === qi) continue;
          if (qi > 0 && count[f] !== qi) continue;
          stamp[f] = qi;
          count[f]++;
          if (qi === qs.length - 1) next.push(f);
        }
      }
    }
    if (qi === qs.length - 1) cands = next;
  });
  const hits: SearchHit[] = [];
  const phrase = raw.join(' ');
  const q0 = qs[0][qs[0].length - 1];
  const startsAny = (w: string | undefined) => !!w && qs.some(alts => alts.some(q => w.startsWith(q)));
  for (const i of cands) {
    const f = ix.foods[i];
    const name = f.name.toLowerCase();
    const h = ix.head[i];
    let score = 0;
    // the food is a kind of what was typed: "Bread, white" for "white bread"
    if (h[0]?.startsWith(q0)) score += 40;
    else if (startsAny(h[0])) score += 30;
    if (h[0] === q0) score += 20;
    // the part before the first comma is just what was typed: "Rice, white" before "Rice milk"
    if (h.length === qs.length && h.every(startsAny)) score += 15;
    if (startsAny(h[0]) && qs.every(alts => h.some(w => alts.some(q => w.startsWith(q))))) score += 25;
    if (name.startsWith(phrase)) score += 30;
    if (/\braw\b/.test(name)) score += 4;           // the plain food, before its cooked versions
    if (f.source === 'foundation') score += 3;
    score -= Math.min(40, ix.nameLen[i] * 0.35);
    score += boost.get(f.id) ?? 0;
    hits.push({ food: f, score });
  }
  hits.sort((a, b) => b.score - a.score || a.food.name.length - b.food.name.length);
  return hits.slice(0, limit);
}

/** The person's recent and frequent foods, as a search boost by food id. */
export function personalBoost(eats: readonly EatEvent[], now = Date.now()): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of eats) {
    if (e.food?.source !== 'usda') continue;
    const days = Math.max(0, (now - e.timestamp) / 86_400_000);
    const add = 40 * Math.exp(-days / 30);
    out.set(e.food.id, Math.min(150, (out.get(e.food.id) ?? 0) + add + 20));
  }
  return out;
}

// ---------- amounts ----------

const NO_PLURAL = new Set(['medium', 'small', 'large', 'regular', 'jumbo', 'extra', 'oz', 'fl', 'tbsp', 'tsp', 'lb', 'g', 'ml', 'nlea', 'quantity', 'serving(s)', 'cubic']);
const IRREGULAR: Record<string, string> = { glass: 'glasses', leaf: 'leaves', loaf: 'loaves', half: 'halves', knife: 'knives', dash: 'dashes', box: 'boxes', pinch: 'pinches', sandwich: 'sandwiches', peach: 'peaches', patty: 'patties', berry: 'berries' };

/** "cup, chopped" -> "cups, chopped" for amounts other than one. */
export function pluralUnit(unit: string, amount: number): string {
  if (amount > 0 && amount <= 1) return unit;
  const m = /^([a-z]+)(.*)$/i.exec(unit);
  if (!m) return unit;
  const [, w, rest] = m;
  const lw = w.toLowerCase();
  if (IRREGULAR[lw]) return IRREGULAR[lw] + rest;
  if (NO_PLURAL.has(lw) || w.length < 3 || lw.endsWith('s')) return unit;
  const pl = (/(?:ch|sh|x)$/.test(lw) ? `${w}es` : /[^aeiou]y$/.test(lw) ? `${w.slice(0, -1)}ies` : `${w}s`);
  return pl + rest;
}

const FRACTIONS: [number, string][] = [[0.25, '¼'], [0.33, '⅓'], [0.5, '½'], [0.67, '⅔'], [0.75, '¾']];

/** 1.5 -> "1½", 0.25 -> "¼", 2.4 -> "2.4". */
export function fmtAmount(x: number): string {
  if (!(x > 0)) return '0';
  const whole = Math.floor(x), frac = x - whole;
  if (frac < 0.02) return String(whole);
  const f = FRACTIONS.find(([v]) => Math.abs(v - frac) < 0.02);
  if (f) return `${whole || ''}${f[1]}`;
  return String(Math.round(x * 10) / 10);
}

/** "1½ cups, chopped", "120 g". */
export function amountText(amount: number, unit: string): string {
  if (unit === 'g' || unit === 'oz') return `${fmtAmount(amount)} ${unit}`;
  return `${fmtAmount(amount)} ${pluralUnit(unit, amount)}`;
}

/** "1.5" or "1½" or "1 1/2" -> 1.5; NaN when it isn't an amount. */
export function parseAmount(s: string): number {
  const t = s.trim().replace(/¼/g, ' 1/4').replace(/⅓/g, ' 1/3').replace(/½/g, ' 1/2').replace(/⅔/g, ' 2/3').replace(/¾/g, ' 3/4').trim();
  const m = /^(\d+(?:\.\d+)?)?\s*(?:(\d+)\/(\d+))?$/.exec(t);
  if (!m || (!m[1] && !m[2])) return Number(t.replace(',', '.'));
  return (m[1] ? Number(m[1]) : 0) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
}

export const OZ = 28.349523125;

/** Every measure the picker offers for a food: USDA's, then grams and ounces. */
export function measures(food: { portions: Portion[] }, weightUnit: 'lb' | 'kg' = 'kg'): Portion[] {
  const own = food.portions.filter(p => p.grams > 0);
  const weight: Portion[] = weightUnit === 'lb' ? [{ unit: 'oz', grams: OZ }, { unit: 'g', grams: 1 }] : [{ unit: 'g', grams: 1 }, { unit: 'oz', grams: OZ }];
  return [...own, ...weight];
}

/** What to preselect: the amount the person used last time, else USDA's first measure, else 100 g. */
export function defaultAmount(food: GenericFood, eats: readonly EatEvent[], weightUnit: 'lb' | 'kg' = 'kg'): { amount: number; unit: string } {
  const last = eats.find(e => e.food?.source === 'usda' && e.food.id === food.id);
  const opts = measures(food, weightUnit);
  if (last?.food && opts.some(o => o.unit === last.food!.unit)) return { amount: last.food.amount, unit: last.food.unit };
  const first = food.portions.find(p => p.grams > 0 && !/quantity not specified/i.test(p.unit)) ?? food.portions[0];
  if (first) return { amount: 1, unit: first.unit };
  return weightUnit === 'lb' ? { amount: 4, unit: 'oz' } : { amount: 100, unit: 'g' };
}

export function gramsFor(food: { portions: Portion[] }, amount: number, unit: string): number {
  if (unit === 'g') return amount;
  if (unit === 'oz') return amount * OZ;
  const p = food.portions.find(x => x.unit === unit);
  return p ? amount * p.grams : 0;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/** Calories and macros for `grams` of a food. */
export function foodNutrients(food: GenericFood, grams: number): MealNutrients {
  const f = grams / 100;
  const v = (k: FoodNutrient) => (food.per100[k] !== undefined ? round1(food.per100[k]! * f) : undefined);
  let kcal = food.per100.kcal;
  if (kcal === undefined && food.per100.protein !== undefined && food.per100.carbs !== undefined && food.per100.fat !== undefined)
    kcal = 4 * food.per100.protein + 4 * food.per100.carbs + 9 * food.per100.fat;
  const out: MealNutrients = { kcal: Math.round((kcal ?? 0) * f) };
  for (const k of ['protein', 'fat', 'carbs', 'fiber', 'sugars'] as const) {
    const x = v(k);
    if (x !== undefined) out[k] = x;
  }
  return out;
}

/** Add meals' nutrients; a macro is kept only when every part has it. */
export function sumNutrients(parts: MealNutrients[]): MealNutrients {
  const out: MealNutrients = { kcal: 0 };
  for (const k of ['protein', 'fat', 'carbs', 'fiber', 'sugars'] as const) {
    if (parts.length && parts.every(p => p[k] !== undefined)) out[k] = round1(parts.reduce((a, p) => a + p[k]!, 0));
  }
  out.kcal = Math.round(parts.reduce((a, p) => a + p.kcal, 0));
  return out;
}

export function scaleNutrients(n: MealNutrients, k: number): MealNutrients {
  const out: MealNutrients = { kcal: Math.round(n.kcal * k) };
  for (const key of ['protein', 'fat', 'carbs', 'fiber', 'sugars'] as const) if (n[key] !== undefined) out[key] = round1(n[key]! * k);
  return out;
}

/**
 * Grams of each trigger group in `grams` of a food, from the share of its mass
 * each group makes up. The meal then counts like a scanned product: for the
 * groups it holds, by amount, and as free of every other group.
 */
export function foodExposures(groups: Record<string, number>, grams: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const g of Object.keys(groups).sort()) {
    if (!(groups[g] > 0)) continue;
    out[g] = Math.max(0.001, Math.round(groups[g] * grams * 1000) / 1000);
  }
  return out;
}

/**
 * Groups whose share is only a guess: a food that the file marks as all of two
 * or more groups at once is a mixed food matched by its name, not by weighed
 * ingredients. ("Oil, corn" is wrongly caught too; it then just counts without
 * an amount.)
 */
export function roughGroups(groups: Record<string, number>): string[] {
  const whole = Object.keys(groups).filter(g => groups[g] >= 0.999).sort();
  return whole.length >= 2 ? whole : [];
}

/**
 * Additives that USDA's generic records never list. A pizza or a takeout bowl
 * from the food list is USDA's standard recipe: it says what foods are in it,
 * not whether the restaurant or brand used MSG, a sweetener or a gum. A meal
 * from the food list counts for an additive it does list, but never as free
 * of one.
 */
export const ADDITIVE_GROUPS: ReadonlySet<string> = new Set([
  'msg', 'artificial_sweeteners', 'emulsifiers', 'gums', 'carrageenan', 'sulfites', 'nitrites',
  'benzoates', 'sorbates', 'propionates', 'azo_dyes', 'bha_bht', 'phosphates',
]);

/** The rough groups of a meal from the food search (stored, or worked out for older meals). */
export function roughOf(e: EatEvent): string[] {
  if (!e.food) return [];
  return e.food.rough ?? (e.food.source === 'usda' ? roughGroups(e.food.groups) : []);
}

/**
 * Bring a meal from the food search, saved before the engine read database
 * meals by amount (stored like a quick log: a nominal 1 g per group), up to
 * the current form. Anything else comes back unchanged.
 */
export function upgradeFoodMeal(e: EatEvent): EatEvent {
  if (!e.food || !e.quick || !(e.portionGrams > 0)) return e;
  const { quick: _q, ...rest } = e;
  void _q;
  return { ...rest, exposures: foodExposures(e.food.groups, e.portionGrams) };
}

/** Below this much alcohol (g per 100 g, about 1.5% by volume) a food isn't counted as a drink with alcohol. */
export const DRINK_ALCOHOL_MIN = 1.2;

/** Grams of alcohol in `grams` of a food, when it's a drink with alcohol (see EatEvent.alcoholG). */
export function alcoholIn(food: GenericFood, grams: number): { alcoholG?: number } {
  const per100 = food.per100.alcohol;
  if (per100 === undefined || !(per100 >= DRINK_ALCOHOL_MIN) || !(grams > 0)) return {};
  return { alcoholG: Math.round(per100 * grams / 10) / 10 };
}

/** A meal entry for `amount` of `unit` of a food, eaten at `t`. */
export function foodMeal(food: GenericFood, amount: number, unit: string, t: number): EatEvent {
  const grams = gramsFor(food, amount, unit);
  const rough = roughGroups(food.groups);
  const ref: FoodRef = { source: 'usda', id: food.id, amount, unit, groups: { ...food.groups }, ...(rough.length ? { rough } : {}), ...(food.mv ? { mv: food.mv } : {}) };
  return {
    barcode: `usda:${food.id}`, productName: food.name, timestamp: t,
    portionGrams: Math.round(grams * 10) / 10,
    exposures: foodExposures(food.groups, grams),
    nutrition: foodNutrients(food, grams), food: ref,
    ...alcoholIn(food, grams),
  };
}

/** A recipe item for `amount` of `unit` of a food. */
export function recipeItem(food: GenericFood, amount: number, unit: string): RecipeItem {
  const grams = gramsFor(food, amount, unit);
  return { name: food.name, grams: Math.round(grams * 10) / 10, amount, unit, foodId: food.id, nutrition: foodNutrients(food, grams), groups: { ...food.groups }, ...(food.mv ? { mv: food.mv } : {}), ...alcoholIn(food, grams) };
}

/** Totals for a whole recipe: grams, nutrients and each group's share of its mass. */
export function recipeTotals(items: RecipeItem[]): { grams: number; nutrition: MealNutrients; groups: Record<string, number> } {
  const grams = items.reduce((a, i) => a + i.grams, 0);
  const groups: Record<string, number> = {};
  if (grams > 0) {
    for (const it of items) for (const [g, share] of Object.entries(it.groups)) groups[g] = (groups[g] ?? 0) + share * it.grams / grams;
    for (const g of Object.keys(groups)) groups[g] = Math.min(1, Math.round(groups[g] * 1000) / 1000) || 0.001;
  }
  return { grams, nutrition: sumNutrients(items.map(i => i.nutrition)), groups };
}

/** Rough groups of a recipe: any of its foods' (stored even when empty, so it isn't guessed later). */
function recipeRough(items: RecipeItem[]): { rough: string[] } {
  return { rough: [...new Set(items.flatMap(i => roughGroups(i.groups)))].sort() };
}

/** A recipe's mapping version: its oldest food's. */
function recipeMv(items: RecipeItem[]): { mv?: number } {
  const mv = items.length ? Math.min(...items.map(i => i.mv ?? 0)) : 0;
  return mv ? { mv } : {};
}

/** A meal entry for `servings` servings of a saved meal or recipe. */
export function recipeMeal(r: Recipe & { id: number }, servings: number, t: number): EatEvent {
  const tot = recipeTotals(r.items);
  const k = servings / Math.max(1, r.servings);
  const alcohol = r.items.reduce((a, i) => a + (i.alcoholG ?? 0), 0) * k;
  return {
    ...(alcohol > 0 ? { alcoholG: Math.round(alcohol * 10) / 10 } : {}),
    barcode: `recipe:${r.id}`, productName: r.name, timestamp: t,
    portionGrams: Math.round(tot.grams * k * 10) / 10,
    exposures: foodExposures(tot.groups, tot.grams * k),
    nutrition: scaleNutrients(tot.nutrition, k),
    food: { source: 'recipe', id: String(r.id), amount: servings, unit: 'serving', groups: tot.groups, ...recipeRough(r.items), ...recipeMv(r.items) },
  };
}

/** Check a saved meal from a backup file. */
export function isRecipe(x: unknown): x is Recipe {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Record<string, unknown>;
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  return typeof r.name === 'string' && num(r.servings) && (r.servings as number) > 0 && Array.isArray(r.items)
    && (r.items as unknown[]).every(i => {
      if (typeof i !== 'object' || i === null) return false;
      const o = i as Record<string, unknown>;
      return typeof o.name === 'string' && num(o.grams) && typeof o.nutrition === 'object' && o.nutrition !== null
        && typeof o.groups === 'object' && o.groups !== null;
    });
}

// ---------- loading ----------

let loading: Promise<FoodIndex> | null = null;

/** Fetch and index the bundled file once (about a second on a slow phone, then instant). */
export function loadFoods(base: string = import.meta.env?.BASE_URL ?? '/'): Promise<FoodIndex> {
  if (!loading) {
    loading = fetch(`${base}${FOODS_FILE}`)
      .then(r => { if (!r.ok) throw new Error(`Food list not found (${r.status})`); return r.json() as Promise<FoodFile>; })
      .then(f => buildIndex(decodeFoods(f)))
      .catch(e => { loading = null; throw e; });
  }
  return loading;
}
