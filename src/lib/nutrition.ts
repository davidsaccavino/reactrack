// Calorie and macro totals, from the label data scanned products already
// carry and from quick-add entries. Pure functions; nothing here touches the
// trigger engine.

import type { EatEvent, MealNutrients, Nutriments, Product } from '../types';
import { localDay } from './vizData';
import { isBodyProfile, type BodyProfile, type Sex } from './energy';
import { isGoal, type Goal } from './target';

export const NUTRITION_KEY = 'nutrition';

export type WeightUnit = 'lb' | 'kg';

/** The person's nutrition settings. `enabled` is undefined until they answer. */
export interface NutritionSettings {
  enabled?: boolean;
  weightUnit: WeightUnit;
  calorieGoal?: number;        // kcal a day, set by hand (an adaptive target comes later)
  body?: BodyProfile;          // height, birth year, sex and activity, for the starting expenditure guess
  goal?: Goal;                 // adaptive target: goal rate and macro split (replaces calorieGoal while set)
  hideCalories?: boolean;      // show foods and macros, not calories
  hideWeight?: boolean;        // no weight section, weigh-ins or adaptive target
  dri?: DriSettings;           // age and sex for vitamin and mineral reference intakes, when there's no body profile
}

/** Sex and birth year for reference intakes, set on their own (the body profile also asks height and activity). */
export interface DriSettings { sex?: Sex; birthYear?: number }

export function isDriSettings(x: unknown): x is DriSettings {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return (o.sex === undefined || o.sex === 'female' || o.sex === 'male')
    && (o.birthYear === undefined || (finite(o.birthYear) && o.birthYear >= 1900 && o.birthYear <= 2100));
}

// Countries whose scales and labels use pounds.
const POUND_REGIONS = new Set(['US', 'LR', 'MM']);

