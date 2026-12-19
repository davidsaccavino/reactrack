// Tests for the projected weight and the goal-weight date (src/lib/projection.ts),
// checked against the weight simulator in test/sim/weight.ts.
// Run: npx tsx test/projection.test.ts
import { dayNumber, weightTrend, type Trend, type WeightEntry } from '../src/lib/energy';
import { projectWeight, projectionSd, weeksByPlan } from '../src/lib/projection';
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

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
