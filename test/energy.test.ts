// Tests for the weight trend, expenditure estimate and weigh-in storage
// (src/lib/energy.ts), checked against the weight simulator in test/sim/weight.ts.
// Run: npx tsx test/energy.test.ts
import {
  dayNumber, dayString, estimateExpenditure, fmtRate, fmtWeight, fullDayIntake, observedExpenditure, restingRate,
  weightTrend, isBodyProfile, type BodyProfile, type WeightEntry,
} from '../src/lib/energy';
import { parseNutritionSettings } from '../src/lib/nutrition';
import { parseBundle } from '../src/db';
import { simulateWeight } from './sim/weight';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

const D0 = dayNumber('2026-01-01');
const W = (i: number, kg: number): WeightEntry => ({ day: dayString(D0 + i), kg, at: 0 });

// ---------- basics ----------
{
  check('day numbers round-trip', dayString(dayNumber('2026-03-08')) === '2026-03-08' && dayNumber('2026-01-02') - dayNumber('2026-01-01') === 1);
  const p: BodyProfile = { sex: 'male', heightCm: 180, birthYear: 1996, activity: 1.2 };
  check('Mifflin-St Jeor resting rate', restingRate(p, 80, 2026) === 1780, String(restingRate(p, 80, 2026)));
  check('female offset is 166 kcal lower', restingRate({ ...p, sex: 'female' }, 80, 2026) === 1614);
  check('body profile checked', isBodyProfile(p) && !isBodyProfile({ ...p, activity: 3 }) && !isBodyProfile({ ...p, heightCm: 40 }));
  const s = parseNutritionSettings({ enabled: true, weightUnit: 'kg', body: p });
  check('settings keep a valid body profile', s.body?.heightCm === 180);
  check('settings drop a broken body profile', parseNutritionSettings({ body: { sex: 'x' } }).body === undefined);
  check('weights shown in the chosen unit', fmtWeight(80, 'kg') === '80.0 kg' && fmtWeight(80, 'lb') === '176.4 lb');
  check('weekly rate in words', fmtRate(-0.05, 'kg') === 'down 0.4 kg a week' && fmtRate(0.001, 'kg') === 'steady' && fmtRate(0.05, 'lb') === 'up 0.8 lb a week',
    `${fmtRate(-0.05, 'kg')} / ${fmtRate(0.05, 'lb')}`);
}

// ---------- weight trend ----------
{
  const line = Array.from({ length: 28 }, (_, i) => W(i, 90 - 0.05 * i));
  const tr = weightTrend(line, D0 + 27)!;
  check('trend of a straight line is the line', near(tr.slope, -0.05, 1e-9) && near(tr.kg, 90 - 0.05 * 27, 1e-9));
  const withTypo = [...line.slice(0, 20), W(20, 99), ...line.slice(21)];
  const t2 = weightTrend(withTypo, D0 + 27)!;
  check('a weigh-in over 3% off the line is left out', t2.outliers.includes(dayString(D0 + 20)) && near(t2.slope, -0.05, 1e-6));
  const sparse = [W(0, 90), W(10, 89.5), W(16, 89), W(20, 88.8), W(24, 88.7), W(27, 88.6)];
  check('fewer than 5 weigh-ins in 14 days: no trend line', weightTrend(sparse, D0 + 27) === null);
  check('only the last 28 days count', weightTrend([W(0, 50), ...line.slice(1)], D0 + 28)?.outliers.length === 0);
}

// ---------- observed expenditure ----------
{
  const tr = { kg: 80, slope: -0.05, slopeSE: 0, used: 20, outliers: [], from: D0, to: D0 + 27 };
  const intake = new Map(Array.from({ length: 20 }, (_, i) => [D0 + i, 2400] as [number, number]));
  const o = observedExpenditure(tr, intake, D0 + 27)!;
  check('worked example: 2,400 kcal and -0.05 kg a day give 2,785 kcal', near(o.kcal, 2785, 0.01), o.kcal.toFixed(1));
  const few = new Map([...intake].slice(0, 9));
  check('fewer than 10 fully logged days: no observed value', observedExpenditure(tr, few, D0 + 27) === null);
  const days = [
    { day: '2026-01-01', kcal: 2000, allLogged: true, counted: 3 },
    { day: '2026-01-02', kcal: 900, allLogged: false, counted: 2 },
    { day: '2026-01-03', kcal: 0, allLogged: true, counted: 0 },
  ];
  check('only fully logged days with calories count', fullDayIntake(days).size === 1);
}

