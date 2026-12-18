// Weight trend and energy expenditure, from weigh-ins and fully logged days.
//
// Plain energy balance: what you logged minus what your weight trend says you
// stored is what you spent. A one-number Kalman filter blends that with a
// starting guess (Mifflin-St Jeor times an activity level) and lets it drift as
// the body adapts. Standard public methods; pure functions, no storage.

export const KCAL_PER_KG = 7700;
export const WINDOW_DAYS = 28;        // weigh-ins and intake used for each estimate
export const HALF_LIFE_DAYS = 21;     // a weigh-in this many days old counts half as much in the trend
export const OUTLIER_SHARE = 0.03;    // weigh-ins more than 3% off the line are left out of the fit
export const MIN_RECENT_WEIGHINS = 5; // in the last 14 days, for a trend line
export const MIN_FULL_DAYS = 10;      // fully logged days in the window, for an observed estimate
export const START_SD = 300;          // kcal, uncertainty of the starting guess
export const DRIFT_SD_PER_DAY = 20;   // kcal, how far true expenditure may wander each day

export type Sex = 'female' | 'male';

/** What the starting guess needs. */
export interface BodyProfile {
  sex: Sex;
  heightCm: number;
  birthYear: number;
  activity: number;           // 1.2 (mostly sitting) to 1.725 (very active)
}

export const ACTIVITY_LEVELS: { value: number; label: string; sub: string }[] = [
  { value: 1.2, label: 'Mostly sitting', sub: 'Desk work, little exercise' },
  { value: 1.375, label: 'Lightly active', sub: 'On your feet some, or exercise 1 to 3 days a week' },
  { value: 1.55, label: 'Active', sub: 'Exercise 3 to 5 days a week' },
  { value: 1.725, label: 'Very active', sub: 'Hard exercise most days, or a physical job' },
];

/** One weigh-in. One per day; a later entry for the same day replaces it. */
export interface WeightEntry {
  day: string;                // local calendar day, YYYY-MM-DD (primary key)
  kg: number;
  at: number;                 // when it was entered
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export function isBodyProfile(x: unknown): x is BodyProfile {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return (o.sex === 'female' || o.sex === 'male')
    && finite(o.heightCm) && o.heightCm >= 100 && o.heightCm <= 250
    && finite(o.birthYear) && o.birthYear >= 1900 && o.birthYear <= 2100
    && finite(o.activity) && o.activity >= 1.2 && o.activity <= 1.725;
}

export function isWeightEntry(x: unknown): x is WeightEntry {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.day)
    && finite(o.kg) && o.kg >= 20 && o.kg <= 400 && finite(o.at);
}

/** Days since 1970-01-01 for a YYYY-MM-DD day (calendar arithmetic, no time zone). */
export function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}
export function dayString(n: number): string {
  return new Date(n * 86_400_000).toISOString().slice(0, 10);
}

/** Resting rate, kcal a day (Mifflin-St Jeor). */
export function restingRate(p: BodyProfile, kg: number, year: number): number {
  const age = Math.max(14, year - p.birthYear);
  return 10 * kg + 6.25 * p.heightCm - 5 * age + (p.sex === 'male' ? 5 : -161);
}

export interface Trend {
  kg: number;                 // trend weight on the last day
  slope: number;              // kg per day
  slopeSE: number;            // standard error of the slope
  used: number;               // weigh-ins in the fit
  outliers: string[];         // days left out of the fit
  from: number; to: number;   // day numbers the line covers
}

/**
 * The weighted straight line through the last 28 days of weigh-ins, newer
 * days counting more. Weigh-ins more than 3% off the line are left out and the
 * line refitted. Null with fewer than 5 weigh-ins in the last 14 days.
 */
