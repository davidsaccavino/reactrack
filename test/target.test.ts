// Tests for the adaptive calorie target and macro split (src/lib/target.ts),
// including closed-loop simulated people who eat to the target.
// Run: npx tsx test/target.test.ts
import { dayNumber, dayString, restingRate, type BodyProfile, type WeightEntry } from '../src/lib/energy';
import { computeTarget, isGoal, macroSplit, type Goal } from '../src/lib/target';
import { parseNutritionSettings } from '../src/lib/nutrition';
import { simulateWeight } from './sim/weight';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

const D0 = dayNumber('2026-01-01');
const W = (i: number, kg: number): WeightEntry => ({ day: dayString(D0 + i), kg, at: 0 });
const P: BodyProfile = { sex: 'male', heightCm: 180, birthYear: 1990, activity: 1.55 };
const goal = (rate: number, since = dayString(D0)): Goal => ({ rateKgPerWeek: rate, proteinPerKg: 1.6, fatShare: 0.3, since });

// ---------- macros and settings ----------
{
  const m = macroSplit(2235, 80, { proteinPerKg: 1.6, fatShare: 0.3 });
  check('protein from trend weight, fat as a share, carbs fill the rest', m.protein === 128 && m.fat === 75 && m.carbs === Math.round((2235 - 512 - 675) / 4), JSON.stringify(m));
  check('carbs never go negative', macroSplit(1000, 120, { proteinPerKg: 3, fatShare: 0.4 }).carbs === 0);
  check('goal checked', isGoal(goal(-0.5)) && !isGoal({ ...goal(-0.5), fatShare: 0.9 }) && !isGoal({ ...goal(-0.5), since: 'today' }));
  const s = parseNutritionSettings({ enabled: true, weightUnit: 'lb', goal: goal(-0.5), hideCalories: true, hideWeight: false });
  check('settings keep the goal and the hide switches', !!s.goal && s.hideCalories === true && s.hideWeight === undefined);
}

// ---------- the target and its guardrails ----------
{
  // Steady weight, no fully logged days: the estimate stays at the starting guess.
  const weights = Array.from({ length: 30 }, (_, i) => W(i, 80));
  const t = computeTarget(P, goal(-0.5), weights, new Map(), D0 + 29)!;
  const E = t.expenditure.kcal;
  check('target is expenditure plus the goal rate x 7,700 / 7', Math.abs(t.kcal - Math.round(E - 550)) <= 1, `${t.kcal} vs ${Math.round(E - 550)}`);
  check('worked example: 2,785 kcal and -0.5 kg a week give 2,235', Math.round(2785 + (-0.5 * 7700) / 7) === 2235);
  const fast = computeTarget(P, goal(-1.5), weights, new Map(), D0 + 29)!;
  check('loss capped at 1% of trend weight a week', Math.abs(fast.rate + 0.8) < 1e-9 && fast.limits.includes('loss_rate'), `${fast.rate}`);
  const gain = computeTarget(P, goal(1), weights, new Map(), D0 + 29)!;
  check('gain capped at 0.5% of trend weight a week', Math.abs(gain.rate - 0.4) < 1e-9 && gain.limits.includes('gain_rate'));
  const small: BodyProfile = { sex: 'female', heightCm: 155, birthYear: 1990, activity: 1.2 };
  const light = Array.from({ length: 30 }, (_, i) => W(i, 52));
  const fl = computeTarget(small, goal(-0.5), light, new Map(), D0 + 29)!;
  check('target never below the estimated resting energy', fl.kcal >= Math.round(fl.expenditure.kcal / 1.2) - 1 && fl.limits.includes('resting'),
    `${fl.kcal} vs resting ${Math.round(fl.expenditure.kcal / 1.2)}`);
  check('first target before any update uses the formula', computeTarget(small, goal(-0.5), light.slice(0, 3), new Map(), D0 + 2)!.kcal === Math.round(restingRate(small, 52, 2026)));

  // A jump in the estimate: full days show much higher intake at steady weight.
  const intake = new Map(Array.from({ length: 60 }, (_, i) => [D0 + i, 3600] as [number, number]));
  const weights60 = Array.from({ length: 60 }, (_, i) => W(i, 80));
  const capped = computeTarget(P, goal(0), weights60, intake, D0 + 27)!;
  const steps = capped.weeks.map(w => w.kcal);
  const maxStep = Math.max(...steps.slice(1).map((k, i) => Math.abs(k - steps[i])));
  check('weekly change capped at 150 kcal', maxStep <= 150 && capped.weeks.some(w => w.limits.includes('weekly_change')), `largest step ${maxStep}`);
  const reset = computeTarget(P, goal(0, dayString(D0 + 27)), weights60, intake, D0 + 27)!;
  check('a reset starts from the full new number', Math.abs(reset.kcal - Math.round(reset.expenditure.kcal)) <= 1 && reset.kcal > capped.kcal,
    `${reset.kcal} after reset, ${capped.kcal} capped`);
}

