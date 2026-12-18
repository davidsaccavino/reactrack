// Pooled starting guesses: what a summary holds, the opt-in, the pooling
// script and the engine's use of a priors file.
// Run: npx tsx test/pooled.test.ts
// Before/after numbers on simulated populations: test/pooled-measure.ts.
import { trainModel } from '../src/lib/inference';
import { fitBayes } from '../src/lib/bayes';
import { findThreshold } from '../src/lib/threshold';
import { buildSummary, parseSummary, roundHours, SUMMARY_MIN, SUMMARY_ROUND, type PooledSummary } from '../src/lib/pooled/summary';
import { poolPriors, latestPerPerson, POOL } from '../src/lib/pooled/pool';
import { activePriors, bundledPriors, inclusionOf, timingWindow, PRIOR_LIMITS, type PooledPriors } from '../src/lib/pooled/priors';
import { optIn, optOut, getSharing, syncSharing, parseSharing, SHARING_KEY, CONSENT_VERSION, type MetaStore } from '../src/lib/pooled/sharing';
import { CONSENT_SECTIONS } from '../src/lib/pooled/consentText';
import { GROUP_LABEL } from '../src/lib/triggers';
import { simulate, BASE, mulberry } from './sim/simulate';
import { readFileSync } from 'node:fs';

process.env.TZ = 'UTC';
let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const ID = 'ab'.repeat(16);

// one user with a milk trigger and 10 weeks of logs
const sim = simulate(4242, { ...BASE, trigger: 'milk', thresh: 10, days: 70, bgPerDay: 0.2, pTrig: 0.7, checkinProb: 0.8 });
const model = trainModel(sim.eats, sim.reactions, sim.checkins, [], { priors: null });

// ---------- the summary ----------
{
  const s = buildSummary(model, ID, '0.1.0', 1)!;
  check('a summary is made after 10 weeks of logs', !!s);
  const text = JSON.stringify(s);
  const KNOWN = new Set([...Object.keys(GROUP_LABEL), 'load:histamine', 'load:fodmap', 'meal:fat', 'meal:fiber', 'meal:sugars', 'meal:kcal']);
  check('only known food groups are named', s.classes.every(c => c.foods.every(f => KNOWN.has(f.g))) && s.thresholds.every(t => KNOWN.has(t.g)));
  check('no product names, barcodes or times', !/item \d|"c\d+"|timestamp|2026|product/i.test(text), text.slice(0, 80));
  // every number large enough to be a timestamp would show up as 10+ digits
  check('no long numbers (dates, ids other than the random one)', !/\d{7,}/.test(text.replace(ID, '')));
  check('only the expected fields', Object.keys(s).sort().join() === 'app,classes,days,id,onsets,schema,thresholds');
  check('app version is major.minor only', s.app === '0.1');
  check('evidence rounded to its step', s.classes.every(c => c.foods.every(f => Math.abs(f.bf / SUMMARY_ROUND.logBF - Math.round(f.bf / SUMMARY_ROUND.logBF)) < 1e-9)));
  check('evidence clipped', s.classes.every(c => c.foods.every(f => Math.abs(f.bf) <= SUMMARY_ROUND.maxLogBF)));
  check('counts are bucketed', s.classes.every(c => [0, 5, 10, 30, 100, 300].includes(c.n) && c.foods.every(f => [5, 10, 30, 100, 300].includes(f.n))));
  check('days are bucketed', [42, 90, 180, 365].includes(s.days), String(s.days));
  check('onset hours are rounded to bin middles', s.onsets.every(o => [o.q10, o.q50, o.q90].every(h => roundHours(h) === h)));
  const milk = s.classes.find(c => c.c === 'gi')?.foods.find(f => f.g === 'milk');
  check('the planted trigger carries strong evidence', !!milk && milk.bf >= 3, JSON.stringify(milk));
  const a = buildSummary(model, ID, '0.1.0', 1)!, b = buildSummary(model, ID, '0.1.0', 2)!;
  check('noise differs between draws', JSON.stringify(a.classes) !== JSON.stringify(b.classes));
  const short = trainModel(sim.eats.filter(e => e.timestamp < sim.eats[0].timestamp + 30 * 86_400_000),
    sim.reactions.filter(r => r.timestamp < sim.eats[0].timestamp + 30 * 86_400_000), [], [], { priors: null });
  check(`no summary before ${SUMMARY_MIN.days} days`, buildSummary(short, ID, '0.1.0', 1) === null);
  check('parse keeps a valid summary', JSON.stringify(parseSummary(JSON.parse(text))) === text);
  const extra = { ...JSON.parse(text), email: 'x@y.z', classes: [{ c: 'gi', n: 30, foods: [{ g: 'milk', bf: 2, n: 30, name: 'Brand' }] }] };
  const parsed = parseSummary(extra)!;
  check('parse drops unknown fields', !JSON.stringify(parsed).includes('x@y.z') && !JSON.stringify(parsed).includes('Brand'));
  check('parse refuses a bad id', parseSummary({ ...JSON.parse(text), id: 'me' }) === null);
}

