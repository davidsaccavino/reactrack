// Tests for the projected weight and the goal-weight date (src/lib/projection.ts),
// checked against the weight simulator in test/sim/weight.ts.
// Run: npx tsx test/projection.test.ts
import { dayNumber, estimateExpenditure, waterSwing, weightTrend, type FilterState, type Trend, type WeightEntry } from '../src/lib/energy';
import { ADAPT_KCAL_PER_KG, modelAt, projectFromModel, projectWeight, projectionSd, weeksByPlan } from '../src/lib/projection';
import { simulateWeight } from './sim/weight';
import { mulberry } from './sim/simulate';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const pct = (x: number) => `${Math.round(x * 100)}%`;

// ---------- the numbers ----------
{
  const tr: Trend = { kg: 80, slope: -0.5 / 7, slopeSE: 0.01, used: 20, outliers: [], from: 0, to: 100 };
  const p = projectWeight(tr, 100, 75);
  check('4 and 12 weeks ahead at the current pace', p.points.length === 2 && Math.abs(p.points[0].kg - 78) < 1e-9 && Math.abs(p.points[1].kg - 74) < 1e-9);
  check('the range widens further out', p.points[1].high - p.points[1].low > p.points[0].high - p.points[0].low);
  check('a noisier trend gives a wider range', projectionSd({ slopeSE: 0.03 }, 28) > projectionSd({ slopeSE: 0.01 }, 28));
  // 4.5 kg to within 0.5 kg of the goal, at 90% of 0.5 kg a week: 70 days.
  check('the goal date: 5 kg away at 0.5 kg a week, allowing for the pace slowing', p.goal?.pace === 'on_pace' && p.goal.day === 170, JSON.stringify(p.goal));
  check('the goal date range brackets it', p.goal!.early! < 170 && p.goal!.late! > 170, `${p.goal!.early} to ${p.goal!.late}`);
  check('a noisy trend: no latest date', projectWeight({ ...tr, slopeSE: 0.06 }, 100, 75).goal?.late === undefined);
  check('by plan: 5 kg at 0.5 kg a week is about 10 weeks with the ease-off', Math.abs(weeksByPlan(5, -0.5) - 10.3) < 0.1, weeksByPlan(5, -0.5).toFixed(2));
  check('by plan: already within 0.5 kg is now', weeksByPlan(0.4, -0.5) === 0 && weeksByPlan(1, 0) === Infinity);
  check('at the goal weight: reached', projectWeight(tr, 100, 79.7).goal?.pace === 'reached');
  check('moving the other way: not toward it', projectWeight(tr, 100, 85).goal?.pace === 'away');
  check('steady: not toward it', projectWeight({ ...tr, slope: 0.003 / 7 }, 100, 75).goal?.pace === 'away');
  const slow = projectWeight({ ...tr, slope: -0.1 / 7 }, 100, 60).goal!;
  check('more than a year away: slow, with no date', slow.pace === 'slow' && slow.day === undefined, JSON.stringify(slow));
}

