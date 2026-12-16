// Unit tests for the inference engine and mass estimator.
// Run: npx tsx test/inference.test.ts
// Rate tests over many simulated users are in test/sim.test.ts.
import { trainModel, scoreProduct, dayKey, ENGINE } from '../src/lib/inference';
import { estimateMassFractions } from '../src/lib/massEstimate';
import type { EatEvent, ReactionEvent, CheckIn, Product } from '../src/types';
import { mulberry } from './sim/simulate';

// Day boundaries are local time; pin the zone so results match on every machine.
process.env.TZ = 'UTC';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

const HOUR = 3600_000, DAY = 24 * HOUR;
const t0 = Date.parse('2026-06-01T00:00:00');

const mkProduct = (grams: Record<string, number>): Product => ({
  barcode: 'p', name: 'test', allergenTags: [], nutriments: {}, fetchedAt: 0, source: 'manual',
  ingredients: Object.entries(grams).map(([grp, g], i) => ({
    id: grp, text: grp, rank: i, massFrac: g / 100, groups: [grp], estimateSource: 'rank-model' as const,
  })),
});

/** One user: 3 meals a day from `menus`; reacts (bloating, 1-5 h later) to `cause(meal)`. */
function user(seed: number, days: number, menus: Record<string, number>[],
  cause: (m: Record<string, number>) => boolean, noise = 0.1) {
  const r = mulberry(seed);
  const eats: EatEvent[] = [], reactions: ReactionEvent[] = [];
  for (let d = 0; d < days; d++) for (const h of [8, 13, 19]) {
    const meal = menus[Math.floor(r() * menus.length)];
    const ts = t0 + d * DAY + h * HOUR;
    eats.push({ barcode: 'x', productName: 'm', timestamp: ts, portionGrams: 100, exposures: meal });
    if (cause(meal) && r() < 0.85) reactions.push({ timestamp: ts + (1 + r() * 4) * HOUR, symptom: 'bloating', severity: 2 });
    else if (r() < noise / 3) reactions.push({ timestamp: ts + r() * 5 * HOUR, symptom: 'bloating', severity: 1 });
  }
  return { eats, reactions };
}

// ---------- readiness gate ----------
{
  const menus = [{ milk: 20, gluten: 30 }, { gluten: 40 }, { corn: 25 }, { milk: 15 }];
  const u = user(1, 10, menus, m => (m.milk ?? 0) > 5);
  const m = trainModel(u.eats, u.reactions);
  check('10 days → not ready', !m.ready, `days=${m.readiness.days}/${m.readiness.daysNeeded}`);
  check('not-ready model gives no verdict', scoreProduct(m, mkProduct({ milk: 20 }), 100).status === 'insufficient-data');
  check('not-ready model names no suspects', m.suspects.length === 0);
}

// ---------- planted trigger, with a co-occurring innocent ----------
const menus = [
  { milk: 12, gluten: 30 }, { gluten: 40, soy: 2 }, { corn: 25 }, { milk: 20 },
  { soy: 8, gluten: 15, corn: 10 }, { gluten: 35, corn: 5 }, { milk: 8, cocoa: 5, gluten: 10 }, { corn: 30, soy: 3 },
];
const planted = user(42, 30, menus, m => (m.milk ?? 0) > 5);
const model = trainModel(planted.eats, planted.reactions);
{
  check('ready at 30 days', model.ready);
  const milk = model.suspects.find(s => s.groups.includes('milk'));
  check('milk found', !!milk, model.suspects.map(s => s.labels.join('+')).join(', '));
  check('milk found for gut symptoms', milk?.symptomClass === 'gi');
  check('milk passes the family-wise check', (milk?.pValue ?? 1) <= ENGINE.alpha, `p=${milk?.pValue.toFixed(3)}`);
  check('gluten (often eaten with milk) not a suspect', !model.suspects.some(s => s.groups.includes('gluten')));
  check('corn not a suspect', !model.suspects.some(s => s.groups.includes('corn')));
}