// ---------- closed loop: people eat to the target ----------
{
  const START = dayNumber('2026-02-01');
  const N = 100;
  // Weight rate over weeks 1 to 12 (and 5 to 12), compared with the goal, for
  // people whose target never hit a guardrail.
  const run = (rate: number, bias: [number, number]) => {
    const all: number[] = [], late: number[] = [];
    let limited = 0;
    for (let s = 1; s <= N; s++) {
      let cur: { kcal: number; next: number } | null = null;
      let hit = false;
      const g = goal(rate, dayString(START));
      const sim = simulateWeight(s, {
        days: 84, startDay: START, bias,
        intake: (day, p, st) => {
          if (!cur || day >= cur.next) {
            const t = st.weights.length ? computeTarget(p.profile, g, st.weights, st.loggedFull, day - 1) : null;
            if (t?.limits.some(l => l !== 'weekly_change')) hit = true;
            cur = t ? { kcal: t.kcal, next: t.nextUpdate + 1 } : { kcal: p.trueStart * (1 - p.bias) + (rate * 7700) / 7, next: day + 1 };
          }
          // They eat what they log as the target; their logs leave out `bias` of it.
          return cur.kcal / (1 - p.bias);
        },
      });
      if (hit) { limited++; continue; }
      const slope = (from: number) => {
        const d = sim.daily.slice(from);
        const n = d.length, mx = (n - 1) / 2, my = d.reduce((a, x) => a + x.massKg, 0) / n;
        let sxy = 0, sxx = 0;
        d.forEach((x, i) => { sxy += (i - mx) * (x.massKg - my); sxx += (i - mx) ** 2; });
        return (sxy / sxx) * 7;
      };
      all.push(Math.abs(slope(0) - rate));
      late.push(Math.abs(slope(28) - rate));
    }
    const share = (xs: number[], tol: number) => xs.filter(x => x <= tol).length / xs.length;
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
    return { n: all.length, limited, w01: share(all, 0.1), w02: share(all, 0.2), late01: share(late, 0.1), median: med(all), lateMedian: med(late) };
  };
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  for (const [rate, bias, label] of [[-0.5, [0.15, 0.15], 'lose 0.5 kg a week, under-logging 15%'], [0, [0.15, 0.15], 'keep steady, under-logging 15%'],
    [0.25, [0, 0.2], 'gain 0.25 kg a week, under-logging 0 to 20%']] as [number, [number, number], string][]) {
    const r = run(rate, bias);
    console.log(`      ${label}: ${r.n} people (${r.limited} hit a guardrail); within 0.1 kg/week over 12 weeks ${pct(r.w01)}, within 0.2 ${pct(r.w02)}; weeks 5-12 within 0.1 ${pct(r.late01)}; median error ${r.median.toFixed(2)}`);
    check(`${label}: median error under 0.1 kg a week over 12 weeks`, r.median < 0.1, r.median.toFixed(3));
    check(`${label}: within 0.2 kg a week over 12 weeks for 75%`, r.w02 >= 0.75, pct(r.w02));
    check(`${label}: within 0.1 kg a week in weeks 5-12 for 65%`, r.late01 >= 0.65, pct(r.late01));
  }
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