// ---------- calibration against simulated people ----------
// Some eat a steady amount; others change how much they eat by up to 12% on a
// random day. The shown range should hold the trend weight they later see
// about 4 times in 5.
{
  const START = dayNumber('2026-01-01');
  const tally: Record<string, { inside: number; n: number }> = {};
  const goalTally = { inside: 0, n: 0, early: 0, late: 0 };
  for (const scen of ['steady', 'change']) for (let s = 1; s <= 200; s++) {
    const r = mulberry(s * 31 + (scen === 'change' ? 7 : 0));
    const changeDay = 30 + Math.floor(r() * 120), shift = (r() * 2 - 1) * 0.12;
    let base: number | undefined;
    const sim = simulateWeight(s + (scen === 'change' ? 1000 : 0), {
      days: 300, startDay: START,
      intake: scen === 'steady' ? undefined : (d, p) => {
        base ??= p.trueStart * (1 - (r() * 0.35 - 0.1));
        return base * (d - START >= changeDay ? 1 + shift : 1);
      },
    });
    const upTo = (d: number): WeightEntry[] => sim.weights.filter(w => dayNumber(w.day) <= d);
    const laterTrend = new Map<number, number>();
    const trendOn = (d: number) => {
      if (!laterTrend.has(d)) { const t = weightTrend(sim.weights, d); laterTrend.set(d, t ? t.kg : NaN); }
      return laterTrend.get(d)!;
    };
    for (const obs of [28, 56, 84]) {
      const d = START + obs;
      const tr = weightTrend(upTo(d), d);
      if (!tr) continue;
      const p = projectWeight(tr, d);
      for (const pt of p.points) {
        const truth = trendOn(pt.day);
        if (!Number.isFinite(truth) || pt.day >= START + 300) continue;
        const k = `${pt.weeks}`;
        tally[k] ??= { inside: 0, n: 0 };
        tally[k].n++;
        if (truth >= pt.low && truth <= pt.high) tally[k].inside++;
      }
      // A goal weight 2, 4 or 6 kg ahead in the direction of travel, for those moving.
      if (obs <= 56 && Math.abs(tr.slope * 7) >= 0.15) for (const dist of [2, 4, 6]) {
        const goalKg = tr.kg + dist * Math.sign(tr.slope);
        const g = projectWeight(tr, d, goalKg).goal!;
        if (g.pace !== 'on_pace') continue;
        let hit: number | undefined;
        for (let x = d + 1; x < START + 300; x++) {
          const t = trendOn(x);
          if (Number.isFinite(t) && (t - goalKg) * Math.sign(tr.slope) >= -0.5) { hit = x; break; }
        }
        if (hit === undefined && g.late !== undefined && g.late < START + 300) { goalTally.n++; goalTally.late++; continue; }
        if (hit === undefined) { if (g.late === undefined) { goalTally.n++; goalTally.inside++; } continue; }
        goalTally.n++;
        if (hit < g.early!) goalTally.early++;
        else if (g.late !== undefined && hit > g.late) goalTally.late++;
        else goalTally.inside++;
      }
    }
  }
  for (const [w, t] of Object.entries(tally)) {
    console.log(`      ${w} weeks ahead: later trend inside the range ${pct(t.inside / t.n)} of ${t.n}`);
    check(`${w} weeks ahead: range holds the later trend 75 to 88% of the time`, t.inside / t.n >= 0.75 && t.inside / t.n <= 0.88, pct(t.inside / t.n));
  }
  console.log(`      goal 2 to 6 kg ahead: reached inside the date range ${pct(goalTally.inside / goalTally.n)} of ${goalTally.n} (earlier ${goalTally.early}, later ${goalTally.late})`);
  check('goal date range holds the day the trend gets there 75 to 92% of the time', goalTally.inside / goalTally.n >= 0.75 && goalTally.inside / goalTally.n <= 0.92, pct(goalTally.inside / goalTally.n));
}

// ---------- the energy model ----------
{
  const f = (usual: number, expenditure: number): FilterState => ({
    mass: 80, expenditure, usual, cov: { mm: 0.04, ee: 2500, uu: 2500, me: 0, mu: 0, eu: 2000 },
  });
  const steady = projectFromModel(f(2500, 2500), 100, 0.6);
  check('intake equal to expenditure: weight stays put', Math.abs(steady.points[1].kg - 80) < 1e-9 && steady.basis === 'model');
  const cut = projectFromModel(f(2000, 2500), 100, 0.6);
  const d4 = 80 - cut.points[0].kg, d12 = 80 - cut.points[1].kg;
  check('a 500 kcal gap: about 1.8 kg in 4 weeks', Math.abs(d4 - 1.78) < 0.1, d4.toFixed(2));
  check('the pace slows as weight falls: 12 weeks is less than 3 times 4 weeks', d12 < 3 * d4 && d12 > 2.5 * d4, `${d4.toFixed(2)} then ${d12.toFixed(2)}`);
  check('levels off where expenditure meets intake', Math.abs(cut.levelOff! - (80 - 500 / ADAPT_KCAL_PER_KG)) < 1e-9);
  check('the range widens further out', modelAt(f(2000, 2500), 84, 0.6).sd > modelAt(f(2000, 2500), 28, 0.6).sd);
  check('a noisier scale gives a wider range', modelAt(f(2000, 2500), 28, 1.0).sd > modelAt(f(2000, 2500), 28, 0.5).sd);
  const g = projectFromModel(f(2000, 2500), 100, 0.6, 75).goal!;
  check('goal 5 kg away with a 500 kcal gap: on pace with a date', g.pace === 'on_pace' && g.day! > 170 && g.day! < 200 && g.early! < g.day!, JSON.stringify(g));
  check('goal beyond where weight levels off: levels off', projectFromModel(f(2300, 2500), 100, 0.6, 70).goal?.pace === 'levels_off');
  check('goal the other way: not toward it', projectFromModel(f(2000, 2500), 100, 0.6, 85).goal?.pace === 'away');
  check('at the goal: reached', projectFromModel(f(2000, 2500), 100, 0.6, 80.3).goal?.pace === 'reached');
}

