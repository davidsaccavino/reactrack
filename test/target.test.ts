// Tests for the adaptive calorie target and macro split (src/lib/target.ts),
// including closed-loop simulated people who eat to the target.
// Run: npx tsx test/target.test.ts
import { dayNumber, dayString, restingRate, type BodyProfile, type WeightEntry } from '../src/lib/energy';
import { computeTarget, goalKind, goalWeightProblem, isGoal, macroSplit, minGoalKg, type Goal } from '../src/lib/target';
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
  check('weekly change capped at 250 kcal', maxStep <= 250 && capped.weeks.some(w => w.limits.includes('weekly_change')), `largest step ${maxStep}`);
  const reset = computeTarget(P, goal(0, dayString(D0 + 27)), weights60, intake, D0 + 27)!;
  check('a reset starts from the full new number', Math.abs(reset.kcal - Math.round(reset.expenditure.kcal)) <= 1 && reset.kcal > capped.kcal,
    `${reset.kcal} after reset, ${capped.kcal} capped`);
}

// ---------- goal weights ----------
{
  check('goal weight checked', isGoal({ ...goal(-0.5), goalKg: 72 }) && !isGoal({ ...goal(-0.5), goalKg: 5 }) && !isGoal({ ...goal(-0.5), goalKg: 'x' }));
  check('settings keep the goal weight', parseNutritionSettings({ enabled: true, weightUnit: 'kg', goal: { ...goal(-0.5), goalKg: 72 } }).goal?.goalKg === 72);
  check('kind from the rate', goalKind(goal(-0.5)) === 'lose' && goalKind(goal(0)) === 'maintain' && goalKind(goal(0.25)) === 'gain');
  check('a lose goal weight must be below the trend', goalWeightProblem('lose', 81, 80, 180) === 'not_below' && goalWeightProblem('lose', 75, 80, 180) === null);
  check('a gain goal weight must be above the trend', goalWeightProblem('gain', 79, 80, 180) === 'not_above' && goalWeightProblem('gain', 84, 80, 180) === null);
  check('a lose goal weight cannot go below BMI 18.5', goalWeightProblem('lose', 58, 80, 180) === 'too_low' && Math.abs(minGoalKg(180) - 59.94) < 0.01);

  // Steady at 80 kg, no full days: the estimate stays at the guess, so the rate shows directly.
  const weights = Array.from({ length: 30 }, (_, i) => W(i, 80));
  const far = computeTarget(P, { ...goal(-0.5), goalKg: 70 }, weights, new Map(), D0 + 29)!;
  check('far from the goal weight: the full goal rate', Math.abs(far.rate + 0.5) < 1e-9 && !far.limits.includes('nearing_goal'));
  const near = computeTarget(P, { ...goal(-0.5), goalKg: 79 }, weights, new Map(), D0 + 29)!;
  check('within three weeks of it: eases to a third of the distance a week', Math.abs(near.rate + 1 / 3) < 0.02 && near.limits.includes('nearing_goal'), near.rate.toFixed(3));
  const at = computeTarget(P, { ...goal(-0.5), goalKg: 79.7 }, weights, new Map(), D0 + 29)!;
  check('within 0.5 kg: reached, and the target holds steady', at.rate === 0 && at.limits.includes('holding_goal') && at.reachedDay !== undefined);
  const hold = computeTarget(P, { ...goal(0), goalKg: 76 }, weights, new Map(), D0 + 29)!;
  check('keep steady with a goal weight 4 kg away: nudged back at an eighth a week, at most 0.25', Math.abs(hold.rate + 0.25) < 1e-9 && hold.limits.includes('back_to_goal'), hold.rate.toFixed(3));
  const band = computeTarget(P, { ...goal(0), goalKg: 80.8 }, weights, new Map(), D0 + 29)!;
  check('inside 1 kg of the held weight: no nudge', band.rate === 0 && band.limits.includes('holding_goal'));
  const gain = computeTarget(P, { ...goal(0.25), goalKg: 80.3 }, weights, new Map(), D0 + 29)!;
  check('a gain goal reached holds steady too', gain.rate === 0 && gain.limits.includes('holding_goal'));
  // Once reached, the goal stays reached even if the trend drifts back past the 0.5 kg line.
  const down = Array.from({ length: 56 }, (_, i) => W(i, i < 28 ? 80 - i * 0.1 : 77.3 + (i - 28) * 0.04));
  const latched = computeTarget(P, { ...goal(-0.5), goalKg: 77.5 }, down, new Map(), D0 + 55)!;
  check('reaching the goal weight latches', latched.reachedDay !== undefined && latched.reachedDay < D0 + 55 && latched.rate >= 0,
    `reached ${latched.reachedDay ? dayString(latched.reachedDay) : '-'}, rate ${latched.rate.toFixed(3)}`);
}

