// Builds the bundled vitamin and mineral file (public/foods/usda-micros-v1.json)
// from the same USDA FoodData Central downloads as the main food file. Used by
// scripts/build-foods.ts at build time, never in the app.
//
// Where a food's record lacks a nutrient, it is estimated, and marked so:
// 1. a survey dish (FNDDS) gets it from its weighed ingredients, when at least
//    90% of the dish's weight has a value;
// 2. otherwise, from the closest similar USDA food (the same first two parts
//    of the name, such as "Beef, ground"), scaled by calories, when the two
//    foods' calories are within a factor of two.

import type { FdcDataset, FdcFood } from '../foodBuild';
import { FILE_MICROS, MICROS, convertUnit } from './nutrients';
import type { MicroFile } from './file';

type Vals = (number | null)[];

/** A food's amounts per 100 g, in the units the file uses, from its own record only. */
export function microsOf(food: FdcFood): Vals {
  const byNumber = new Map<string, { amount: number; unit: string }>();
  for (const n of food.foodNutrients ?? []) {
    const num = n.nutrient?.number;
    if (!num || typeof n.amount !== 'number' || !Number.isFinite(n.amount)) continue;
    if (!byNumber.has(num)) byNumber.set(num, { amount: n.amount, unit: n.nutrient?.unitName ?? '' });
  }
  return FILE_MICROS.map(k => {
    const def = MICROS[k];
    for (const group of def.fdc ?? []) {
      let sum = 0, any = false;
      for (const src of group) {
        const hit = byNumber.get(src.number);
        if (!hit) continue;
        // IU has no unit conversion; its factor turns it into the stored unit
        const v = /^iu$/i.test(hit.unit) ? hit.amount : convertUnit(hit.amount, hit.unit || def.unit, def.unit);
        if (v === null) continue;
        sum += v * (src.factor ?? 1);
        any = true;
      }
      if (any) return sum;
    }
    return null;
  });
}

/** Three significant figures, which is more than the data's own accuracy. */
export function sig3(x: number): number {
  if (x === 0 || !Number.isFinite(x)) return 0;
  const p = Math.pow(10, 2 - Math.floor(Math.log10(Math.abs(x))));
  return Math.round(x * p) / p;
}

const kcalOf = (f: FdcFood): number | null => {
  for (const want of ['208', '958', '957']) {
    for (const n of f.foodNutrients ?? []) {
      if (n.nutrient?.number === want && typeof n.amount === 'number' && (!n.nutrient.unitName || /kcal/i.test(n.nutrient.unitName))) return n.amount;
    }
  }
  return null;
};

/** The first two parts of a USDA name, for finding a similar food: "Beef, ground, 80% lean..." -> "beef, ground". */
export function nameKey(name: string): string {
  return name.toLowerCase().split(',').slice(0, 2).map(s => s.trim()).join(', ');
}

export interface MicroReport {
  foods: number;
  perNutrient: Record<string, { real: number; fromIngredients: number; fromSimilar: number; missing: number }>;
}

