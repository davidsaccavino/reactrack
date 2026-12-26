// Each meal's vitamins and minerals, and how much of each is measured data
// and how much is an estimate.
//
// - A food from the USDA list: USDA's own values, or the file's estimate for
//   it (from a dish's ingredients or the closest similar food).
// - A saved meal or recipe: the same, food by food.
// - A scanned product: what its label gives on Open Food Facts (sodium from
//   salt, and any vitamins and minerals listed), and for the rest, the closest
//   USDA food by name, scaled by calories. Those count as estimates.
// - A quick log, quick add or unscanned meal: nothing is known, so its
//   calories count as "no data".

import type { EatEvent, Product, Recipe } from '../../types';
import type { FoodIndex, GenericFood } from '../foods';
import { searchFoods } from '../foods';
import { mealNutrients } from '../nutrition';
import type { MicroTable, FoodMicros } from './file';
import { FILE_MICROS, type FileMicro, type MicroKey } from './nutrients';
import { sodiumFromSalt } from './offMicros';

/** One nutrient in one meal: the amount, and what share of the meal's calories it is known for. */
export interface Amount {
  amt: number;               // measured + estimated
  real: number;              // share of the meal's calories with a measured value (0-1)
  est: number;               // ...with an estimated one
}

export interface MealMicros {
  kcal: number | null;       // the meal's calories, when known
  n: Partial<Record<MicroKey, Amount>>;
  match?: string;            // the USDA food a scanned product was estimated from
}

/** How a scanned product's missing nutrients are estimated. */
export interface ProductMatch { food: GenericFood; micros: FoodMicros; scale: number }
export type Matcher = (p: Product) => ProductMatch | null;

/** Grams of chloride per gram of sodium in table salt (35.45 / 22.99). */
export const CHLORIDE_PER_SODIUM = 1.542;

const add = (n: MealMicros['n'], k: MicroKey, amt: number, real: number, est: number) => {
  const a = n[k] ?? { amt: 0, real: 0, est: 0 };
  n[k] = { amt: a.amt + amt, real: a.real + real, est: a.est + est };
};

/** A USDA food's nutrients for `grams` of it, counting for `share` of the meal's calories. */
function addFood(n: MealMicros['n'], fm: FoodMicros | undefined, grams: number, share: number) {
  if (!fm || !(grams > 0)) return;
  for (const k of FILE_MICROS) {
    const v = fm.per100[k];
    if (v === undefined) continue;
    const e = fm.estimated.has(k);
    add(n, k, v * grams / 100, e ? 0 : share, e ? share : 0);
  }
}

/** Chloride is worked out from sodium (nearly all of it comes from salt), so it is always an estimate. */
function addChloride(n: MealMicros['n']) {
  const na = n.sodium;
  if (na) n.chloride = { amt: na.amt * CHLORIDE_PER_SODIUM, real: 0, est: Math.min(1, na.real + na.est) };
}

