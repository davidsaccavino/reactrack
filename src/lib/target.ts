// The adaptive calorie target and macro split, following the expenditure
// estimate week by week. Pure functions; see energy.ts for the estimate.
//
// Target T = E + r x 7,700 / 7 kcal a day, for a goal rate r in kg a week.
// Guardrails: loss capped at 1% of trend weight a week and gain at 0.5%; the
// target never goes below the estimated resting rate; a weekly change is capped
// at 250 kcal unless the person resets the goal.

import {
  KCAL_PER_KG, dayNumber, estimateExpenditure, restingRate, weightTrend,
  type BodyProfile, type Estimate, type WeightEntry,
} from './energy';

export const MAX_LOSS_SHARE = 0.01;   // of trend weight a week
export const MAX_GAIN_SHARE = 0.005;
export const MAX_WEEKLY_CHANGE = 250; // kcal

/** The person's goal. Stored with the nutrition settings. */
export interface Goal {
  rateKgPerWeek: number;      // negative to lose, 0 to keep weight steady
  proteinPerKg: number;       // grams of protein per kg of trend weight
  fatShare: number;           // share of calories from fat (0.2 to 0.4)
  since: string;              // YYYY-MM-DD: set or last reset; the 250 kcal cap starts again here
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function isGoal(x: unknown): x is Goal {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return finite(o.rateKgPerWeek) && o.rateKgPerWeek >= -1.5 && o.rateKgPerWeek <= 1
    && finite(o.proteinPerKg) && o.proteinPerKg >= 0.8 && o.proteinPerKg <= 3
    && finite(o.fatShare) && o.fatShare >= 0.2 && o.fatShare <= 0.4
    && typeof o.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.since);
}

export interface Macros { kcal: number; protein: number; fat: number; carbs: number }

/** Protein from trend weight, fat as a share of calories, carbs fill the rest. */
export function macroSplit(kcal: number, trendKg: number, goal: Pick<Goal, 'proteinPerKg' | 'fatShare'>): Macros {
  const protein = Math.round(goal.proteinPerKg * trendKg);
  const fat = Math.round((goal.fatShare * kcal) / 9);
  const carbs = Math.max(0, Math.round((kcal - 4 * protein - 9 * fat) / 4));
  return { kcal: Math.round(kcal), protein, fat, carbs };
}

export type Limit = 'loss_rate' | 'gain_rate' | 'resting' | 'weekly_change';

export interface TargetWeek {
  day: number;                // day number the target took effect
  kcal: number;
  expenditure: number;
  rate: number;               // the goal rate after the rate caps, kg a week
  limits: Limit[];            // guardrails that changed the number this week
}

export interface Target extends Macros {
  expenditure: Estimate;
  trendKg: number;
  rate: number;               // kg a week actually aimed for
  limits: Limit[];
  weeks: TargetWeek[];
  nextUpdate: number;         // day number of the next weekly update
}

/**
 * The target on `today`: once a week, on the expenditure estimate's update
 * days, set T from that week's estimate and trend weight, inside the
 * guardrails. The 250 kcal cap on weekly change starts again from `goal.since`.
 */
export function computeTarget(
  profile: BodyProfile, goal: Goal, weights: readonly WeightEntry[], intakeByFullDay: ReadonlyMap<number, number>, today: number,
): Target | null {
  const est = estimateExpenditure(profile, weights, intakeByFullDay, today);
  if (!est) return null;
  const sorted = [...weights].sort((a, b) => (a.day < b.day ? -1 : 1));
  const start = dayNumber(sorted[0].day);
  const since = dayNumber(goal.since);
  const year = new Date(today * 86_400_000).getUTCFullYear();
  // Update days: the goal's start, then every estimate update after it.
  const updates = [Math.max(start, Math.min(since, today)), ...est.steps.map(s => s.day).filter(d => d > since)];
  const weeks: TargetWeek[] = [];
  let prev: number | undefined;
  let trendKg = sorted[0].kg;
  for (const d of updates) {
    const step = [...est.steps].reverse().find(s => s.day <= d);
    const E = step ? step.kcal : est.start;
    const tr = weightTrend(sorted, d);
    trendKg = tr?.kg ?? lastWeightBefore(sorted, d) ?? trendKg;
    const limits: Limit[] = [];
    let rate = goal.rateKgPerWeek;
    if (rate < -MAX_LOSS_SHARE * trendKg) { rate = -MAX_LOSS_SHARE * trendKg; limits.push('loss_rate'); }
    if (rate > MAX_GAIN_SHARE * trendKg) { rate = MAX_GAIN_SHARE * trendKg; limits.push('gain_rate'); }
    let T = E + (rate * KCAL_PER_KG) / 7;
    if (prev !== undefined && d > since) {
      if (T > prev + MAX_WEEKLY_CHANGE) { T = prev + MAX_WEEKLY_CHANGE; limits.push('weekly_change'); }
      if (T < prev - MAX_WEEKLY_CHANGE) { T = prev - MAX_WEEKLY_CHANGE; limits.push('weekly_change'); }
    }
    // Resting energy in the same terms as the estimate: the estimate without
    // the activity factor. For someone whose logs leave food out this is lower
    // than the formula, in step with everything else they log.
    const floor = step ? E / profile.activity : restingRate(profile, trendKg, year);
    if (T < floor) { T = floor; limits.push('resting'); }
    weeks.push({ day: d, kcal: Math.round(T), expenditure: E, rate, limits });
    prev = T;
  }
  const last = weeks[weeks.length - 1];
  const nextUpdate = est.steps.length ? est.steps[est.steps.length - 1].day + 7 : start + 7;
  return {
    ...macroSplit(last.kcal, trendKg, goal),
    expenditure: est, trendKg, rate: last.rate, limits: last.limits, weeks, nextUpdate,
  };
}

function lastWeightBefore(sorted: readonly WeightEntry[], d: number): number | undefined {
  let kg: number | undefined;
  for (const w of sorted) { if (dayNumber(w.day) <= d) kg = w.kg; else break; }
  return kg;
}

/** Plain words for why a guardrail changed the number. */
export const LIMIT_TEXT: Record<Limit, string> = {
  loss_rate: 'Your goal rate is above 1% of your weight a week, so the target aims for 1%.',
  gain_rate: 'Your goal rate is above 0.5% of your weight a week, so the target aims for 0.5%.',
  resting: 'The target is kept at your estimated resting energy, the least it goes to.',
  weekly_change: 'The target moves at most 250 kcal a week. Reset the goal to start from the full new number.',
};
