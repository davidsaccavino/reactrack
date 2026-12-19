// The adaptive calorie target and macro split, following the expenditure
// estimate week by week. Pure functions; see energy.ts for the estimate.
//
// Target T = E + r x 7,700 / 7 kcal a day, for a goal rate r in kg a week.
// Guardrails: loss capped at 1% of trend weight a week and gain at 0.5%; the
// target never goes below the estimated resting rate; a weekly change is capped
// at 250 kcal unless the person resets the goal.
//
// With a goal weight: the goal rate's sign says lose (below 0), keep steady (0)
// or gain (above 0). Within three weeks of the goal weight at the goal rate,
// the rate eases off to a third of the distance left a week, so the trend lands
// on the goal rather than past it. Once the trend comes within 0.5 kg, the goal
// counts as reached and the target holds the goal weight: no change inside
// 1 kg of it, and outside that a gentle nudge back (an eighth of the distance a
// week, at most 0.25 kg). Keeping steady with a goal weight works the same way.
// The 250 kcal weekly cap still applies, so the switch to holding steady eases
// calories back up over two or three weeks.

import {
  KCAL_PER_KG, dayNumber, estimateExpenditure, restingRate, weightTrend,
  type BodyProfile, type Estimate, type WeightEntry,
} from './energy';

export const MAX_LOSS_SHARE = 0.01;   // of trend weight a week
export const MAX_GAIN_SHARE = 0.005;
export const MAX_WEEKLY_CHANGE = 250; // kcal
export const TAPER_WEEKS = 3;         // ease off when the goal weight is closer than this many weeks at the goal rate
export const REACHED_KG = 0.5;        // the trend within this of the goal weight counts as reaching it
export const HOLD_BAND_KG = 1;        // once held, no change while the trend stays this close
export const HOLD_NUDGE_WEEKS = 8;    // outside the band, aim back at the goal weight over this many weeks
export const MAX_HOLD_NUDGE = 0.25;   // kg a week, at most

/** The person's goal. Stored with the nutrition settings. */
export interface Goal {
  rateKgPerWeek: number;      // negative to lose, 0 to keep weight steady, positive to gain
  goalKg?: number;            // goal weight; when set, the target eases off near it and then holds it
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
    && typeof o.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.since)
    && (o.goalKg === undefined || (finite(o.goalKg) && o.goalKg >= 20 && o.goalKg <= 400));
}

export type GoalKind = 'lose' | 'maintain' | 'gain';
export const goalKind = (g: Pick<Goal, 'rateKgPerWeek'>): GoalKind =>
  g.rateKgPerWeek < 0 ? 'lose' : g.rateKgPerWeek > 0 ? 'gain' : 'maintain';

/** BMI 18.5 at this height: a lose goal can't aim below it. */
export const minGoalKg = (heightCm: number) => 18.5 * (heightCm / 100) ** 2;

/** Why a goal weight can't be used for this kind of goal, or null when it can. */
export function goalWeightProblem(kind: GoalKind, goalKg: number, trendKg: number, heightCm: number): 'not_below' | 'not_above' | 'too_low' | 'range' | null {
  if (!(goalKg >= 20 && goalKg <= 400)) return 'range';
  if (kind === 'lose' && goalKg < minGoalKg(heightCm) - 0.05) return 'too_low';
  if (kind === 'lose' && goalKg > trendKg - REACHED_KG) return 'not_below';
  if (kind === 'gain' && goalKg < trendKg + REACHED_KG) return 'not_above';
  return null;
}

export interface Macros { kcal: number; protein: number; fat: number; carbs: number }

/** Protein from trend weight, fat as a share of calories, carbs fill the rest. */
export function macroSplit(kcal: number, trendKg: number, goal: Pick<Goal, 'proteinPerKg' | 'fatShare'>): Macros {
  const protein = Math.round(goal.proteinPerKg * trendKg);
  const fat = Math.round((goal.fatShare * kcal) / 9);
  const carbs = Math.max(0, Math.round((kcal - 4 * protein - 9 * fat) / 4));
  return { kcal: Math.round(kcal), protein, fat, carbs };
}

export type Limit = 'loss_rate' | 'gain_rate' | 'resting' | 'weekly_change' | 'nearing_goal' | 'holding_goal' | 'back_to_goal';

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
  reachedDay?: number;        // update day the trend first came within 0.5 kg of the goal weight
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
  let reachedDay: number | undefined;
  for (const d of updates) {
    const step = [...est.steps].reverse().find(s => s.day <= d);
    const E = step ? step.kcal : est.start;
    const tr = weightTrend(sorted, d);
    trendKg = tr?.kg ?? lastWeightBefore(sorted, d) ?? trendKg;
    const limits: Limit[] = [];
    let rate = goal.rateKgPerWeek;
    if (goal.goalKg !== undefined) {
      const gap = goal.goalKg - trendKg;          // kg still to go, signed
      const dir = Math.sign(goal.rateKgPerWeek);
      if (reachedDay === undefined && tr && dir !== 0 && gap * dir <= REACHED_KG) reachedDay = d;
      if (dir === 0 || reachedDay !== undefined) {
        rate = Math.abs(gap) > HOLD_BAND_KG ? Math.max(-MAX_HOLD_NUDGE, Math.min(MAX_HOLD_NUDGE, gap / HOLD_NUDGE_WEEKS)) : 0;
        limits.push(rate === 0 ? 'holding_goal' : 'back_to_goal');
      } else if (Math.abs(gap) < Math.abs(rate) * TAPER_WEEKS) {
        rate = (dir * Math.abs(gap)) / TAPER_WEEKS;
        limits.push('nearing_goal');
      }
    }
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
    ...(reachedDay !== undefined ? { reachedDay } : {}),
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
  nearing_goal: "You're close to your goal weight, so the target eases off to land on it rather than past it.",
  holding_goal: 'You reached your goal weight, so the target now keeps your weight steady there.',
  back_to_goal: 'Your trend has moved away from your goal weight, so the target nudges it gently back.',
};
