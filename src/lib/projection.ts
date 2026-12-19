// Projected weight from the current weight trend, and roughly when the trend
// reaches a goal weight. Pure functions; see energy.ts for the trend line.
//
// The projection carries the trend line forward. The range around it widens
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

import type { Trend } from './energy';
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
  ratePerWeek: number;        // kg a week, the trend's pace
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
  const out: Projection = { points, ratePerWeek: trend.slope * 7 };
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