export function weightTrend(weights: readonly WeightEntry[], endDay: number): Trend | null {
  const pts = weights
    .map(w => ({ t: dayNumber(w.day) - endDay, kg: w.kg, day: w.day }))
    .filter(p => p.t <= 0 && p.t > -WINDOW_DAYS);
  if (pts.filter(p => p.t > -14).length < MIN_RECENT_WEIGHINS) return null;
  let keep = pts;
  let fit = fitLine(keep);
  for (let i = 0; i < 4 && fit; i++) {
    const f = fit;
    const next = pts.filter(p => Math.abs(p.kg - (f.a + f.b * p.t)) <= OUTLIER_SHARE * (f.a + f.b * p.t));
    if (next.length === keep.length || next.length < 3) break;
    keep = next;
    fit = fitLine(keep);
  }
  if (!fit || keep.filter(p => p.t > -14).length < 3) return null;
  const used = new Set(keep.map(p => p.day));
  return {
    kg: fit.a, slope: fit.b, slopeSE: fit.se, used: keep.length,
    outliers: pts.filter(p => !used.has(p.day)).map(p => p.day),
    from: endDay + Math.min(...keep.map(p => p.t)), to: endDay,
  };
}

function fitLine(pts: { t: number; kg: number }[]): { a: number; b: number; se: number } | null {
  if (pts.length < 3) return null;
  let sv = 0, st = 0, sw = 0;
  const v = pts.map(p => Math.pow(0.5, -p.t / HALF_LIFE_DAYS));
  pts.forEach((p, i) => { sv += v[i]; st += v[i] * p.t; sw += v[i] * p.kg; });
  const tm = st / sv, wm = sw / sv;
  let stt = 0, stw = 0;
  pts.forEach((p, i) => { stt += v[i] * (p.t - tm) ** 2; stw += v[i] * (p.t - tm) * (p.kg - wm); });
  if (!(stt > 0)) return null;
  const b = stw / stt;
  const a = wm - b * tm;          // value at t = 0, the last day
  // Residual spread, with the weights' effective sample size.
  let ssr = 0, sv2 = 0;
  pts.forEach((p, i) => { ssr += v[i] * (p.kg - a - b * p.t) ** 2; sv2 += v[i] * v[i]; });
  const nEff = (sv * sv) / sv2;
  const s2 = (ssr / sv) * (nEff / Math.max(1, nEff - 2));
  // Variance of a weighted slope: s2 * sum(v^2 (t - tm)^2) / stt^2.
  let num = 0;
  pts.forEach((p, i) => { num += v[i] * v[i] * (p.t - tm) ** 2; });
  // Water weight carries over from day to day, so neighboring weigh-ins are
  // not independent. Widen the error by the residuals' day-to-day correlation.
  const byT = [...pts].sort((x, y) => x.t - y.t);
  let c0 = 0, c1 = 0;
  for (let i = 0; i < byT.length; i++) {
    const ri = byT[i].kg - a - b * byT[i].t;
    c0 += ri * ri;
    if (i > 0 && byT[i].t - byT[i - 1].t <= 2) c1 += ri * (byT[i - 1].kg - a - b * byT[i - 1].t);
  }
  const rho = c0 > 0 ? Math.max(0, Math.min(0.8, c1 / c0)) : 0;
  return { a, b, se: Math.sqrt(s2 * num / (stt * stt) * (1 + rho) / (1 - rho)) };
}

export interface Observed {
  kcal: number;               // average logged intake minus energy stored
  sd: number;                 // its uncertainty
  intake: number;             // average logged intake on fully logged days
  fullDays: number;
}

/**
 * Expenditure as logged over the 28 days to `endDay`: average intake on fully
 * logged days minus 7,700 kcal per kg of trend change. Null when there is no
 * trend line or fewer than 10 fully logged days.
 */
export function observedExpenditure(trend: Trend | null, intakeByFullDay: ReadonlyMap<number, number>, endDay: number): Observed | null {
  if (!trend) return null;
  const xs: number[] = [];
  for (const [d, kcal] of intakeByFullDay) if (d <= endDay && d > endDay - WINDOW_DAYS && kcal > 0) xs.push(kcal);
  if (xs.length < MIN_FULL_DAYS) return null;
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const varI = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const kcal = mean - KCAL_PER_KG * trend.slope;
  const sd = Math.sqrt((KCAL_PER_KG * trend.slopeSE) ** 2 + varI / n);
  return { kcal, sd, intake: mean, fullDays: n };
}

export interface EstimateStep {
  day: number;                // day number of the weekly update
  kcal: number;               // estimate after the update
  sd: number;
  observed: Observed | null;  // null when it held still
}

