// Projected weight, and roughly when it reaches a goal weight. Pure functions.
//
// Two ways, the first preferred:
//
// 1. From the energy model (projectFromModel). The expenditure filter in
//    energy.ts already tracks body mass without water, expenditure and usual
//    intake, with their uncertainties. Carried forward at today's usual intake,
//    mass moves by (intake - expenditure) / 7,700 a day, and expenditure falls
//    by about 22 kcal a day for each kg lost (rises for each kg gained), so the
//    pace slows as weight changes and weight levels off where expenditure meets
//    intake: M(t) = M0 + (U - E) / k x (1 - exp(-k t / 7,700)), k = 22 (Hall et
//    al., Lancet 2011: about 10 kcal a day per pound). The range comes from the
//    filter's own uncertainty, intake and expenditure wandering from day to day
//    (16 kcal a day per day, as a random walk), and the later trend line's own
//    error (0.85 x the person's water swing). In the weight simulator this
//    halves the error at 12 weeks compared with the straight line, and the range
//    holds the later trend about 4 times in 5 (test/projection.test.ts).
//
// 2. From the trend line (projectWeight), when there is no energy estimate
//    (no height, age and activity yet). The projection carries the trend line forward. The range around it widens
// with time for two reasons: the slope of the line is itself uncertain (its
// standard error, from the spread of the weigh-ins), and the pace changes over
// the weeks as the body adapts and eating changes. The second part is a rate
// drift, set so the shown range holds the later trend weight about 4 times in
// 5 in the weight simulator (test/projection.test.ts), including people who
// change how much they eat part way through.
//
// When a goal weight is set, the date the trend gets there comes from the
// pace, with its own range. Dates are much less certain than weights: about
// half the time the slow end of the range is more than a year off or never
// arrives, and then only the earliest likely date is given. With a target set,
// weeksByPlan gives the date if the person eats to the target, which is
// steadier, since the target corrects for a slowing pace.

import type { FilterState, Trend } from './energy';
import { REACHED_KG, TAPER_WEEKS } from './target';

/** z for the shown range: about 80% of later trend weights fall inside it. */
export const RANGE_Z = 1.28;
/** kg a day per day: how far the pace may wander from today's, per day ahead. */
export const RATE_DRIFT = 0.0002;
/** The trend's slope error understates how far the line moves when refitted
 *  on later weigh-ins (water swings run in streaks), so it is widened by this. */
export const SLOPE_SE_SCALE = 1.25;
/** kg: how far a later trend weight can sit from the line even at today's pace
 *  (today's level is uncertain, and so is the later line's). */
export const LEVEL_SD = 0.85;
/** Weeks shown. */
export const HORIZONS_WEEKS = [4, 12] as const;
/** A pace below this (kg a week) counts as steady. */
export const STEADY_KG_WEEK = 0.05;
/** For the goal date: paces usually slow over the weeks (the body adapts, and a
 *  fast early pace is partly luck in the weigh-ins), so the date uses 90% of
 *  today's pace, with a spread of 0.08 kg a week on top of the slope's own
 *  error (widened 1.5 times). Set so the date range holds the day the trend
 *  gets there about 4 times in 5 in the simulator. */
export const PACE_SHRINK = 0.9;
export const PACE_SD = 0.08;          // kg a week
export const DATE_SLOPE_SE_SCALE = 1.5;
/** Dates further out than this are not given. */
export const MAX_GOAL_DAYS = 365;

export interface ProjectedPoint {
  weeks: number;
  day: number;                // day number
  kg: number;
  low: number; high: number;
}

export type GoalPace =
  | 'reached'                 // the trend is already at the goal weight
  | 'on_pace'                 // moving toward it; a likely date and a range of dates
  | 'slow'                    // moving toward it, but the likely date is more than a year off
  | 'levels_off'              // moving toward it, but at today's intake weight would level off before it
  | 'away';                   // steady, or moving the other way

export interface GoalProjection {
  kg: number;
  pace: GoalPace;
  day?: number;               // day number the trend likely comes within 0.5 kg of it
  early?: number;             // the earliest likely day
  late?: number;              // the latest likely day; missing when the slow end of the pace takes over a year or never gets there
}

export interface Projection {
  points: ProjectedPoint[];
  goal?: GoalProjection;
  ratePerWeek: number;        // kg a week, today's pace
  basis: 'model' | 'trend';   // energy model, or the trend line carried forward
  levelOff?: number;          // kg: where weight would level off at today's intake (model only)
}

/** Standard deviation of the projected trend weight `h` days ahead. */
export function projectionSd(trend: Pick<Trend, 'slopeSE'>, h: number): number {
  const rateSd = Math.sqrt((SLOPE_SE_SCALE * trend.slopeSE) ** 2 + (RATE_DRIFT * h) ** 2);
  return Math.sqrt(LEVEL_SD ** 2 + (rateSd * h) ** 2);
}

/**
 * Trend weight 4 and 12 weeks after `today` if the current pace holds, with a
 * range, and when the trend line reaches `goalKg` (with a range of dates from
 * the slow and fast ends of the likely pace).
 */
export function projectWeight(trend: Trend, today: number, goalKg?: number): Projection {
  const points = HORIZONS_WEEKS.map(weeks => {
    const h = weeks * 7;
    const kg = trend.kg + trend.slope * h;
    const sd = projectionSd(trend, h);
    return { weeks, day: today + h, kg, low: kg - RANGE_Z * sd, high: kg + RANGE_Z * sd };
  });
  const out: Projection = { points, ratePerWeek: trend.slope * 7, basis: 'trend' };
  if (goalKg !== undefined) out.goal = goalProjection(trend, today, goalKg);
  return out;
}