// ---------- pooling ----------
// a person eats about 30 other foods with no evidence either way
const FILLER = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, 0]));
function fake(id: number, foods: Record<string, number>): PooledSummary {
  return { schema: 1, id: id.toString(16).padStart(32, '0'), app: '0.1', days: 90,
    classes: [{ c: 'gi', n: 100, foods: Object.entries({ ...FILLER, ...foods }).map(([g, bf]) => ({ g, bf, n: 30 })) }], onsets: [], thresholds: [] };
}
{
  const r = mulberry(7);
  const many: PooledSummary[] = [];
  for (let i = 1; i <= 300; i++) {
    const milkIn = r() < 0.3;
    many.push(fake(i, {
      milk: milkIn ? 5 : -1,
      gluten: r() < 0.05 ? 5 : -1,
      corn: -1,
      ...(i <= 10 ? { sesame: 5 } : {}),   // a food only 10 people eat, all linked
    }));
  }
  check('too few people: no file', poolPriors(many.slice(0, POOL.minTotal - 1), { simulated: true }) === null);
  const p = poolPriors(many, { simulated: true })!;
  const inc = p.inclusion.gi!;
  check('common trigger estimated near its share (30%)', inc.milk > 0.2 && inc.milk < 0.4, String(inc.milk));
  check('rarer trigger estimated low (5%)', inc.gluten > 0.02 && inc.gluten < 0.1, String(inc.gluten));
  check("food never linked estimated very low", inc.corn < 0.03, String(inc.corn));
  check(`food reported by fewer than ${POOL.minPeople} people left out`, !('sesame' in inc));
  check('file is marked simulated', p.simulated === true);
  const dup = latestPerPerson([fake(1, { milk: 5 }), fake(2, { milk: -1 }), fake(1, { milk: -1 })]);
  check('a newer summary replaces the same person\'s older one', dup.length === 2 && dup.find(d => d.id.endsWith('1'))!.classes[0].foods.find(f => f.g === 'milk')!.bf === -1);
  // amounts: 40 people around 30 g (log 3.4), spread 0.3
  const th = Array.from({ length: 40 }, (_, i) => ({ ...fake(1000 + i, { milk: -1 }), thresholds: [{ g: 'milk', lg: Math.round((3.4 + (r() - 0.5) * 0.6) * 4) / 4, s: 0.3 }] }));
  const p2 = poolPriors([...many, ...th], { simulated: true })!;
  check('typical amount pooled', Math.abs(p2.threshold.milk.mu - 3.4) < 0.15, JSON.stringify(p2.threshold.milk));
  const ons = Array.from({ length: 30 }, (_, i) => ({ ...fake(2000 + i, { milk: -1 }), onsets: [{ c: 'gi' as const, q10: 1, q50: 2.5, q90: 6 }] }));
  const p3 = poolPriors([...many, ...ons], { simulated: true })!;
  const w = timingWindow(p3, 'gi')!;
  check('pooled onset window around the reported one', w[0] < 1 && w[1] > 6 && w[1] < 20, w.map(x => x.toFixed(2)).join('-'));
}

// ---------- the engine ----------
{
  check('the bundled placeholder file is marked simulated', bundledPriors()?.simulated === true);
  check('the app ignores a simulated file', activePriors() === undefined);
  const a = trainModel(sim.eats, sim.reactions, sim.checkins);
  check('no priors gives the same result as before', JSON.stringify({ ...a, trainedAt: 0 }) === JSON.stringify({ ...model, trainedAt: 0 }));
  const pr: PooledPriors = { schema: 1, simulated: true, createdAt: '', people: 100, inclusion: { gi: { milk: 0.9, corn: 0.0001 } },
    inclusionOther: { gi: 0.03 }, slabSd: {}, timing: {}, threshold: {} };
  check('inclusion is kept within limits', inclusionOf(pr, 'gi', 'milk') === PRIOR_LIMITS.maxInclusion && inclusionOf(pr, 'gi', 'corn') === PRIOR_LIMITS.minInclusion);
  check('a food not in the file uses the typical value', inclusionOf(pr, 'gi', 'egg') === 0.03);

  // a higher starting chance raises the model's chance for a weakly supported food
  const r = mulberry(3);
  const n = 120, y = new Uint8Array(n), feats: number[][] = [], covs: number[][] = [];
  for (let i = 0; i < n; i++) { const has = r() < 0.5; feats.push(has ? [0] : [1]); covs.push([]); y[i] = r() < (has ? 0.35 : 0.2) ? 1 : 0; }
  const lo = fitBayes({ y, feats, covs, nFeat: 2, nCov: 0, priorInclusion: [0.02, 0.02] }, 1).foodPip[0];
  const hi = fitBayes({ y, feats, covs, nFeat: 2, nCov: 0, priorInclusion: [0.3, 0.02] }, 1).foodPip[0];
  check('per-food starting chance moves weak evidence', hi > lo, `${lo.toFixed(3)} -> ${hi.toFixed(3)}`);

  // an amount far from the pooled one stays where the person's own meals put it
  const pts = [...Array.from({ length: 10 }, (_, i) => ({ amount: 5 + i, followed: i === 3 })),
    ...Array.from({ length: 10 }, (_, i) => ({ amount: 80 + i * 5, followed: i !== 4 }))];
  const own = findThreshold(pts, 0.1)!;
  const withPrior = findThreshold(pts, 0.1, undefined, { mu: Math.log(3), tau: 0.3 })!;
  check('amount stays inside the gap the person\'s meals leave', withPrior.grams >= own.upTo && withPrior.grams <= own.from, `${own.grams.toFixed(1)} -> ${withPrior.grams.toFixed(1)}`);
  check('own estimate kept beside it', !!withPrior.own && Math.abs(withPrior.own.grams - own.grams) < 1e-9);
}