// ---------- closed loop with a goal weight ----------
{
  const START = dayNumber('2026-02-01');
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  for (const [rate, dist, label] of [[-0.5, -5, 'lose 0.5 kg a week to 5 kg below the start'], [0.25, 3, 'gain 0.25 kg a week to 3 kg above the start']] as [number, number, string][]) {
    const N = 80;
    let reached = 0, held = 0, n = 0, overshoot = 0;
    const weeksToReach: number[] = [];
    for (let s = 1; s <= N; s++) {
      let cur: { kcal: number; next: number } | null = null;
      let hit = false;
      let reachedOn: number | undefined;
      const startKg = simulateWeight(s, { days: 1, startDay: START }).person.startKg;
      const goalKg = startKg + dist;
      const g: Goal = { ...goal(rate, dayString(START)), goalKg };
      const sim = simulateWeight(s, {
        days: 196, startDay: START, bias: [0, 0.2],
        intake: (day, p, st) => {
          if (!cur || day >= cur.next) {
            const t = st.weights.length ? computeTarget(p.profile, g, st.weights, st.loggedFull, day - 1) : null;
            if (t?.limits.some(l => l === 'loss_rate' || l === 'gain_rate' || l === 'resting')) hit = true;
            if (t?.reachedDay !== undefined) reachedOn ??= t.reachedDay;
            cur = t ? { kcal: t.kcal, next: t.nextUpdate + 1 } : { kcal: p.trueStart * (1 - p.bias) + (rate * 7700) / 7, next: day + 1 };
          }
          return cur.kcal / (1 - p.bias);
        },
      });
      if (hit) continue;
      n++;
      if (reachedOn === undefined) continue;
      reached++;
      weeksToReach.push((reachedOn - START) / 7);
      // After reaching, true weight (without water) stays near the goal weight.
      const after = sim.daily.filter(x => x.day >= reachedOn! + 28);
      const worst = Math.max(...after.map(x => Math.abs(x.massKg - goalKg)));
      if (worst <= 1.5) held++;
      const past = Math.max(...sim.daily.map(x => (x.massKg - goalKg) * Math.sign(rate)));
      if (past > 1) overshoot++;
    }
    const med = [...weeksToReach].sort((a, b) => a - b)[weeksToReach.length >> 1];
    console.log(`      ${label}: ${n} people; reached ${reached} (median week ${med?.toFixed(1)}); held within 1.5 kg from 4 weeks after ${held}; overshot by over 1 kg ${overshoot}`);
    check(`${label}: 95% reach the goal weight in 28 weeks`, reached / n >= 0.95, `${reached}/${n}`);
    check(`${label}: reached about when the goal rate says`, Math.abs(med - Math.abs(dist / rate)) <= 4, `median week ${med?.toFixed(1)} vs ${Math.abs(dist / rate)}`);
    check(`${label}: 90% then stay within 1.5 kg of it`, held / reached >= 0.9, pct(held / reached));
    check(`${label}: 90% don't go more than 1 kg past it`, (reached - overshoot) / reached >= 0.9, `${overshoot} overshot`);
  }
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
    check(`${label}: within 0.2 kg a week over 12 weeks for 90%`, r.w02 >= 0.9, pct(r.w02));
    check(`${label}: within 0.1 kg a week in weeks 5-12 for 75%`, r.late01 >= 0.75, pct(r.late01));
  }
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
