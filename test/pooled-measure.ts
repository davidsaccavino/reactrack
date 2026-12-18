// Measures pooled priors on simulated populations (not part of npm test: it
// takes several minutes).
//
//   npx tsx test/pooled-measure.ts [--write-priors]
//
// 1. A training population (people who opted in) is run through the engine
//    with no pooled priors, as phones would be before any file exists; each
//    person's summary is built (with its noise and rounding) and the
//    summaries are pooled into a priors file. --write-priors saves it as the
//    bundled placeholder, marked simulated.
// 2. New people (other seeds) are run at 3, 4, 5, 6, 8 and 12 weeks of logs,
//    without and with the pooled priors. Reported: how soon their real
//    trigger shows (a chance of 80% or more, the app's Medium link), how
//    many other foods reach 80% (false suspects), named links, learned
//    timing and amounts.
// 3. People whose trigger is rare in the population, and whose symptoms
//    start much sooner than usual, are checked for being pushed toward the
//    population: their own trigger's chance, common foods' chances, and
//    their learned timing, without and with.
import { writeFileSync } from 'node:fs';
import { trainModel } from '../src/lib/inference';
import { buildSummary } from '../src/lib/pooled/summary';
import { symptomDef, type SymptomKey } from '../src/types';
import { poolPriors } from '../src/lib/pooled/pool';
import type { PooledPriors } from '../src/lib/pooled/priors';
import type { ModelState } from '../src/types';
import { simulate } from './sim/simulate';
import { person, RARE } from './sim/population';

process.env.TZ = 'UTC';
const N_TRAIN = Number(process.env.POOL_TRAIN ?? 400);
const N_TEST = Number(process.env.POOL_TEST ?? 150);
const N_ODD = Number(process.env.POOL_ODD ?? 60);
const CHECK_DAYS = [21, 28, 35, 42, 56, 84];
const SHOW = 0.8;

const hex = (k: number) => k.toString(16).padStart(32, '0');
const t0 = Date.now();

// ---- 1. training population ----
const summaries: unknown[] = [];
for (let k = 1; k <= N_TRAIN; k++) {
  const days = 42 + (k * 37) % 79;           // 6 to 17 weeks of logs
  const p = person(100_000 + k, days);
  const u = simulate(100_000 + k * 7919, p.s);
  const m = trainModel(u.eats, u.reactions, u.checkins, [], { priors: null });
  const s = buildSummary(m, hex(k), '0.1.0', k);
  if (s) summaries.push(s);
}
const priors = poolPriors(summaries, { simulated: true, createdAt: '2026-12-18',
  note: `SIMULATED: pooled from ${summaries.length} made-up people (test/sim/population.ts). Not real data; the app ignores files marked simulated.` });
if (!priors) throw new Error('not enough summaries');
console.log(`training: ${summaries.length} of ${N_TRAIN} people sent a summary (${Math.round((Date.now() - t0) / 1000)} s)`);
const top = (cls: 'gi' | 'skin' | 'neuro') => Object.entries(priors.inclusion[cls] ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 6)
  .map(([g, v]) => `${g} ${(v * 100).toFixed(1)}%`).join(', ');
console.log(`  inclusion gi: ${top('gi')} (other ${((priors.inclusionOther.gi ?? 0) * 100).toFixed(1)}%)`);
console.log(`  inclusion skin: ${top('skin')} (other ${((priors.inclusionOther.skin ?? 0) * 100).toFixed(1)}%)`);
console.log(`  inclusion neuro: ${top('neuro')} (other ${((priors.inclusionOther.neuro ?? 0) * 100).toFixed(1)}%)`);
console.log(`  timing: ${Object.entries(priors.timing).map(([c, t]) => `${c} ${t!.people} people`).join(', ')}; amounts: ${Object.keys(priors.threshold).length} foods; effect sizes: ${Object.keys(priors.slabSd).length} foods`);
if (process.argv.includes('--write-priors')) {
  writeFileSync(new URL('../src/lib/pooled/pooledPriors.json', import.meta.url), JSON.stringify(priors, null, 1) + '\n');
  console.log('  wrote src/lib/pooled/pooledPriors.json (simulated)');
}

const chanceOf = (m: ModelState, g: string) => Math.max(0, ...(m.likelihoods ?? []).flatMap(l => l.foods.filter(f => f.group === g).map(f => f.p)));
/** The onset window the engine used for a symptom: learned, else pooled, else general. Its middle (on a log scale) is where the kernel peaks. */
const windowMid = (m: ModelState, sym: SymptomKey) => {
  const t = m.timing?.find(t => t.symptoms.includes(sym));
  const [lo, hi] = t ? [t.lo, t.hi] : symptomDef(sym).windowHours;
  return Math.sqrt(lo * hi);
};
const falseHigh = (m: ModelState, trig?: string) => (m.likelihoods ?? []).flatMap(l => l.foods).filter(f => f.group !== trig && f.p >= SHOW).length;