// ---------- the filter ----------
{
  const p: BodyProfile = { sex: 'female', heightCm: 165, birthYear: 1990, activity: 1.375 };
  const weights = Array.from({ length: 21 }, (_, i) => W(i, 70));
  const est = estimateExpenditure(p, weights, new Map(), D0 + 20)!;
  check('with no full days the estimate holds at the starting guess', near(est.kcal, est.start, 1e-9) && est.held);
  check('the starting guess is resting rate times activity', near(est.start, restingRate(p, 70, 2026) * 1.375, 1e-9));
  check('its uncertainty starts at 300 kcal and grows each week', near(est.sd, Math.sqrt(300 ** 2 + 2 * 7 * 400), 1e-6), est.sd.toFixed(1));
  check('no weigh-ins: no estimate', estimateExpenditure(p, [], new Map(), D0) === null);
}

// ---------- simulated people ----------
{
  const START = dayNumber('2026-02-01');
  const N = 200;
  const run = (opts: object, week: number) => {
    let w150 = 0, w300 = 0, w10 = 0, cover = 0;
    const errs: number[] = [];
    for (let s = 1; s <= N; s++) {
      const sim = simulateWeight(s, { days: 90, startDay: START, ...opts });
      const d = START + week * 7;
      const est = estimateExpenditure(sim.person.profile, sim.weights.filter(w => w.day <= dayString(d)), sim.loggedFull, d)!;
      const truth = sim.asLogged(d), e = Math.abs(est.kcal - truth);
      errs.push(e);
      if (e <= 150) w150++;
      if (e <= 300) w300++;
      if (e <= 0.1 * truth) w10++;
      if (truth >= est.low && truth <= est.high) cover++;
    }
    errs.sort((a, b) => a - b);
    return { w150: w150 / N, w300: w300 / N, w10: w10 / N, cover: cover / N, median: errs[N >> 1] };
  };
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  // Water noise that carries over from day to day (the default) is harder than independent daily noise.
  const wk4 = run({}, 4), wk8 = run({}, 8), wk12 = run({}, 12);
  console.log(`      week 4: within 150 kcal ${pct(wk4.w150)}, within 300 ${pct(wk4.w300)}, median error ${Math.round(wk4.median)}`);
  console.log(`      week 8: within 150 kcal ${pct(wk8.w150)}, within 10% ${pct(wk8.w10)}, range covers truth ${pct(wk8.cover)}`);
  console.log(`      week 12: within 150 kcal ${pct(wk12.w150)}, within 10% ${pct(wk12.w10)}, range covers truth ${pct(wk12.cover)}`);
  check('week 4: within 300 kcal for 80% of people', wk4.w300 >= 0.8, pct(wk4.w300));
  check('week 8: within 150 kcal for 80% of people', wk8.w150 >= 0.8, pct(wk8.w150));
  check('week 12: within 150 kcal for 80% and within 10% for 90%', wk12.w150 >= 0.8 && wk12.w10 >= 0.9, `${pct(wk12.w150)}, ${pct(wk12.w10)}`);
  check('the shown range covers the truth for 85% by week 8', wk8.cover >= 0.85 && wk12.cover >= 0.85, `${pct(wk8.cover)}, ${pct(wk12.cover)}`);
  const iid8 = run({ waterPhi: 0 }, 8);
  check('with independent daily water noise, week 8 is within 150 kcal for 85%', iid8.w150 >= 0.85, pct(iid8.w150));
  const iid4 = run({ waterPhi: 0 }, 4);
  console.log(`      plan target (within 150 kcal by week 4 for 90%): ${pct(wk4.w150)} with carried-over water noise, ${pct(iid4.w150)} with independent noise`);
}

// ---------- backups ----------
{
  const base = { version: 2, exportedAt: 1, mappingVersion: 4, products: [], eats: [], reactions: [], checkins: [] };
  const b = parseBundle({ ...base, weights: [W(0, 80.2)], nutrition: { enabled: true, weightUnit: 'kg', body: { sex: 'male', heightCm: 180, birthYear: 1990, activity: 1.55 } } });
  check('backup keeps weigh-ins and the body profile', b.weights?.[0].kg === 80.2 && b.nutrition?.body?.activity === 1.55);
  let threw = false;
  try { parseBundle({ ...base, weights: [{ day: 'yesterday', kg: 80, at: 0 }] }); } catch { threw = true; }
  check('backup rejects a broken weigh-in', threw);
  check('older backups without weigh-ins still load', parseBundle(base).weights === undefined);
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