// ---------- opt-in and sending ----------
function memStore(): MetaStore & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return { data, get: async k => data[k], set: async (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } };
}
await (async () => {
  const st = memStore();
  check('off by default', (await getSharing(st)).optedIn === false);
  check('an old consent version counts as off', parseSharing({ optedIn: true, consentVersion: CONSENT_VERSION - 1, id: ID }).optedIn === false);
  const calls: { url: string; body: string; credentials: string }[] = [];
  const f = async (url: string, init: { body: string; credentials: string }) => { calls.push({ url, body: init.body, credentials: init.credentials }); return { ok: true }; };
  await syncSharing(model, st, '0.1.0', { endpoint: 'https://example.test', fetch: f });
  check('nothing sent while off', calls.length === 0);
  const on = await optIn(st);
  check('opting in makes a random 128-bit id', /^[0-9a-f]{32}$/.test(on.id!));
  await syncSharing(model, st, '0.1.0', { endpoint: '', fetch: f });
  check('no endpoint: nothing sent', calls.length === 0 && (await getSharing(st)).lastResult === 'no-server');
  const now = Date.now();
  await syncSharing(model, st, '0.1.0', { endpoint: 'https://example.test', fetch: f, now });
  check('opted in: one summary sent', calls.length === 1 && calls[0].url.endsWith('/summary'));
  check('sent without cookies', calls[0].credentials === 'omit');
  check('sent with the opt-in id', JSON.parse(calls[0].body).id === on.id);
  await syncSharing(model, st, '0.1.0', { endpoint: 'https://example.test', fetch: f, now: now + 86_400_000 });
  check('not sent again within a week', calls.length === 1);
  await optOut(st, true);
  await syncSharing(model, st, '0.1.0', { endpoint: 'https://example.test', fetch: f, now: now + 8 * 86_400_000 });
  check('withdrawing with delete asks the server to delete that id', calls.length === 2 && calls[1].url.endsWith('/delete') && JSON.parse(calls[1].body).id === on.id);
  check('nothing more sent after withdrawing', (await getSharing(st)).pendingDelete!.length === 0);
  const again = await optIn(st);
  check('opting in again makes a new id', again.id !== on.id);
  // a failed delete is kept and retried
  await syncSharing(model, st, '0.1.0', { endpoint: 'https://example.test', fetch: f, now: now + 30 * 86_400_000 });
  await optOut(st, true);
  const bad = async () => ({ ok: false });
  await syncSharing(model, st, '0.1.0', { endpoint: 'https://example.test', fetch: bad });
  check('a failed delete request is kept for later', (await getSharing(st)).pendingDelete!.includes(again.id!));
  check('state stored under its own key', SHARING_KEY in st.data);
})();

// ---------- wording ----------
{
  const all = CONSENT_SECTIONS.flatMap(s => [s.h, ...s.p]).join(' ');
  check('consent says what is sent, what is never sent, that it is health data, and how to stop',
    /What is sent/.test(all) && /never sent/.test(all) && /health/.test(all) && /stop at any time/.test(all) && /deleted/.test(all));
  const policy = readFileSync(new URL('../docs/PRIVACY.md', import.meta.url), 'utf8');
  check('privacy policy describes pooled sharing', /pooled sharing/i.test(policy) && /off unless you turn it on/i.test(policy));
}

console.log(failures ? `\n${failures} FAILED` : '\nALL TESTS PASSED');
process.exit(failures ? 1 : 0);