export interface Estimate {
  kcal: number;               // expenditure as logged, kcal a day
  sd: number;
  low: number; high: number;  // the range shown: about two standard errors
  start: number;              // the starting guess
  held: boolean;              // the last weekly update had too few full days and held still
  fullDays: number;           // fully logged days in the last window
  steps: EstimateStep[];
}

/**
 * The expenditure estimate on `today`: start from the resting rate times the
 * activity level on the first weigh-in day, then once a week grow the
 * uncertainty for drift and blend in the observed value when there is one.
 */
export function estimateExpenditure(
  profile: BodyProfile, weights: readonly WeightEntry[], intakeByFullDay: ReadonlyMap<number, number>, today: number,
): Estimate | null {
  if (!weights.length) return null;
  const sorted = [...weights].sort((a, b) => (a.day < b.day ? -1 : 1));
  const start = dayNumber(sorted[0].day);
  if (start > today) return null;
  const year = new Date(today * 86_400_000).getUTCFullYear();
  const startKg = median(sorted.slice(0, 3).map(w => w.kg));
  let E = restingRate(profile, startKg, year) * profile.activity;
  const startE = E;
  let P = START_SD ** 2;
  const steps: EstimateStep[] = [];
  let lastObs: Observed | null = null;
  for (let d = start + 7; d <= today; d += 7) {
    P += 7 * DRIFT_SD_PER_DAY ** 2;
    const tr = weightTrend(sorted, d);
    const obs = observedExpenditure(tr, intakeByFullDay, d);
    if (obs) {
      const K = P / (P + obs.sd ** 2);
      E += K * (obs.kcal - E);
      P *= 1 - K;
    }
    lastObs = obs;
    steps.push({ day: d, kcal: E, sd: Math.sqrt(P), observed: obs });
  }
  const sd = Math.sqrt(P);
  let fullDays = 0;
  for (const [d, k] of intakeByFullDay) if (d <= today && d > today - WINDOW_DAYS && k > 0) fullDays++;
  return {
    kcal: E, sd, low: E - 2 * sd, high: E + 2 * sd, start: startE,
    held: steps.length > 0 && !lastObs, fullDays, steps,
  };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Calories on each fully logged day, keyed by day number. */
export function fullDayIntake(days: readonly { day: string; kcal: number; allLogged: boolean; counted: number }[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const t of days) if (t.allLogged && t.counted > 0 && t.kcal > 0) m.set(dayNumber(t.day), t.kcal);
  return m;
}

/** Trend weight for each day from `from` to `to` that has a trend line, for the chart. */
export function trendSeries(weights: readonly WeightEntry[], from: number, to: number): { day: number; kg: number }[] {
  const out: { day: number; kg: number }[] = [];
  for (let d = from; d <= to; d++) {
    const tr = weightTrend(weights, d);
    if (tr) out.push({ day: d, kg: tr.kg });
  }
  return out;
}

// ---------- display ----------

const KG_PER_LB = 0.45359237;
const CM_PER_IN = 2.54;

export function fmtWeight(kg: number, unit: 'lb' | 'kg'): string {
  const v = unit === 'lb' ? kg / KG_PER_LB : kg;
  return `${(Math.round(v * 10) / 10).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unit}`;
}

/** A weekly rate in words, from kg per day: "down 0.4 kg a week", "steady". */
export function fmtRate(kgPerDay: number, unit: 'lb' | 'kg'): string {
  const perWeek = (unit === 'lb' ? kgPerDay / KG_PER_LB : kgPerDay) * 7;
  const r = Math.round(Math.abs(perWeek) * 10) / 10;
  if (r < 0.1) return 'steady';
  return `${perWeek < 0 ? 'down' : 'up'} ${r.toLocaleString()} ${unit} a week`;
}

export const cmFromFeetInches = (ft: number, inch: number) => (ft * 12 + inch) * CM_PER_IN;
export function feetInches(cm: number): { ft: number; inch: number } {
  const total = Math.round(cm / CM_PER_IN);
  return { ft: Math.floor(total / 12), inch: total % 12 };
}

/** Round an estimate for display: to the nearest 10 kcal. */
export const roundKcal = (k: number) => Math.round(k / 10) * 10;
