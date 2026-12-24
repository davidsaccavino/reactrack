// Weight trend and energy expenditure, from weigh-ins and fully logged days.
//
// Plain energy balance: what you logged minus what your weight says you stored
// is what you spent. The estimate is a small Kalman filter run one day at a
// time over four numbers: body mass without day-to-day water, expenditure,
// today's water swing, and the person's usual logged intake. Each day, mass
// moves by intake minus expenditure (logged intake on fully logged days, the
// usual intake on other days); each weigh-in is mass plus the water swing, which
// carries over partly from one day to the next. It starts from a guess
// (Mifflin-St Jeor times an activity level, less 10% for the food logs usually
// leave out) and lets expenditure drift as the body adapts. Standard public methods; pure functions, no storage.

export const KCAL_PER_KG = 7700;
export const WINDOW_DAYS = 28;        // weigh-ins used for the trend line, and full days counted for the message
export const HALF_LIFE_DAYS = 21;     // a weigh-in this many days old counts half as much in the trend
export const OUTLIER_SHARE = 0.03;    // weigh-ins more than 3% off the line (or off the estimate) are left out
export const MIN_RECENT_WEIGHINS = 5; // in the last 14 days, for a trend line
export const MIN_FULL_DAYS = 3;       // fully logged days in the last 28, before expenditure moves from the guess
export const START_SD = 300;          // kcal, uncertainty of the starting guess
export const LOGGED_SHARE_GUESS = 0.9; // logs usually leave out about a tenth of what's eaten, so the guess starts 10% lower
export const DRIFT_SD_PER_DAY = 15;   // kcal, how far true expenditure may wander each day
export const WATER_SD = 0.6;          // kg, typical day-to-day water swing, before the person's own weigh-ins say otherwise
export const WATER_CARRY = 0.5;       // share of yesterday's water swing still there today
export const WATER_SD_RANGE: [number, number] = [0.25, 1.2]; // kg, limits on the person's own water swing
export const SCALE_SD = 0.1;          // kg, scale and clothing error on one weigh-in
export const INTAKE_SPREAD = 0.15;    // day-to-day spread of what's eaten, as a share
export const LOG_SPREAD = 0.08;       // how far a fully logged day may be from what was eaten (as logged), as a share
export const USUAL_INTAKE_SD = 600;   // kcal, how little is known about usual intake before any full day
export const USUAL_INTAKE_DRIFT = 20; // kcal a day the usual intake may wander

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
  at: number;                 // when it was entered (for Health Connect, when it was measured)
  source?: 'healthConnect';   // brought in from Health Connect; hand-entered when absent
  hcId?: string;              // Health Connect's id for the reading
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
    && finite(o.kg) && o.kg >= 20 && o.kg <= 400 && finite(o.at)
    && (o.source === undefined || o.source === 'healthConnect') && (o.hcId === undefined || typeof o.hcId === 'string');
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

export interface EstimateStep {
  day: number;                // day number of the weekly update
  kcal: number;               // estimate on that day
  sd: number;
  held: boolean;              // too few fully logged days, so it stayed where it was
}

export interface Estimate {
  kcal: number;               // expenditure as logged, kcal a day
  sd: number;
  low: number; high: number;  // the range shown: about two standard errors
  start: number;              // the starting guess
  held: boolean;              // the last 28 days have too few fully logged days to move it
  fullDays: number;           // fully logged days in the last 28
  steps: EstimateStep[];
  /** The filter on `today` (not the weekly step): mass without water, expenditure,
   *  water swing and usual intake, with their covariance. For projections. */
  filter: FilterState;
}

export interface FilterState {
  mass: number;               // kg, without the day's water swing
  expenditure: number;        // kcal a day, as logged
  usual: number;              // kcal a day, usual logged intake
  /** Variances and covariances of mass, expenditure and usual intake. */
  cov: { mm: number; ee: number; uu: number; me: number; mu: number; eu: number };
}

type Mat = number[][];        // 4 x 4: mass, expenditure, water swing, usual intake
const MASS = 0, EXP = 1, WATER = 2, USUAL = 3;
const eye = (): Mat => [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => (i === j ? 1 : 0)));
function mul(a: Mat, b: Mat): Mat {
  return a.map(row => [0, 1, 2, 3].map(j => row.reduce((s, v, k) => s + v * b[k][j], 0)));
}
const transpose = (a: Mat): Mat => [0, 1, 2, 3].map(j => a.map(row => row[j]));

/**
 * The person's own water swing in kg: the spread of their weigh-ins around a
 * straight line over the last six weeks, blended with the typical 0.6 kg as if
 * that were ten more weigh-ins, and kept within 0.25 to 1.2 kg.
 */
export function waterSwing(sorted: readonly WeightEntry[], endDay: number): number {
  const pts = sorted.map(w => ({ t: dayNumber(w.day) - endDay, kg: w.kg })).filter(p => p.t <= 0 && p.t > -42);
  if (pts.length < 8) return WATER_SD;
  const line = (ps: typeof pts) => {
    const n = ps.length, mt = ps.reduce((a, p) => a + p.t, 0) / n, mk = ps.reduce((a, p) => a + p.kg, 0) / n;
    let sxy = 0, sxx = 0;
    for (const p of ps) { sxy += (p.t - mt) * (p.kg - mk); sxx += (p.t - mt) ** 2; }
    const b = sxx > 0 ? sxy / sxx : 0;
    return (t: number) => mk + b * (t - mt);
  };
  let f = line(pts);
  const keep = pts.filter(p => Math.abs(p.kg - f(p.t)) <= OUTLIER_SHARE * f(p.t));
  if (keep.length < 8) return WATER_SD;
  f = line(keep);
  const mad = median(keep.map(p => Math.abs(p.kg - f(p.t)))) * 1.4826;
  const n0 = 10, v = (keep.length * mad * mad + n0 * WATER_SD ** 2) / (keep.length + n0);
  return Math.max(WATER_SD_RANGE[0], Math.min(WATER_SD_RANGE[1], Math.sqrt(v)));
}

