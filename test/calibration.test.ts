// Calibration: when the app calls a link Strong or Likely, is it right about
// as often as those words promise? Varied simulated users (random trigger or
// none, amount needed, how often it sets symptoms off, background symptoms,
// meals a day, weeks of logs, check-ins) are run through the engine, and
// each food the all-foods model gives a chance to is checked against the
// trigger that was planted.
// Run: npx tsx test/calibration.test.ts
//
// Scan chances, measured with 1,200 users on meals the model didn't see
// (trained on the first 70% of their days): 6/14/26/41/57/79% predicted vs
// 8/15/23/38/59/79% seen. Before effect sizes came from their own wider fit
// (BAYES.predictSlabSd), 57% and 76% predicted came true 64% and 80% of the time.
//
// Measured with 400 users: foods at 95% or more were the real trigger 95% of
// the time, foods at 80-95% 76%, foods at 2-20% 2%. Suspects labelled Strong
// were real 96% of the time (87% with the earlier labels), Likely 82% (79%).
import { trainModel, ENGINE } from '../src/lib/inference';
import { strengthOf, rateRatio } from '../src/lib/stats';
import { mealFeatures, chanceAfter, spread } from '../src/lib/predict';
import { SYMPTOMS, classesOf } from '../src/types';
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
// Scan chance on meals the model didn't see: trained on the first 70% of
// each user's days, then each later meal's chance against whether a symptom
// of that kind followed it in its window.
const scanBins = [0, 0.1, 0.2, 0.35, 0.5, 0.65].map((lo, i, a) => ({ lo, hi: a[i + 1] ?? 1.01, n: 0, sum: 0, seen: 0 }));
const HOUR = 3600_000;
let thin = 0, thinEx = '';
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
  for (const x of [...m.suspects, ...(m.patterns ?? [])]) {
    if (x.nExposedFollowed < ENGINE.minSupport || x.nExposedFollowed / x.nExposed <= x.nOtherFollowed / Math.max(1, x.nOther)) {
      thin++; thinEx ||= `${x.labels.join('+')} ${x.nExposedFollowed}/${x.nExposed} vs ${x.nOtherFollowed}/${x.nOther}`;
    }
  }
  {
    const cut = Date.parse('2026-06-01T00:00:00') + Math.floor(s.days * 0.7) * 24 * HOUR;
    const h = trainModel(eats.filter(e => e.timestamp < cut), reactions.filter(r => r.timestamp < cut),
      checkins.filter(c => Date.parse(c.day) < cut));
    for (const l of h.ready ? h.likelihoods ?? [] : []) {
      if (!l.posterior?.samples.length) continue;
      const rs = reactions.filter(r => classesOf(r.symptom).includes(l.symptomClass));
      for (const e of eats) {
        if (e.timestamp < cut) continue;
        const p = spread(chanceAfter(l.posterior, mealFeatures(l.posterior, e.exposures))).mid;
        const seen = rs.some(r => {
          const t = h.timing?.find(x => x.symptomClass === l.symptomClass && x.symptoms.includes(r.symptom));
          const [lo, hi] = t ? [t.lo, t.hi] : SYMPTOMS.find(x => x.key === r.symptom)!.windowHours;
          const dt = (r.timestamp - e.timestamp) / HOUR;
          return dt >= lo && dt <= hi;
        });
        const b = scanBins.find(x => p >= x.lo && p < x.hi)!;
        b.n++; b.sum += p; if (seen) b.seen++;
      }
    }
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
for (const b of scanBins) console.log(`      scan chance ${b.lo}-${b.hi < 1 ? b.hi : 1}: ${b.n} later meals, predicted ${pct(b.sum, b.n)}, seen ${pct(b.seen, b.n)}`);
check('every link has at least 3 meals followed by symptoms, and more often than without it', thin === 0, thinEx);
const scanTop = scanBins[scanBins.length - 1];
check('scan chances of 65% or more come true about as often as they say (within 10 points)', scanTop.n < 50 || Math.abs(scanTop.sum - scanTop.seen) <= 0.1 * scanTop.n,
  `${pct(scanTop.sum, scanTop.n)} predicted, ${pct(scanTop.seen, scanTop.n)} seen, ${scanTop.n} meals`);
const scanHigh = scanBins.filter(b => b.lo >= 0.5).reduce((a, b) => ({ n: a.n + b.n, sum: a.sum + b.sum, seen: a.seen + b.seen }), { n: 0, sum: 0, seen: 0 });
check('scan chances of 50% or more come true about as often as they say (within 4 points)', scanHigh.n < 50 || Math.abs(scanHigh.sum - scanHigh.seen) <= 0.04 * scanHigh.n,
  `${pct(scanHigh.sum, scanHigh.n)} predicted, ${pct(scanHigh.seen, scanHigh.n)} seen, ${scanHigh.n} meals`);
const top = bins[4], high = bins[3], low = bins[0];
check('foods at 95% or more are the real trigger at least 85% of the time', top.real >= 0.85 * top.n, pct(top.real, top.n));
check('foods at 80-95% are the real trigger at least 60% of the time', high.n < 5 || high.real >= 0.6 * high.n, pct(high.real, high.n));
check('foods at 2-20% are the real trigger at most 10% of the time', low.real <= 0.1 * low.n, pct(low.real, low.n));
const st = label.strong ?? { n: 0, real: 0 };
check('Strong links are real at least 90% of the time', st.real >= 0.9 * st.n, pct(st.real, st.n));
const lk = label.likely ?? { n: 0, real: 0 };
check('Likely links are real at least 65% of the time', lk.n < 5 || lk.real >= 0.65 * lk.n, pct(lk.real, lk.n));
process.exit(failures === 0 ? 0 : 1);