export function buildMicroFile(datasets: FdcDataset[], built: string): { file: MicroFile; report: MicroReport } {
  const N = FILE_MICROS.length;
  const byNdb = new Map<string, FdcFood>();
  const byFoodCode = new Map<string, FdcFood>();
  const all: { f: FdcFood; kind: FdcDataset['kind'] }[] = [];
  for (const d of datasets) for (const f of d.foods) {
    if (!f.description || typeof f.fdcId !== 'number') continue;
    all.push({ f, kind: d.kind });
    if (d.kind === 'sr' && f.ndbNumber != null) byNdb.set(String(f.ndbNumber), f);
    if (d.kind === 'survey' && f.foodCode != null) byFoodCode.set(String(f.foodCode), f);
  }

  // how many survey dishes use each food as an ingredient: a sign of an everyday food
  const uses = new Map<number, number>();
  for (const { f, kind } of all) {
    if (kind !== 'survey') continue;
    for (const i of f.inputFoods ?? []) {
      const sub = i.ingredientCode != null ? byNdb.get(String(i.ingredientCode)) : undefined;
      if (sub) uses.set(sub.fdcId, (uses.get(sub.fdcId) ?? 0) + 1);
    }
  }

  // own values, then dishes from their ingredients
  const own = new Map<number, Vals>();
  for (const { f } of all) own.set(f.fdcId, microsOf(f));
  const filled = new Map<number, { v: Vals; ing: number }>();
  const visiting = new Set<number>();
  const fromIngredients = (f: FdcFood): { v: Vals; ing: number } => {
    const hit = filled.get(f.fdcId);
    if (hit) return hit;
    const v = [...(own.get(f.fdcId) ?? microsOf(f))];
    let ing = 0;
    const inputs = f.inputFoods ?? [];
    const weights = inputs.map(i => (typeof i.ingredientWeight === 'number' && i.ingredientWeight > 0 ? i.ingredientWeight : 0));
    const total = weights.reduce((a, b) => a + b, 0);
    if (inputs.length && total > 0 && v.some(x => x === null) && !visiting.has(f.fdcId)) {
      visiting.add(f.fdcId);
      const subs = inputs.map(i => {
        const code = i.ingredientCode != null ? String(i.ingredientCode) : '';
        const sub = byFoodCode.get(code) ?? byNdb.get(code);
        return sub && sub.fdcId !== f.fdcId ? fromIngredients(sub).v : null;
      });
      visiting.delete(f.fdcId);
      for (let k = 0; k < N; k++) {
        if (v[k] !== null) continue;
        let sum = 0, known = 0;
        subs.forEach((s, j) => {
          const x = s?.[k];
          if (typeof x === 'number') { sum += x * weights[j]; known += weights[j]; }
        });
        if (known >= 0.9 * total) { v[k] = sum / known; ing |= 1 << k; }
      }
    }
    const out = { v, ing };
    filled.set(f.fdcId, out);
    return out;
  };

  // similar foods, by the first two parts of the name
  const byKey = new Map<string, { f: FdcFood; kind: FdcDataset['kind']; kcal: number }[]>();
  for (const { f, kind } of all) {
    const kcal = kcalOf(f);
    if (!(kcal !== null && kcal > 0)) continue;
    const key = nameKey(f.description);
    let l = byKey.get(key);
    if (!l) byKey.set(key, (l = []));
    l.push({ f, kind, kcal });
  }
  const rank = { foundation: 0, sr: 1, survey: 2 } as const;

  const report: MicroReport = { foods: 0, perNutrient: {} };
  for (const k of FILE_MICROS) report.perNutrient[k] = { real: 0, fromIngredients: 0, fromSimilar: 0, missing: 0 };
  const foods: MicroFile['foods'] = [];
  for (const { f } of all) {
    const { v, ing } = fromIngredients(f);
    const ownV = own.get(f.fdcId)!;
    let est = ing;
    const kcal = kcalOf(f);
    if (kcal !== null && kcal > 0 && v.some(x => x === null)) {
      const sibs = (byKey.get(nameKey(f.description)) ?? []).filter(s => s.f.fdcId !== f.fdcId && s.kcal >= kcal / 2 && s.kcal <= kcal * 2);
      for (let k = 0; k < N; k++) {
        if (v[k] !== null) continue;
        let best: { val: number; score: number } | null = null;
        for (const s of sibs) {
          const x = own.get(s.f.fdcId)?.[k];
          if (typeof x !== 'number') continue;
          const score = Math.abs(Math.log(s.kcal / kcal)) + rank[s.kind] * 0.01;
          if (!best || score < best.score) best = { val: x * (kcal / s.kcal), score };
        }
        if (best) { v[k] = best.val; est |= 1 << k; }
      }
    }
    FILE_MICROS.forEach((key, k) => {
      const r = report.perNutrient[key];
      if (ownV[k] !== null) r.real++;
      else if (ing & (1 << k)) r.fromIngredients++;
      else if (v[k] !== null) r.fromSimilar++;
      else r.missing++;
    });
    report.foods++;
    foods.push([f.fdcId, v.map(x => (x === null ? null : sig3(x))), est, uses.get(f.fdcId) ?? 0]);
  }
  return {
    file: { v: 1, built, releases: datasets.map(d => d.release), nutrients: [...FILE_MICROS], units: FILE_MICROS.map(k => MICROS[k].unit), foods },
    report,
  };
}