/**
 * The expenditure estimate on `today`. Starts on the first weigh-in day from
 * the resting rate times the activity level, less 10%, then runs the filter one day at a
 * time. Weigh-ins more than 3% off what it expects are left out. While the last
 * 28 days hold fewer than 3 fully logged days, expenditure stays where it is
 * (the weigh-ins still update the mass). The number returned is the latest
 * weekly step, so the shown estimate and the target change together once a week.
 */
export function estimateExpenditure(
  profile: BodyProfile, weights: readonly WeightEntry[], intakeByFullDay: ReadonlyMap<number, number>, today: number,
): Estimate | null {
  if (!weights.length) return null;
  const sorted = [...weights].sort((a, b) => (a.day < b.day ? -1 : 1));
  const start = dayNumber(sorted[0].day);
  if (start > today) return null;
  const year = new Date(today * 86_400_000).getUTCFullYear();
  const byDay = new Map(sorted.map(w => [dayNumber(w.day), w.kg]));
  const startKg = median(sorted.slice(0, 3).map(w => w.kg));
  const startE = restingRate(profile, startKg, year) * profile.activity * LOGGED_SHARE_GUESS;
  const full = (d: number) => { const k = intakeByFullDay.get(d); return k !== undefined && k > 0 ? k : undefined; };
  const fullIn = (d: number) => { let n = 0; for (let i = d - WINDOW_DAYS + 1; i <= d; i++) if (full(i) !== undefined) n++; return n; };

  let x = [startKg, startE, 0, startE];
  let P: Mat = [[4, 0, 0, 0], [0, START_SD ** 2, 0, 0], [0, 0, WATER_SD ** 2, 0], [0, 0, 0, USUAL_INTAKE_SD ** 2]];
  let water = WATER_SD;
  // One measurement: y = H x + noise. `holdE` keeps expenditure where it is.
  const observe = (H: number[], y: number, R: number, holdE: boolean) => {
    const PH = P.map(row => row.reduce((s, v, k) => s + v * H[k], 0));
    const S = H.reduce((s, h, k) => s + h * PH[k], 0) + R;
    const K = PH.map(v => v / S);
    if (holdE) K[EXP] = 0;
    const innovation = y - H.reduce((s, h, k) => s + h * x[k], 0);
    x = x.map((v, i) => v + K[i] * innovation);
    const A = eye().map((row, i) => row.map((v, j) => v - K[i] * H[j]));
    P = mul(mul(A, P), transpose(A)).map((row, i) => row.map((v, j) => v + K[i] * R * K[j]));
  };

  const steps: EstimateStep[] = [];
  for (let d = start; d <= today; d++) {
    const holdE = fullIn(d) < MIN_FULL_DAYS;
    if (d > start) {
      if ((d - start) % 7 === 0) water = waterSwing(sorted, d - 1);
      const I = full(d);
      // Mass moves by intake minus expenditure; on a day not fully logged, by usual intake.
      const F = eye();
      F[MASS][EXP] = -1 / KCAL_PER_KG;
      if (I === undefined) F[MASS][USUAL] = 1 / KCAL_PER_KG;
      F[WATER][WATER] = WATER_CARRY;
      x = [x[MASS] + ((I ?? x[USUAL]) - x[EXP]) / KCAL_PER_KG, x[EXP], WATER_CARRY * x[WATER], x[USUAL]];
      P = mul(mul(F, P), transpose(F));
      const intakeSd = I === undefined ? INTAKE_SPREAD * x[USUAL] : LOG_SPREAD * I;
      P[MASS][MASS] += (intakeSd / KCAL_PER_KG) ** 2;
      if (!holdE) P[EXP][EXP] += DRIFT_SD_PER_DAY ** 2;
      P[WATER][WATER] += water ** 2 * (1 - WATER_CARRY ** 2);
      P[USUAL][USUAL] += USUAL_INTAKE_DRIFT ** 2;
      if (I !== undefined) observe([0, 0, 0, 1], I, (INTAKE_SPREAD * x[USUAL]) ** 2, holdE);
    }
    const kg = byDay.get(d);
    if (kg !== undefined) {
      const expected = x[MASS] + x[WATER];
      if (d === start || Math.abs(kg - expected) <= OUTLIER_SHARE * expected) observe([1, 0, 1, 0], kg, SCALE_SD ** 2, holdE);
    }
    if (d > start && (d - start) % 7 === 0) steps.push({ day: d, kcal: x[EXP], sd: Math.sqrt(P[EXP][EXP]), held: holdE });
  }
  // What's shown, and what the target follows, changes once a week.
  const last = steps[steps.length - 1];
  const E = last ? last.kcal : startE, sd = last ? last.sd : START_SD;
  return {
    kcal: E, sd, low: E - 2 * sd, high: E + 2 * sd, start: startE,
    held: fullIn(today) < MIN_FULL_DAYS, fullDays: fullIn(today), steps,
    filter: {
      mass: x[MASS], expenditure: x[EXP], usual: x[USUAL],
      cov: { mm: P[MASS][MASS], ee: P[EXP][EXP], uu: P[USUAL][USUAL], me: P[MASS][EXP], mu: P[MASS][USUAL], eu: P[EXP][USUAL] },
    },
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
