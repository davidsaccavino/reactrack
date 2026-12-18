// Calibration: when the app calls a link Strong or Likely, is it right about
// as often as those words promise? Varied simulated users (random trigger or
// none, amount needed, how often it sets symptoms off, background symptoms,
// meals a day, weeks of logs, check-ins) are run through the engine, and
// each food the all-foods model gives a chance to is checked against the
// trigger that was planted.
// Run: npx tsx test/calibration.test.ts
//
// Measured with 400 users: foods at 95% or more were the real trigger 95% of
// the time, foods at 80-95% 76%, foods at 2-20% 2%. Suspects labelled Strong
// were real 96% of the time (87% with the earlier labels), Likely 82% (79%).
import { trainModel } from '../src/lib/inference';
import { strengthOf, rateRatio } from '../src/lib/stats';
import { simulate, BASE, CATALOG, mulberry, type Scenario } from './sim/simulate';

process.env.TZ = 'UTC';
const N = Number(process.env.CAL_N ?? 150);
const GROUPS = [...new Set(CATALOG.flatMap(m => Object.keys(m)))];
const SYMS = ['bloating', 'hives', 'headache', 'diarrhea', 'itching', 'nausea'] as const;

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

export function varied(k: number): Scenario {
  const r = mulberry(k * 104729);
  const trigger = r() < 0.25 ? undefined : GROUPS[Math.floor(r() * GROUPS.length)];
  const grams = trigger ? CATALOG.map(m => m[trigger] ?? 0).filter(x => x > 0).sort((a, b) => a - b) : [];
  return {
    ...BASE, trigger,
    thresh: grams.length ? grams[Math.floor(r() * grams.length)] : 1,
    reactSym: SYMS[Math.floor(r() * SYMS.length)],
    pTrig: 0.3 + r() * 0.6, bgPerDay: 0.05 + r() * 0.3,
    mealsPerDay: 3 + Math.floor(r() * 3), days: 30 + Math.floor(r() * 90),
    checkinProb: r() < 0.5 ? 0.8 : 0,
  };
}

const bin = (lo: number, hi: number) => ({ lo, hi, n: 0, real: 0, sum: 0 });
const bins = [bin(0.02, 0.2), bin(0.2, 0.5), bin(0.5, 0.8), bin(0.8, 0.95), bin(0.95, 1.01)];
const label: Record<string, { n: number; real: number }> = {};
const oldLabel: Record<string, { n: number; real: number }> = {};
for (let k = 1; k <= N; k++) {
  const s = varied(k);
  const { eats, reactions, checkins } = simulate(k * 7919, s);
  const m = trainModel(eats, reactions, checkins);
  if (!m.ready) continue;
  for (const l of m.likelihoods ?? []) for (const f of l.foods) {
    const b = bins.find(x => f.p >= x.lo && f.p < x.hi);
    if (b) { b.n++; b.sum += f.p; if (f.group === s.trigger) b.real++; }
  }
  for (const x of m.suspects) {
    const real = x.groups.includes(s.trigger ?? '-') ? 1 : 0;
    const ratio = rateRatio(x.nExposedFollowed, x.nExposed, x.nOtherFollowed, x.nOther);
    const a = (label[strengthOf(ratio, x.pValue, x.probability)] ??= { n: 0, real: 0 }); a.n++; a.real += real;
    const o = (oldLabel[strengthOf(ratio, x.pValue)] ??= { n: 0, real: 0 }); o.n++; o.real += real;
  }
}
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '-');
for (const b of bins) console.log(`      chance ${b.lo}-${b.hi < 1 ? b.hi : 1}: ${b.n} foods, mean ${pct(b.sum, b.n)}, real trigger ${pct(b.real, b.n)}`);
for (const k of ['strong', 'likely', 'possible']) {
  console.log(`      ${k}: ${pct(label[k]?.real ?? 0, label[k]?.n ?? 0)} of ${label[k]?.n ?? 0} real (earlier labels ${pct(oldLabel[k]?.real ?? 0, oldLabel[k]?.n ?? 0)} of ${oldLabel[k]?.n ?? 0})`);
}
const top = bins[4], high = bins[3], low = bins[0];
check('foods at 95% or more are the real trigger at least 85% of the time', top.real >= 0.85 * top.n, pct(top.real, top.n));
check('foods at 80-95% are the real trigger at least 60% of the time', high.n < 5 || high.real >= 0.6 * high.n, pct(high.real, high.n));
check('foods at 2-20% are the real trigger at most 10% of the time', low.real <= 0.1 * low.n, pct(low.real, low.n));
const st = label.strong ?? { n: 0, real: 0 };
check('Strong links are real at least 90% of the time', st.real >= 0.9 * st.n, pct(st.real, st.n));
const lk = label.likely ?? { n: 0, real: 0 };
check('Likely links are real at least 65% of the time', lk.n < 5 || lk.real >= 0.65 * lk.n, pct(lk.real, lk.n));
process.exit(failures === 0 ? 0 : 1);