// ---------- the energy model against the straight line, in simulated people ----------
// Steady eaters, people who change how much they eat by up to 12% on a random
// day, and people who rarely mark a day as fully logged.
{
  const START = dayNumber('2026-01-01');
  const tally: Record<string, { inside: number; n: number; err: number[] }> = {};
  const add = (k: string, inside: boolean, err: number) => {
    const t = (tally[k] ??= { inside: 0, n: 0, err: [] });
    t.n++; if (inside) t.inside++; t.err.push(err);
  };
  const goalT = { inside: 0, n: 0 };
  const scens = ['steady', 'change', 'sparse'];
  for (const scen of scens) for (let s = 1; s <= 80; s++) {
    const r = mulberry(s * 31 + scen.length);
    const changeDay = 30 + Math.floor(r() * 120), shift = (r() * 2 - 1) * 0.12;
    let base: number | undefined;
    const sim = simulateWeight(s + 1000 * scens.indexOf(scen), {
      days: 260, startDay: START, fullDayProb: scen === 'sparse' ? 0.08 : 0.75,
      intake: scen !== 'change' ? undefined : (d, p) => {
        base ??= p.trueStart * (1 - (r() * 0.35 - 0.1));
        return base * (d - START >= changeDay ? 1 + shift : 1);
      },
    });
    const cache = new Map<number, number>();
    const trendOn = (d: number) => { if (!cache.has(d)) { const t = weightTrend(sim.weights, d); cache.set(d, t ? t.kg : NaN); } return cache.get(d)!; };
    for (const obs of [14, 28, 56, 84]) {
      const d = START + obs;
      const ws = sim.weights.filter(w => dayNumber(w.day) <= d);
      const tr = weightTrend(ws, d);
      if (!tr) continue;
      const est = estimateExpenditure(sim.person.profile, ws, new Map([...sim.loggedFull].filter(([k]) => k <= d)), d)!;
      const wsd = waterSwing(ws, d);
      const lin = projectWeight(tr, d), mod = projectFromModel(est.filter, d, wsd);
      for (let i = 0; i < 2; i++) {
        const day = mod.points[i].day;
        const truth = trendOn(day);
        if (!Number.isFinite(truth) || day >= START + 260) continue;
        const w = mod.points[i].weeks;
        add(`${w} weeks, model`, truth >= mod.points[i].low && truth <= mod.points[i].high, Math.abs(truth - mod.points[i].kg));
        add(`${w} weeks, line`, truth >= lin.points[i].low && truth <= lin.points[i].high, Math.abs(truth - lin.points[i].kg));
      }
      if (obs === 28 && Math.abs(tr.slope * 7) >= 0.15) for (const dist of [2, 4, 6]) {
        const dir = Math.sign(tr.slope), goalKg = tr.kg + dir * dist;
        const gp = projectFromModel(est.filter, d, wsd, goalKg).goal!;
        if (gp.pace !== 'on_pace') continue;
        let hit: number | undefined;
        for (let x = d + 1; x < START + 260; x++) { const t = trendOn(x); if (Number.isFinite(t) && (t - goalKg) * dir >= -0.5) { hit = x; break; } }
        if (hit === undefined && (gp.late === undefined || gp.late >= START + 260)) continue;
        goalT.n++;
        if (hit !== undefined && hit >= gp.early! && (gp.late === undefined || hit <= gp.late)) goalT.inside++;
      }
    }
  }
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  for (const k of Object.keys(tally).sort()) {
    const t = tally[k];
    console.log(`      ${k}: median error ${med(t.err).toFixed(2)} kg, later trend inside the range ${pct(t.inside / t.n)} of ${t.n}`);
  }
  for (const w of [4, 12]) {
    const m = tally[`${w} weeks, model`], l = tally[`${w} weeks, line`];
    check(`${w} weeks: the model's median error is at most 80% of the line's`, med(m.err) <= 0.8 * med(l.err), `${med(m.err).toFixed(2)} vs ${med(l.err).toFixed(2)} kg`);
    check(`${w} weeks: the model's range holds the later trend 75 to 92% of the time`, m.inside / m.n >= 0.75 && m.inside / m.n <= 0.92, pct(m.inside / m.n));
  }
  console.log(`      goal 2 to 6 kg ahead, model: reached inside the date range ${pct(goalT.inside / goalT.n)} of ${goalT.n}`);
  check('model goal date range holds the day the trend gets there at least 75% of the time', goalT.inside / goalT.n >= 0.75, pct(goalT.inside / goalT.n));
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