// ---------- scan wording and dose ----------
{
  const big = scoreProduct(model, mkProduct({ milk: 15, gluten: 50 }), 100);
  check('product with milk → high', big.verdict === 'high', big.headline);
  check('headline names the trigger and amount', /^Contains your suspected trigger: Milk \/ dairy \(about 15 g\)$/.test(big.headline ?? ''), big.headline);
  const tiny = scoreProduct(model, mkProduct({ milk: 0.2, gluten: 50 }), 100);
  check('trace of milk → caution, not high', tiny.verdict === 'caution', tiny.headline);
  const free = scoreProduct(model, mkProduct({ corn: 60, soy: 5 }), 100);
  check('milk-free product → low', free.verdict === 'low', free.headline);
  check('low verdict says untested, not safe', /untested/.test(free.detail ?? ''));
}

// ---------- aliased groups are reported as one set ----------
{
  // carrageenan and gums only ever appear together
  const am = [{ carrageenan: 0.2, gums: 0.4, milk: 50 }, { gluten: 40 }, { corn: 25 }, { soy: 5, gluten: 10 }, { tomato: 60 }];
  const u = user(7, 40, am, m => (m.carrageenan ?? 0) > 0);
  const m = trainModel(u.eats, u.reactions);
  const s = m.suspects.find(x => x.groups.includes('carrageenan'));
  check('aliased trigger found', !!s, m.suspects.map(x => x.labels.join('+')).join(', '));
  check('aliased groups reported together', !!s && s.groups.includes('gums') && s.groups.includes('milk'), s?.labels.join(' + '));
  const v = scoreProduct(m, mkProduct({ gums: 0.5, corn: 30 }), 100);
  check('product with only part of the set → caution', v.verdict === 'caution', v.headline);
}

// ---------- symptom classes are tested separately ----------
{
  const u = user(9, 30, menus, m => (m.milk ?? 0) > 5);
  const reactions = u.reactions.map(r => ({ ...r, symptom: 'hives' as const }));
  const m = trainModel(u.eats, reactions);
  const milk = m.suspects.find(s => s.groups.includes('milk'));
  check('skin reactions → milk found for skin symptoms', milk?.symptomClass === 'skin', milk?.symptomClass);
}

// ---------- only checked-in days count ----------
{
  const checkins: CheckIn[] = [];
  for (let d = 0; d < 30; d++) if (d % 2 === 0) checkins.push({ day: dayKey(t0 + d * DAY + 12 * HOUR), status: 'some', at: 0 });
  const m = trainModel(planted.eats, planted.reactions, checkins);
  check('meals on days without a check-in are left out', m.nAnalysed < model.nAnalysed * 0.6,
    `${m.nAnalysed} of ${model.nAnalysed}`);
  check('check-in days counted', m.nCheckinDays === 15);
  const unscanned: EatEvent[] = planted.eats.map(e => ({ ...e, exposures: {}, unscanned: true }));
  const mu = trainModel(unscanned, planted.reactions);
  check('unscanned meals are never analysed', mu.nAnalysed === 0 && mu.suspects.length === 0);
}

check('dayKey is local YYYY-MM-DD', dayKey(Date.parse('2026-06-03T23:30:00')) === '2026-06-03');

// ---------- mass estimation ----------
{
  const { fracs } = estimateMassFractions(
    ['wheat flour', 'sugar', 'palm oil', 'cocoa powder', 'salt', 'baking soda', 'natural flavor']);
  const sum = fracs.reduce((a, b) => a + b, 0);
  check('fractions sum to 1', Math.abs(sum - 1) < 1e-6, `sum=${sum.toFixed(4)}`);
  check('monotonic non-increasing', fracs.every((f, i) => i === 0 || f <= fracs[i - 1] + 1e-9),
    fracs.map(f => (f * 100).toFixed(1)).join(', '));
  check('salt anchored ~1.2%', fracs[4] > 0.005 && fracs[4] < 0.03, `salt=${(fracs[4] * 100).toFixed(2)}%`);
  check('flour dominates', fracs[0] > 0.25, `flour=${(fracs[0] * 100).toFixed(1)}%`);
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