function goalProjection(trend: Trend, today: number, goalKg: number): GoalProjection {
  const gap = goalKg - trend.kg;
  if (Math.abs(gap) <= REACHED_KG) return { kg: goalKg, pace: 'reached' };
  const dir = Math.sign(gap);
  const toward = trend.slope * dir;                       // kg a day toward the goal
  if (toward * 7 < STEADY_KG_WEEK) return { kg: goalKg, pace: 'away' };
  const dist = Math.abs(gap) - REACHED_KG;
  const v = toward * PACE_SHRINK;
  const sv = Math.sqrt((DATE_SLOPE_SE_SCALE * trend.slopeSE) ** 2 + (PACE_SD / 7) ** 2);
  const day = Math.round(dist / v);
  const early = Math.round(dist / (v + RANGE_Z * sv));
  const slowPace = v - RANGE_Z * sv;
  const late = slowPace > 0 ? Math.round(dist / slowPace) : Infinity;
  if (day > MAX_GOAL_DAYS) return { kg: goalKg, pace: 'slow', ...(early <= MAX_GOAL_DAYS ? { early: today + early } : {}) };
  return { kg: goalKg, pace: 'on_pace', day: today + day, early: today + early, ...(late <= MAX_GOAL_DAYS ? { late: today + late } : {}) };
}

/**
 * Weeks to come within 0.5 kg of the goal weight when eating to the target:
 * the goal rate until three weeks out, then easing off to a third of the
 * distance left a week (see target.ts).
 */
export function weeksByPlan(distKg: number, rateKgPerWeek: number): number {
  const r = Math.abs(rateKgPerWeek), d = Math.abs(distKg);
  if (d <= REACHED_KG) return 0;
  if (!(r > 0)) return Infinity;
  const taperFrom = TAPER_WEEKS * r;
  if (d <= taperFrom) return TAPER_WEEKS * Math.log(d / REACHED_KG);
  return (d - taperFrom) / r + TAPER_WEEKS * Math.log(Math.max(1, taperFrom / REACHED_KG));
}

// ---------- from the energy model ----------

/** kcal a day that expenditure changes per kg of body mass (Hall et al. 2011). */
export const ADAPT_KCAL_PER_KG = 22;
/** kcal a day per day (random walk): how far intake and expenditure may wander. */
export const MODEL_DRIFT = 16;
/** The later trend line's own error, as a share of the person's water swing. */
export const LATER_TREND_SHARE = 0.85;
const RHO = 7700;

/** Projected mass `h` days ahead at today's usual intake, and its standard deviation. */
export function modelAt(f: FilterState, h: number, waterSd: number): { kg: number; sd: number } {
  const k = ADAPT_KCAL_PER_KG;
  const a = (1 - Math.exp((-k * h) / RHO)) / k;   // kg per (kcal a day) of gap after h days
  const c = f.cov;
  const kg = f.mass + a * (f.usual - f.expenditure);
  const v = c.mm + a * a * (c.uu + c.ee - 2 * c.eu) + 2 * a * (c.mu - c.me)
    + ((MODEL_DRIFT / RHO) ** 2 * h ** 3) / 3 + (LATER_TREND_SHARE * waterSd) ** 2;
  return { kg, sd: Math.sqrt(Math.max(v, 0)) };
}

/**
 * Weight 4 and 12 weeks after `today` from the energy model, with a range, and
 * when it reaches `goalKg`: the day the projection gets within 0.5 kg, with the
 * days its fast and slow edges get there (the slow edge may not within a year).
 */
export function projectFromModel(f: FilterState, today: number, waterSd: number, goalKg?: number): Projection {
  const points = HORIZONS_WEEKS.map(weeks => {
    const h = weeks * 7;
    const { kg, sd } = modelAt(f, h, waterSd);
    return { weeks, day: today + h, kg, low: kg - RANGE_Z * sd, high: kg + RANGE_Z * sd };
  });
  const gap = f.usual - f.expenditure;
  const out: Projection = {
    points, ratePerWeek: (gap / RHO) * 7, basis: 'model', levelOff: f.mass + gap / ADAPT_KCAL_PER_KG,
  };
  if (goalKg !== undefined) out.goal = modelGoal(f, today, waterSd, goalKg);
  return out;
}

function modelGoal(f: FilterState, today: number, waterSd: number, goalKg: number): GoalProjection {
  const toGo = goalKg - f.mass;
  if (Math.abs(toGo) <= REACHED_KG) return { kg: goalKg, pace: 'reached' };
  const dir = Math.sign(toGo);
  const gap = f.usual - f.expenditure;
  if (((gap / RHO) * 7) * dir < STEADY_KG_WEEK) return { kg: goalKg, pace: 'away' };
  const need = Math.abs(toGo) - REACHED_KG;           // kg to come within 0.5 kg
  const eventual = Math.abs(gap) / ADAPT_KCAL_PER_KG; // kg it would move in all at this intake
  let day: number | undefined, early: number | undefined, late: number | undefined;
  for (let h = 1; h <= MAX_GOAL_DAYS; h++) {
    const { kg, sd } = modelAt(f, h, waterSd);
    const moved = (kg - f.mass) * dir;
    if (early === undefined && moved + RANGE_Z * sd >= need) early = today + h;
    if (day === undefined && moved >= need) day = today + h;
    if (late === undefined && moved - RANGE_Z * sd >= need) { late = today + h; break; }
  }
  if (eventual <= need) return { kg: goalKg, pace: 'levels_off', ...(early !== undefined ? { early } : {}) };
  if (day === undefined) return { kg: goalKg, pace: 'slow', ...(early !== undefined ? { early } : {}) };
  return { kg: goalKg, pace: 'on_pace', day, early: early ?? day, ...(late !== undefined ? { late } : {}) };
}
