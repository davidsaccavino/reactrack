// Average daily intake of each vitamin and mineral over several logged days,
// set against reference intakes, with an honest measure of how much of it
// rests on real data.

import type { EatEvent } from '../../types';
import { localDay } from '../vizData';
import { referenceFor, type DriProfile, type Reference } from './dri';
import { MICROS, type MicroKey, type MicroUnit } from './nutrients';
import type { MealMicros } from './meals';

/** Days looked back over, not counting today (which isn't over yet). */
export const WINDOW_DAYS = 14;
/** Days needed before anything is shown. */
export const MIN_DAYS = 3;
/** Below this share of the reference, a nutrient counts as low. */
export const LOW_SHARE = 0.7;
/** With more than this share of calories lacking data, a shortfall can't be told from missing data. */
export const MAX_MISSING = 0.3;
/** Calories assumed for a meal logged without any (a quick log or unscanned meal), when the person's meals give no average. */
export const DEFAULT_MEAL_KCAL = 500;

export type Status = 'low' | 'close' | 'met' | 'high' | 'unclear' | 'info';

export interface Source { name: string; amt: number }

export interface NutrientCoverage {
  key: MicroKey;
  label: string;
  unit: MicroUnit;
  avg: number;               // average a day, measured + estimated
  real: number;              // share of the days' calories with a measured value (0-1)
  est: number;               // ...with an estimate
  missing: number;           // ...with nothing
  ref: Reference;
  share?: number;            // avg / target
  status: Status;
  sources: Source[];         // the foods that gave the most, biggest first (up to 3)
}

export interface Balance {
  ratio: number;             // mg of potassium per mg of sodium
  status: Status;
}

export interface Coverage {
  days: string[];            // the days averaged, oldest first
  fullDays: boolean;         // they're days marked "I logged everything"
  nutrients: Partial<Record<MicroKey, NutrientCoverage>>;
  balance?: Balance;
  matches: { product: string; food: string }[];  // scanned products and the USDA food each was estimated from
}

/** Potassium per sodium, by weight, that equal amounts by molecule work out to (39.10 / 22.99); WHO's advice lands about here. */
export const K_PER_NA_GOAL = 1.7;

/**
 * Which days to average: the last two weeks' days marked "I logged
 * everything", when there are at least three; else the days whose logged
 * calories reach `minKcal` (most of a day's eating).
 */
export function pickDays(
  dayKcal: Map<string, number>, fullDays: Set<string>, now: number, minKcal: number,
): { days: string[]; full: boolean } {
  const today = localDay(now);
  const window: string[] = [];
  for (let i = 1; i <= WINDOW_DAYS; i++) window.push(localDay(now - i * 86_400_000));
  const recent = window.filter(d => d !== today && dayKcal.has(d));
  const full = recent.filter(d => fullDays.has(d));
  if (full.length >= MIN_DAYS) return { days: full.sort(), full: true };
  return { days: recent.filter(d => (dayKcal.get(d) ?? 0) >= minKcal).sort(), full: false };
}

export function statusOf(key: MicroKey, avg: number, missing: number, ref: Reference): Status {
  if (ref.limit !== undefined && avg > ref.limit) return 'high';
  // sodium and chloride: only too much matters here
  if (key === 'sodium' || key === 'chloride') return ref.target !== undefined && avg >= ref.target ? 'met' : 'info';
  if (ref.target === undefined) return 'info';
  if (avg >= ref.target) return 'met';
  if (missing > MAX_MISSING) return 'unclear';
  return avg < LOW_SHARE * ref.target ? 'low' : 'close';
}

/**
 * Average each nutrient over the chosen days. `meals` gives each meal's
 * nutrients (see mealMicros). A meal with no calories counts as the average
 * meal's calories, so a day of quick logs shows as mostly "no data".
 */
export function coverage(
  eats: EatEvent[], meals: (e: EatEvent) => MealMicros, profile: DriProfile,
  opts: { now: number; fullDays: Set<string>; minKcal: number },
): Coverage {
  const byDay = new Map<string, { e: EatEvent; m: MealMicros }[]>();
  const dayKcal = new Map<string, number>();
  const knownKcal: number[] = [];
  const windowStart = opts.now - (WINDOW_DAYS + 1) * 86_400_000;
  for (const e of eats) {
    if (e.timestamp < windowStart || e.timestamp > opts.now) continue;
    const m = meals(e);
    const d = localDay(e.timestamp);
    byDay.set(d, [...(byDay.get(d) ?? []), { e, m }]);
    dayKcal.set(d, (dayKcal.get(d) ?? 0) + (m.kcal ?? 0));
    if (m.kcal !== null && m.kcal > 0) knownKcal.push(m.kcal);
  }
  const { days, full } = pickDays(dayKcal, opts.fullDays, opts.now, opts.minKcal);
  const out: Coverage = { days, fullDays: full, nutrients: {}, matches: [] };
  if (days.length < MIN_DAYS) return out;

  const mealKcal = knownKcal.length ? knownKcal.reduce((a, b) => a + b, 0) / knownKcal.length : DEFAULT_MEAL_KCAL;
  const keys = Object.keys(MICROS) as MicroKey[];
  const sum: Record<string, { amt: number; real: number; est: number }> = {};
  const src: Record<string, Map<string, number>> = {};
  for (const k of keys) { sum[k] = { amt: 0, real: 0, est: 0 }; src[k] = new Map(); }
  let totalK = 0;
  const seen = new Set<string>();
  for (const d of days) {
    for (const { e, m } of byDay.get(d) ?? []) {
      const k = m.kcal !== null && m.kcal > 0 ? m.kcal : mealKcal;
      totalK += k;
      if (m.match && !seen.has(e.barcode)) { seen.add(e.barcode); out.matches.push({ product: e.productName, food: m.match }); }
      for (const key of keys) {
        const a = m.n[key];
        if (!a) continue;
        sum[key].amt += a.amt;
        sum[key].real += a.real * k;
        sum[key].est += a.est * k;
        if (a.amt > 0) src[key].set(e.productName, (src[key].get(e.productName) ?? 0) + a.amt);
      }
    }
  }
  for (const key of keys) {
    const s = sum[key];
    const real = totalK > 0 ? Math.min(1, s.real / totalK) : 0;
    const est = totalK > 0 ? Math.min(1 - real, s.est / totalK) : 0;
    const missing = Math.max(0, 1 - real - est);
    const avg = s.amt / days.length;
    const ref = referenceFor(key, profile);
    const sources = [...src[key].entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, amt]) => ({ name, amt: amt / days.length }));
    out.nutrients[key] = {
      key, label: MICROS[key].label, unit: MICROS[key].unit, avg, real, est, missing, ref,
      ...(ref.target ? { share: avg / ref.target } : {}),
      status: statusOf(key, avg, missing, ref), sources,
    };
  }
  // vitamin A's upper limit is about preformed vitamin A (retinol) only
  const vitA = out.nutrients.vitA, retinol = out.nutrients.retinol;
  if (vitA && retinol?.status === 'high') vitA.status = 'high';
  const na = out.nutrients.sodium, k = out.nutrients.potassium;
  if (na && k && na.avg > 0) {
    const ratio = k.avg / na.avg;
    const unclear = na.missing > MAX_MISSING || k.missing > MAX_MISSING;
    out.balance = {
      ratio,
      status: unclear ? 'unclear' : ratio >= K_PER_NA_GOAL ? 'met' : ratio >= 1 ? 'close' : 'low',
    };
  }
  return out;
}
