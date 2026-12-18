// For a scanned product: how much of it reaches the amount from which
// symptoms start to follow a linked food (see threshold.ts).

import type { ModelState, Product, SymptomClass } from '../types';
import { exposuresForPortion } from './off';

export interface ScanLimit {
  symptomClass: SymptomClass;
  label: string;          // the linked food, as named on its link card
  productGrams: number;   // grams of this product that hold the starting amount
  servings: number;       // ...in package servings
  below: number;          // how often symptoms followed under the amount
  above: number;          // ...and from it on
}

export function scanLimits(model: ModelState, product: Product): ScanLimit[] {
  const serving = product.servingGrams ?? 100;
  const per = exposuresForPortion(product, serving);
  const out: ScanLimit[] = [];
  for (const s of model.suspects) {
    const th = s.threshold;
    if (!th) continue;
    const g = s.groups.reduce((a, k) => a + (per[k] ?? 0), 0);
    if (!(g > 0)) continue;
    const productGrams = (serving * th.from) / g;
    out.push({ symptomClass: s.symptomClass, label: s.labels.join(' + '), productGrams, servings: productGrams / serving, below: th.below, above: th.above });
  }
  return out.sort((a, b) => a.productGrams - b.productGrams);
}