export function mealMicros(
  e: EatEvent,
  ctx: { products: Map<string, Product>; recipes: Map<string, Recipe>; table: MicroTable; match: Matcher },
): MealMicros {
  const product = ctx.products.get(e.barcode);
  const kcal = mealNutrients(e, product)?.kcal ?? null;
  const n: MealMicros['n'] = {};
  const out: MealMicros = { kcal, n };

  if (e.food?.source === 'usda') {
    addFood(n, ctx.table.get(e.food.id), e.portionGrams, 1);
    if (e.nutrition?.fiber !== undefined) add(n, 'fiber', e.nutrition.fiber, 1, 0);
  } else if (e.food?.source === 'recipe') {
    const r = ctx.recipes.get(e.food.id);
    if (r && r.items.length) {
      const k = e.food.amount / Math.max(1, r.servings);
      const totalKcal = r.items.reduce((a, i) => a + (i.nutrition.kcal || 0), 0);
      const totalG = r.items.reduce((a, i) => a + i.grams, 0);
      for (const it of r.items) {
        const share = totalKcal > 0 ? (it.nutrition.kcal || 0) / totalKcal : totalG > 0 ? it.grams / totalG : 0;
        addFood(n, ctx.table.get(it.foodId), it.grams * k, share);
        if (it.nutrition.fiber !== undefined) add(n, 'fiber', it.nutrition.fiber * k, share, 0);
      }
    }
  } else if (!e.unscanned && !e.quick && product && e.portionGrams > 0) {
    const f = e.portionGrams / 100;
    const own: Partial<Record<FileMicro, number>> = { ...(product.micros ?? {}) };
    const na = sodiumFromSalt(product.nutriments?.salt100g);
    if (na !== undefined) own.sodium = na;
    for (const [k, v] of Object.entries(own) as [FileMicro, number][]) add(n, k, v * f, 1, 0);
    if (product.nutriments?.fiber100g !== undefined) add(n, 'fiber', product.nutriments.fiber100g * f, 1, 0);
    const missing = FILE_MICROS.filter(k => own[k] === undefined);
    if (missing.length) {
      const m = ctx.match(product);
      if (m) {
        out.match = m.food.name;
        for (const k of missing) {
          const v = m.micros.per100[k];
          if (v !== undefined) add(n, k, v * m.scale * f, 0, 1);
        }
        if (product.nutriments?.fiber100g === undefined && m.food.per100.fiber !== undefined)
          add(n, 'fiber', m.food.per100.fiber * m.scale * f, 0, 1);
      }
    }
  }
  addChloride(n);
  return out;
}

// ---------- finding the closest USDA food for a scanned product ----------

const FILLER = new Set([
  'organic', 'natural', 'original', 'classic', 'premium', 'brand', 'style', 'family', 'size', 'value', 'pack',
  'the', 'and', 'with', 'new', 'great', 'best', 'select', 'simply', 'pure', 'real', 'fresh', 'homestyle', 'traditional',
  'gourmet', 'artisan', 'authentic', 'deluxe', 'favorite', 'favourite', 'kirkland', 'signature', 'market', 'pantry',
]);

/** The words of a product's name worth searching for: no brand, sizes or marketing words. */
export function productWords(p: Pick<Product, 'name' | 'brand'>): string[] {
  const brand = new Set((p.brand ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return p.name.toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:oz|fl|g|kg|ml|l|lb|lbs|ct|count|pk|pack|%)\b/g, ' ')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z]+/)
    .filter(w => w.length >= 3 && !FILLER.has(w) && !brand.has(w));
}

/**
 * The closest USDA food to a scanned product, by its name, that also has
 * about the same calories per 100 g (within 40% either way). Tries the whole
 * name, then its last words (where the kind of food usually is, as in "Honey
 * Nut Toasted Oat Cereal"), then each word alone. Its amounts are scaled by
 * the two foods' calories, kept between 0.6 and 1.6 times.
 */
export function makeMatcher(ix: FoodIndex, table: MicroTable): Matcher {
  const memo = new Map<string, ProductMatch | null>();
  return (p: Product) => {
    if (memo.has(p.barcode)) return memo.get(p.barcode)!;
    const words = productWords(p);
    const pk = p.nutriments?.energyKcal100g;
    const queries: { q: string; strict: boolean }[] = [];
    const push = (ws: string[], strict: boolean) => { if (ws.length) queries.push({ q: ws.join(' '), strict }); };
    if (words.length <= 5) push(words, false);
    for (let n = Math.min(3, words.length - 1); n >= 2; n--) push(words.slice(-n), false);
    for (let i = words.length - 1; i >= 0; i--) push([words[i]], true);
    let found: ProductMatch | null = null;
    for (const { q, strict } of queries) {
      for (const hit of searchFoods(ix, q, new Map(), 12)) {
        const micros = table.get(hit.food.id);
        const fk = hit.food.per100.kcal;
        if (!micros) continue;
        if (pk !== undefined && pk > 0) {
          if (!(fk !== undefined && fk > 0 && fk >= pk / 1.4 && fk <= pk * 1.4)) continue;
          found = { food: hit.food, micros, scale: Math.min(1.6, Math.max(0.6, pk / fk)) };
        } else {
          // no calories on the label to check the match against: only a match on several words
          if (strict) continue;
          found = { food: hit.food, micros, scale: 1 };
        }
        break;
      }
      if (found) break;
    }
    memo.set(p.barcode, found);
    return found;
  };
}
