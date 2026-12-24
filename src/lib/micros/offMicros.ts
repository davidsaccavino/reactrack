// Vitamins and minerals from an Open Food Facts product's nutrition table.
// OFF gives each "_100g" amount in grams. Most products list few of these
// (sodium nearly always, potassium, calcium and iron sometimes, the rest
// rarely); the coverage view estimates the others from a similar USDA food.

import { MICROS, convertUnit, type FileMicro } from './nutrients';

// OFF's nutrient names for each of ours; summed when there are several.
const OFF_KEYS: Partial<Record<FileMicro, string[]>> = {
  potassium: ['potassium'], magnesium: ['magnesium'], calcium: ['calcium'], phosphorus: ['phosphorus'],
  iron: ['iron'], zinc: ['zinc'], copper: ['copper'], manganese: ['manganese'], selenium: ['selenium'], iodine: ['iodine'],
  vitA: ['vitamin-a'], vitC: ['vitamin-c'], vitD: ['vitamin-d'], vitE: ['vitamin-e'], vitK: ['vitamin-k'],
  thiamin: ['vitamin-b1'], riboflavin: ['vitamin-b2'], niacin: ['vitamin-pp'], panto: ['pantothenic-acid'],
  b6: ['vitamin-b6'], folate: ['vitamin-b9'], b12: ['vitamin-b12'], choline: ['choline'],
  epaDha: ['eicosapentaenoic-acid', 'docosahexaenoic-acid'], ala: ['alpha-linolenic-acid'],
};

const num = (x: unknown): number | undefined => {
  const v = typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN;
  return Number.isFinite(v) && v >= 0 ? v : undefined;
};

/** Our micronutrients per 100 g from OFF's raw nutriments object. Sodium comes from salt separately. */
export function offMicros(n: Record<string, unknown> | null | undefined): Partial<Record<FileMicro, number>> | undefined {
  if (!n || typeof n !== 'object') return undefined;
  const out: Partial<Record<FileMicro, number>> = {};
  for (const [key, names] of Object.entries(OFF_KEYS) as [FileMicro, string[]][]) {
    let sum = 0, any = false;
    for (const name of names) {
      const g = num(n[`${name}_100g`]);
      if (g === undefined) continue;
      sum += g;
      any = true;
    }
    if (!any) continue;
    const v = convertUnit(sum, 'g', MICROS[key].unit);
    // a value hundreds of times any food's is a unit mix-up in the entry
    if (v !== null && v < PLAUSIBLE_MAX[key]) out[key] = Math.round(v * 1000) / 1000;
  }
  return Object.keys(out).length ? out : undefined;
}

// Highest amount per 100 g any ordinary food has, roughly, times a margin.
const PLAUSIBLE_MAX: Record<FileMicro, number> = {
  sodium: 40000, potassium: 15000, magnesium: 3000, calcium: 5000, phosphorus: 5000,
  iron: 200, zinc: 200, copper: 50, manganese: 200, selenium: 3000, iodine: 50000,
  vitA: 50000, retinol: 50000, vitC: 5000, vitD: 500, vitE: 500, vitK: 5000, k2: 1000,
  thiamin: 50, riboflavin: 50, niacin: 500, panto: 200, b6: 50, folate: 10000, b12: 500, choline: 3000,
  epaDha: 50000, ala: 80,
};

/** Sodium per 100 g (mg) from a label's salt (salt is 40% sodium by weight). */
export const sodiumFromSalt = (salt100g: number | undefined): number | undefined =>
  salt100g !== undefined && Number.isFinite(salt100g) && salt100g >= 0 ? salt100g * 400 : undefined;