/** Pounds on U.S. phones (and the two other countries that use them), kilograms elsewhere. */
export function defaultWeightUnit(locale: string | undefined): WeightUnit {
  if (!locale) return 'kg';
  let region: string | undefined;
  try {
    region = new Intl.Locale(locale).maximize().region;
  } catch {
    region = locale.split(/[-_]/)[1];
  }
  return region && POUND_REGIONS.has(region.toUpperCase()) ? 'lb' : 'kg';
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function parseNutritionSettings(raw: unknown, locale?: string): NutritionSettings {
  const o = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {};
  const goal = finite(o.calorieGoal) && o.calorieGoal >= 500 && o.calorieGoal <= 10000 ? Math.round(o.calorieGoal) : undefined;
  return {
    ...(typeof o.enabled === 'boolean' ? { enabled: o.enabled } : {}),
    weightUnit: o.weightUnit === 'lb' || o.weightUnit === 'kg' ? o.weightUnit : defaultWeightUnit(locale),
    ...(goal ? { calorieGoal: goal } : {}),
    ...(isBodyProfile(o.body) ? { body: o.body } : {}),
    ...(isGoal(o.goal) ? { goal: o.goal } : {}),
    ...(o.hideCalories === true ? { hideCalories: true } : {}),
    ...(o.hideWeight === true ? { hideWeight: true } : {}),
    ...(isDriSettings(o.dri) && (o.dri.sex || o.dri.birthYear) ? { dri: { ...(o.dri.sex ? { sex: o.dri.sex } : {}), ...(o.dri.birthYear ? { birthYear: Math.round(o.dri.birthYear) } : {}) } } : {}),
  };
}

const KG_PER_LB = 0.45359237;
export const toKg = (v: number, unit: WeightUnit) => (unit === 'lb' ? v * KG_PER_LB : v);
export const fromKg = (kg: number, unit: WeightUnit) => (unit === 'lb' ? kg / KG_PER_LB : kg);

/**
 * Calories per 100 g: the label's figure, or worked out from protein, carbs
 * and fat (4, 4 and 9 kcal per gram) when the label gives those but no
 * calories.
 */
export function kcalPer100g(n: Nutriments): number | undefined {
  if (finite(n.energyKcal100g)) return n.energyKcal100g;
  if (finite(n.protein100g) && finite(n.carbs100g) && finite(n.fat100g))
    return 4 * n.protein100g + 4 * n.carbs100g + 9 * n.fat100g;
  return undefined;
}

/**
 * Whether a label's calories disagree with its protein, carbs and fat by more
 * than about 20%. Alcohol is counted at 7 kcal/g. Fiber and sugar alcohols
 * get extra slack (labels count them in carbs in some countries and not
 * others, and they have fewer calories per gram), and very low-calorie foods
 * get a few calories of slack so rounding doesn't trip it.
 */
export function labelLooksOff(n: Nutriments): boolean {
  if (!finite(n.energyKcal100g) || !finite(n.protein100g) || !finite(n.carbs100g) || !finite(n.fat100g)) return false;
  const g = (v: number | undefined) => (finite(v) ? v : 0);
  const stated = n.energyKcal100g;
  const fromMacros = 4 * n.protein100g + 4 * n.carbs100g + 9 * n.fat100g + 7 * g(n.alcohol100g);
  const slack = 0.2 * Math.max(stated, fromMacros) + 4 * g(n.fiber100g) + 4 * g(n.polyols100g) + 10;
  return Math.abs(stated - fromMacros) > slack;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * One meal's calories and macros, or null when they aren't known (a meal
 * that wasn't scanned, a quick log, or a product whose label has no
 * calories). A quick-add entry carries its own numbers.
 */
export function mealNutrients(e: EatEvent, product: Product | undefined): MealNutrients | null {
  if (e.nutrition) return e.nutrition;
  if (e.unscanned || e.quick || !product || !(e.portionGrams > 0)) return null;
  const n = product.nutriments ?? {};
  const kcal = kcalPer100g(n);
  if (kcal === undefined) return null;
  const f = e.portionGrams / 100;
  const g = (v: number | undefined) => (finite(v) ? round1(v * f) : undefined);
  return {
    kcal: Math.round(kcal * f),
    protein: g(n.protein100g), fat: g(n.fat100g), carbs: g(n.carbs100g),
    fiber: g(n.fiber100g), sugars: g(n.sugars100g),
  };
}

export interface DayTotals {
  day: string;               // YYYY-MM-DD, local
  kcal: number;
  protein: number;
  fat: number;
  carbs: number;
  counted: number;           // meals whose calories are in the total
  missing: number;           // meals logged that day with no calorie data
  macrosPartial: boolean;    // some counted meals had calories but no protein, fat or carbs
  allLogged: boolean;        // the person checked "I logged everything I ate" for the day
}

/** Totals for each day with meals, newest first. */
export function dailyTotals(
  eats: EatEvent[], products: Map<string, Product>, allLoggedDays: Set<string> = new Set(),
): DayTotals[] {
  const byDay = new Map<string, DayTotals>();
  for (const e of eats) {
    const day = localDay(e.timestamp);
    let t = byDay.get(day);
    if (!t) {
      t = { day, kcal: 0, protein: 0, fat: 0, carbs: 0, counted: 0, missing: 0, macrosPartial: false, allLogged: allLoggedDays.has(day) };
      byDay.set(day, t);
    }
    const n = mealNutrients(e, products.get(e.barcode));
    if (!n) { t.missing++; continue; }
    t.counted++;
    t.kcal += n.kcal;
    if (n.protein === undefined || n.fat === undefined || n.carbs === undefined) t.macrosPartial = true;
    t.protein += n.protein ?? 0;
    t.fat += n.fat ?? 0;
    t.carbs += n.carbs ?? 0;
  }
  return [...byDay.values()]
    .map(t => ({ ...t, protein: round1(t.protein), fat: round1(t.fat), carbs: round1(t.carbs) }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

/** Share of calories from protein, fat and carbs (0-1 each), for the bar. */
export function macroShares(t: { protein: number; fat: number; carbs: number }): { protein: number; fat: number; carbs: number } {
  const p = 4 * t.protein, f = 9 * t.fat, c = 4 * t.carbs;
  const sum = p + f + c;
  if (!(sum > 0)) return { protein: 0, fat: 0, carbs: 0 };
  return { protein: p / sum, fat: f / sum, carbs: c / sum };
}

/**
 * Check and tidy a quick-add entry. Calories are required (1 to 10,000);
 * macros are optional grams. When calories are left blank but macros are
 * given, calories are worked out from them.
 */
export function quickAddNutrients(input: { kcal?: number; protein?: number; fat?: number; carbs?: number }): MealNutrients | null {
  const ok = (v: number | undefined) => (finite(v) && v >= 0 && v <= 2000 ? round1(v) : undefined);
  const protein = ok(input.protein), fat = ok(input.fat), carbs = ok(input.carbs);
  let kcal = finite(input.kcal) ? Math.round(input.kcal) : undefined;
  if (kcal === undefined && (protein !== undefined || fat !== undefined || carbs !== undefined))
    kcal = Math.round(4 * (protein ?? 0) + 9 * (fat ?? 0) + 4 * (carbs ?? 0));
  if (kcal === undefined || kcal < 1 || kcal > 10000) return null;
  return {
    kcal,
    ...(protein !== undefined ? { protein } : {}),
    ...(fat !== undefined ? { fat } : {}),
    ...(carbs !== undefined ? { carbs } : {}),
  };
}

/** A stored meal's nutrition field, checked (from a backup file). */
export function isMealNutrients(x: unknown): x is MealNutrients {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  if (!finite(o.kcal) || o.kcal < 0) return false;
  return (['protein', 'fat', 'carbs', 'fiber', 'sugars'] as const).every(k => o[k] === undefined || (finite(o[k]) && (o[k] as number) >= 0));
}

/**
 * Whether to ask a person the one first-run question about calories. Only
 * new installs are asked; someone who already has logs installed ReacTrack
 * for trigger tracking, so nutrition stays off for them until they turn it on.
 */
export function shouldAskNutrition(settings: NutritionSettings, hasAnyLogs: boolean): boolean {
  return settings.enabled === undefined && !hasAnyLogs;
}

export const fmtKcal = (n: number) => Math.round(n).toLocaleString();
export const fmtMacro = (g: number) => (g >= 10 ? String(Math.round(g)) : String(round1(g)));

/**
 * The meals the trigger engine trains on. With nutrition tracking on, each
 * scanned meal carries its calories and macros from the label, so the engine
 * can look for meal patterns (large, high-fat meals). With it off, the engine
 * sees no calories at all, so results stay as they were before nutrition
 * tracking existed.
 */
export function engineMeals(eats: EatEvent[], products: Map<string, Product>, nutritionOn: boolean): EatEvent[] {
  return eats.map(e => {
    if (e.unscanned || e.quick) return e;
    if (!nutritionOn) {
      if (!e.nutrition) return e;
      const { nutrition: _n, ...rest } = e;
      void _n;
      return rest;
    }
    if (e.nutrition) return e;
    const n = mealNutrients(e, products.get(e.barcode));
    return n ? { ...e, nutrition: n } : e;
  });
}