// ---- 2. new people ----
type Arm = { shown: number[]; named: number[]; falseUsers: number[]; falseFoods: number[]; firstWeek: number[]; thr: number; thrErr: number[]; tim: number; timErr: number[] };
const arm = (): Arm => ({ shown: CHECK_DAYS.map(() => 0), named: CHECK_DAYS.map(() => 0), falseUsers: CHECK_DAYS.map(() => 0), falseFoods: CHECK_DAYS.map(() => 0), firstWeek: [], thr: 0, thrErr: [], tim: 0, timErr: [] });
const arms: Record<'without' | 'with', Arm> = { without: arm(), with: arm() };
let nTrig = 0;
const cal: Record<'without' | 'with', { n: number; real: number }> = { without: { n: 0, real: 0 }, with: { n: 0, real: 0 } };
for (let k = 1; k <= N_TEST; k++) {
  const p = person(500_000 + k, 84);
  if (p.s.trigger) nTrig++;
  for (const [name, pr] of [['without', null], ['with', priors]] as const) {
    const a = arms[name];
    let first = -1;
    CHECK_DAYS.forEach((d, j) => {
      const u = simulate(500_000 + k * 7919, { ...p.s, days: d });
      const m = trainModel(u.eats, u.reactions, u.checkins, [], { priors: pr as PooledPriors | null });
      const fh = falseHigh(m, p.s.trigger);
      if (fh) a.falseUsers[j]++;
      a.falseFoods[j] += fh;
      for (const f of (m.likelihoods ?? []).flatMap(l => l.foods)) if (f.p >= SHOW) { cal[name].n++; if (f.group === p.s.trigger) cal[name].real++; }
      if (!p.s.trigger) return;
      if (chanceOf(m, p.s.trigger) >= SHOW) { a.shown[j]++; if (first < 0) first = d / 7; }
      const sus = m.suspects.find(s => s.groups.includes(p.s.trigger!));
      if (sus) a.named[j]++;
      if (d === 84) {
        if (sus?.threshold) { a.thr++; a.thrErr.push(Math.abs(Math.log(sus.threshold.grams / p.s.thresh))); }
        if (m.timing?.some(t => t.symptomClass === p.cls)) a.tim++;
        a.timErr.push(Math.abs(Math.log(windowMid(m, p.s.reactSym) / Math.sqrt(p.delay![0] * p.delay![1]))));
      }
    });
    if (p.s.trigger) a.firstWeek.push(first < 0 ? Infinity : first);
  }
}
const pc = (x: number, n: number) => `${Math.round((100 * x) / Math.max(1, n))}%`;
const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
console.log(`\nnew people: ${N_TEST} (${nTrig} with a trigger) (${Math.round((Date.now() - t0) / 1000)} s)`);
console.log(`  weeks:                         ${CHECK_DAYS.map(d => String(d / 7).padStart(5)).join('')}`);
for (const name of ['without', 'with'] as const) {
  const a = arms[name];
  console.log(`  ${name.padEnd(8)} trigger at 80%+:     ${a.shown.map(x => pc(x, nTrig).padStart(5)).join('')}`);
  console.log(`  ${name.padEnd(8)} trigger named:       ${a.named.map(x => pc(x, nTrig).padStart(5)).join('')}`);
  console.log(`  ${name.padEnd(8)} people w/ false 80%+: ${a.falseUsers.map(x => pc(x, N_TEST).padStart(5)).join('')}`);
}
for (const name of ['without', 'with'] as const) {
  const a = arms[name];
  const fin = a.firstWeek.filter(Number.isFinite);
  console.log(`  ${name}: median first week at 80%+ ${med(a.firstWeek)} (shown by week 12 for ${pc(fin.length, nTrig)}); 80%+ foods that were the real trigger ${pc(cal[name].real, cal[name].n)} of ${cal[name].n}`);
  console.log(`  ${name}: amount shown at 12 weeks for ${pc(a.thr, nTrig)}, median error ${Math.round(100 * (Math.exp(med(a.thrErr)) - 1))}%; own timing learned for ${pc(a.tim, nTrig)}; middle of the onset window used off by a median ${Math.round(100 * (Math.exp(med(a.timErr)) - 1))}%`);
}

// ---- 3. unusual people ----
const odd = { without: { own: 0, ownP: [] as number[], common: 0, timErr: [] as number[], tim: 0 }, with: { own: 0, ownP: [] as number[], common: 0, timErr: [] as number[], tim: 0 } };
const COMMON = ['milk', 'gluten', 'fructose', 'egg', 'msg', 'caffeine', 'artificial_sweeteners', 'histamine'];
for (let k = 1; k <= N_ODD; k++) {
  const trig = RARE[k % RARE.length];
  const p = person(900_000 + k, 84, { trigger: trig, delay: [0.15, 0.6] });
  const u = simulate(900_000 + k * 7919, p.s);
  for (const [name, pr] of [['without', null], ['with', priors]] as const) {
    const m = trainModel(u.eats, u.reactions, u.checkins, [], { priors: pr as PooledPriors | null });
    const c = chanceOf(m, trig);
    odd[name].ownP.push(c);
    if (c >= SHOW) odd[name].own++;
    if (COMMON.some(g => chanceOf(m, g) >= 0.5)) odd[name].common++;
    if (m.timing?.some(t => t.symptomClass === p.cls)) odd[name].tim++;
    odd[name].timErr.push(Math.log(windowMid(m, p.s.reactSym) / Math.sqrt(0.15 * 0.6)));
  }
}
console.log(`\nunusual people: ${N_ODD} (rare trigger, symptoms 10 to 35 minutes after eating), 12 weeks`);
for (const name of ['without', 'with'] as const) {
  const o = odd[name];
  console.log(`  ${name}: own trigger at 80%+ ${pc(o.own, N_ODD)} (median chance ${Math.round(100 * med(o.ownP))}%); a common food at 50%+ ${pc(o.common, N_ODD)}; own timing learned ${pc(o.tim, N_ODD)}, middle of the onset window used off by a median ${Math.round(100 * (Math.exp(Math.abs(med(o.timErr))) - 1))}% (${med(o.timErr) > 0 ? 'later' : 'sooner'})`);
}
console.log(`\ndone in ${Math.round((Date.now() - t0) / 1000)} s`);
