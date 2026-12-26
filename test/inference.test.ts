// Unit tests for the inference engine and mass estimator.
// Run: npx tsx test/inference.test.ts
// Rate tests over many simulated users are in test/sim.test.ts.
import { trainModel, scoreProduct, dayKey, ENGINE } from '../src/lib/inference';
import { estimateMassFractions } from '../src/lib/massEstimate';
import type { EatEvent, ReactionEvent, CheckIn, Product } from '../src/types';
import { mulberry } from './sim/simulate';
import { wilson, rateRatio, rateDifference, strengthOf, rankLinks, trendZ } from '../src/lib/stats';
import { checkProductAllergies, fromFreeText, parseAllergies, type KnownAllergy } from '../src/lib/allergies';
import { parseIngredientText, traceGroups } from '../src/lib/off';
import { scanSummary } from '../src/lib/scanSummary';
import { eatGain, skipGain, mealGain, testProgress, type GuidedTest } from '../src/lib/guided';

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

// ---------- confidence ranges ----------
{
  const w = wilson(26, 42);
  check('Wilson 26/42 ≈ 46%–75%', Math.abs(w.lo - 0.465) < 0.01 && Math.abs(w.hi - 0.752) < 0.01, `${w.lo.toFixed(3)}-${w.hi.toFixed(3)}`);
  const z = wilson(0, 15);
  check('Wilson 0/15 starts at 0 and stays below 25%', z.lo === 0 && z.hi < 0.25, z.hi.toFixed(3));
  const rr = rateRatio(26, 42, 25, 100);
  check('ratio 62% vs 25% ≈ 2.5, range excludes 1', Math.abs(rr.est - 2.476) < 0.01 && rr.lo > 1.5 && rr.hi < 4, `${rr.lo.toFixed(2)}-${rr.hi.toFixed(2)}`);
  const r0 = rateRatio(0, 20, 10, 80);
  check('ratio with a zero count stays finite', Number.isFinite(r0.lo) && Number.isFinite(r0.hi) && r0.est < 1);
  const d = rateDifference(26, 42, 25, 100);
  check('difference range contains the estimate', d.lo < d.est && d.est < d.hi && d.lo > 0, `${d.lo.toFixed(3)}..${d.hi.toFixed(3)}`);
  check('strength from the low end of the range', strengthOf({ est: 5, lo: 3.2, hi: 8 }) === 'strong'
    && strengthOf({ est: 2.5, lo: 1.7, hi: 3.6 }) === 'likely' && strengthOf({ est: 1.8, lo: 1.1, hi: 3 }) === 'possible');
  const link = (id: string, k1: number, n1: number, k2: number, n2: number) =>
    ({ id, nExposedFollowed: k1, nExposed: n1, nOtherFollowed: k2, nOther: n2, pValue: 0.04 });
  const order = rankLinks([link('weak', 151, 230, 226, 541), link('strong', 60, 80, 40, 400), link('medium', 48, 112, 80, 400)]).map(l => l.id);
  check('links ranked strongest first', order.join(',') === 'strong,medium,weak', order.join(','));
  const byChance = rankLinks([{ ...link('a', 60, 80, 40, 400), probability: 0.5 }, { ...link('b', 48, 112, 80, 400), probability: 0.97 }]).map(l => l.id);
  check('model chance decides the order when there is one', byChance.join(',') === 'b,a', byChance.join(','));
}

// ---------- plain-language counts on suspects ----------
{
  const milk = model.suspects.find(s => s.groups.includes('milk'))!;
  check('suspect carries counts for the comparison meals',
    milk.nOther > 0 && Math.abs(milk.nOtherFollowed / milk.nOther - milk.rateOther) < 1e-9, `${milk.nOtherFollowed}/${milk.nOther}`);
}

// ---------- checking sensitivities the user named ----------
{
  const m = trainModel(planted.eats, planted.reactions, [], ['milk', 'corn', 'gluten', 'peanut']);
  const by = (g: string) => m.checks.find(c => c.group === g)!;
  check('named milk: logs support it', by('milk').verdict === 'supported', `${by('milk').verdict} p=${by('milk').pValue}`);
  check('named milk: strongest for gut symptoms', by('milk').best?.symptomClass === 'gi');
  check('named corn: not supported', by('corn').verdict !== 'supported', by('corn').verdict);
  check('named gluten (eaten with milk): not supported', by('gluten').verdict !== 'supported', by('gluten').verdict);
  check('named gluten: compared apart for milk', !!by('gluten').best?.adjustedFor?.includes('Milk / dairy'), by('gluten').best?.adjustedFor?.join(','));
  check('never-eaten peanut: too few meals', by('peanut').verdict === 'too-few' && by('peanut').nExposed === 0);
  const early = trainModel(planted.eats.slice(0, 20), planted.reactions.slice(0, 2), [], ['milk']);
  check('not ready: check says so', early.checks[0]?.verdict === 'not-ready');
  const none = trainModel(planted.eats, planted.reactions);
  check('no named groups: no checks', none.checks.length === 0);
  // a user with no trigger at all who names one food: corn eaten every day, symptoms random
  const r = mulberry(5);
  const eats: EatEvent[] = [], reactions: ReactionEvent[] = [];
  for (let d = 0; d < 60; d++) for (const h of [8, 13, 19]) {
    eats.push({ barcode: 'x', productName: 'm', timestamp: t0 + d * DAY + h * HOUR, portionGrams: 100,
      exposures: r() < 0.5 ? { corn: 20, gluten: 10 } : { gluten: 30 } });
    if (r() < 0.08) reactions.push({ timestamp: t0 + d * DAY + (h + 2) * HOUR, symptom: 'bloating', severity: 1 });
  }
  const mc = trainModel(eats, reactions, [], ['corn']);
  check('named food with no effect, 60 days: "no sign" or "not clear", never supported',
    mc.checks[0].verdict === 'unlikely' || mc.checks[0].verdict === 'unclear', mc.checks[0].verdict);
}

// ---------- allergies at scan time ----------
{
  const list: KnownAllergy[] = [
    { id: 'peanut', group: 'peanut', kind: 'diagnosed' },
    { id: 'milk', group: 'milk', kind: 'suspected' },
    { id: 'text:kiwi', text: 'kiwi', kind: 'diagnosed' },
  ];
  const prod = (groups: Record<string, number>, extra: Partial<Product> = {}): Product => ({ ...mkProduct(groups), ...extra });
  const red = checkProductAllergies(prod({ peanut: 20, gluten: 30 }), 100, list);
  check('diagnosed allergy in product → red', red.level === 'red' && red.hits[0].allergy.id === 'peanut', red.level);
  const trace = checkProductAllergies(prod({ gluten: 30 }, { traceTags: ['en:peanuts'] }), 100, list);
  check('diagnosed allergy as "may contain" → amber', trace.level === 'amber' && trace.hits[0].how === 'may-contain', trace.level);
  const susp = checkProductAllergies(prod({ milk: 10 }), 100, list);
  check('suspected sensitivity in product → amber', susp.level === 'amber' && susp.hits[0].grams === 10, susp.level);
  const clean = checkProductAllergies(prod({ gluten: 30, corn: 5 }), 100, list);
  check('none found → green', clean.level === 'green' && clean.hits.length === 0);
  const nodata = checkProductAllergies({ ...prod({}), ingredients: [] }, 100, list);
  check('no ingredient list → gray, never green', nodata.level === 'gray');
  const kiwi = checkProductAllergies(prod({ gluten: 10 }, { ingredientsText: 'sugar, kiwi puree, pectin' }), 100,
    list);
  check('free-text allergy matched in label text', kiwi.level === 'red', kiwi.level);
  const withMay = prod({ gluten: 10 }, { ingredientsText: 'oats, sugar. May contain peanuts and tree nuts.' });
  check('label "may contain" statement read as traces', traceGroups(withMay).includes('peanut') && traceGroups(withMay).includes('tree_nut'),
    traceGroups(withMay).join(','));
  check('typed "lactose" maps to lactose, not all dairy', fromFreeText('lactose', 'suspected').map(a => a.group).join() === 'lactose');
  check('typed "garlic" maps to garlic only', fromFreeText('garlic', 'suspected').map(a => a.group).join() === 'garlic');
  check('typed "milk" maps to dairy and lactose', fromFreeText('milk', 'suspected').map(a => a.group).sort().join() === 'lactose,milk');
  check('typed unknown food kept as text', fromFreeText('Kiwi', 'diagnosed')[0]?.text === 'Kiwi');
  check('stored allergies validated', parseAllergies([{ id: 'milk', group: 'milk', kind: 'suspected' }, { id: 'x', kind: 'bogus' }, 7]).length === 1);
}
// ---------- one scan banner for allergies and log links ----------
{
  const peanutOnly: KnownAllergy[] = [{ id: 'peanut', group: 'peanut', kind: 'diagnosed' }];
  const yogurt = mkProduct({ milk: 176, sugar: 10 });
  const risk = scoreProduct(model, yogurt, 100);
  const s = scanSummary(checkProductAllergies(yogurt, 100, peanutOnly), risk)!;
  check('no listed allergy but a log-linked trigger → amber, not green', s.level === 'amber', s.level);
  check('banner names the log link', s.title === 'Contains a food linked to your symptoms', s.title);
  check('banner lists the trigger and amount', s.lines.some(l => /milk \/ dairy \(about 176 g\).*linked to your symptoms/.test(l)), s.lines.join(' | '));
  const none = scanSummary(null, risk);
  check('log-linked trigger shows a banner even with no allergies listed', none?.level === 'amber', none?.level);
  const peanutBar = mkProduct({ peanut: 20, milk: 30 });
  const both = scanSummary(checkProductAllergies(peanutBar, 100, peanutOnly), scoreProduct(model, peanutBar, 100))!;
  check('diagnosed allergy outranks a log link → red', both.level === 'red' && both.title === 'Contains peanut', both.title);
  check('red banner still lists the log link', both.lines.some(l => /linked to your symptoms in your logs/.test(l)), both.lines.join(' | '));
  const crackers = mkProduct({ gluten: 40, corn: 5 });
  const clean = scanSummary(checkProductAllergies(crackers, 100, peanutOnly), scoreProduct(model, crackers, 100))!;
  check('green only with no listed allergy and no log link', clean.level === 'green', clean.level);
  check('green says it has none of the log-linked foods', /none of the foods your logs link/.test(clean.body ?? ''), clean.body);
  check('nothing listed and nothing linked → no banner', scanSummary(null, scoreProduct(model, crackers, 100)) === null);
  const bare = { ...mkProduct({}), ingredients: [] };
  check('no ingredient list and no link → gray', scanSummary(checkProductAllergies(bare, 100, peanutOnly), scoreProduct(model, bare, 100))?.level === 'gray');
}
{
  const r = parseIngredientText('oats, sugar. May contain peanuts. Contains: milk.');
  check('"Contains:" after a trace warning still read', r.declared.includes('milk') && !!r.mayContain && !/milk/.test(r.mayContain), JSON.stringify(r.declared));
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

// ---------- a found trigger in small amounts doesn't land on its companion ----------
// Egg reacts at every dose, most at large ones, so the engine may find it "in
// larger amounts". The mayonnaise carries a little egg and the only lemon.
// The sandwiches' symptoms must not then be pinned on the lemon.
{
  const mayoMenus: [Record<string, number>, number][] = [
    [{ egg: 60 }, 0.8], [{ egg: 45, gluten: 30 }, 0.8], [{ egg: 3, citrus: 0.2, gluten: 30 }, 0.45],
    [{ gluten: 40 }, 0], [{ corn: 25 }, 0], [{ soy: 8, corn: 10 }, 0], [{ milk: 10, gluten: 20 }, 0], [{ corn: 30, soy: 3 }, 0],
  ];
  let eggFound = 0, citrus = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const r = mulberry(seed);
    const eats: EatEvent[] = [], reactions: ReactionEvent[] = [];
    for (let d = 0; d < 60; d++) for (const h of [8, 13, 19]) {
      const [meal, p] = mayoMenus[Math.floor(r() * mayoMenus.length)];
      const ts = t0 + d * DAY + h * HOUR;
      eats.push({ barcode: 'x', productName: 'm', timestamp: ts, portionGrams: 100, exposures: meal });
      if (r() < p) reactions.push({ timestamp: ts + (1 + r() * 3) * HOUR, symptom: 'bloating', severity: 2 });
      else if (r() < 0.03) reactions.push({ timestamp: ts + r() * 5 * HOUR, symptom: 'bloating', severity: 1 });
    }
    const m = trainModel(eats, reactions);
    if (m.suspects.some(s => s.groups[0] === 'egg')) eggFound++;
    if (m.suspects.some(s => s.groups.includes('citrus'))) citrus++;
  }
  check('egg found in small-dose companion setup', eggFound >= 19, `${eggFound}/20`);
  check('lemon in the egg mayonnaise never flagged', citrus === 0, `${citrus}/20`);
}


// ── More of it, more often ──
{
  const up = trendZ([{ meals: 30, followed: 3 }, { meals: 30, followed: 9 }, { meals: 30, followed: 18 }]);
  const flat = trendZ([{ meals: 30, followed: 9 }, { meals: 30, followed: 9 }, { meals: 30, followed: 9 }]);
  const down = trendZ([{ meals: 30, followed: 18 }, { meals: 30, followed: 9 }, { meals: 30, followed: 3 }]);
  check('trend test rises with dose, flat and falling do not', up > 3 && Math.abs(flat) < 1e-9 && down < -3, `${up.toFixed(2)} ${flat} ${down.toFixed(2)}`);
}

// ── Guided tests ──
{
  // Information is zero when the outcome can't differ, and grows with meals.
  check('eat test gains nothing when chances match', Math.abs(eatGain(0.5, 0.3, 0.3, 5)) < 1e-9);
  const g3 = eatGain(0.5, 0.8, 0.1, 3), g8 = eatGain(0.5, 0.8, 0.1, 8);
  check('more test meals settle more', g8 > g3 && g8 <= 1 + 1e-9, `${g3.toFixed(2)} -> ${g8.toFixed(2)}`);
  check('skip test gains when counts differ', skipGain(0.5, 6, 1) > 0.5);
  // Two unsure foods: a meal containing only food A says nothing about B.
  const risk: number[] = [], patA: string[] = [], patAB: string[] = [];
  for (const a of [0, 1]) for (const b of [0, 1]) for (let i = 0; i < 50; i++) {
    risk.push(a ? 0.7 : 0.05); patA.push(`${a}`); patAB.push(`${a}${b}`);
  }
  const gA = mealGain(risk, patA, 5), gAB = mealGain(risk, patAB, 5);
  check('meal gain counts only foods that change the outcome', Math.abs(gA - gAB) < 1e-9 && gA > 0.5, `${gA.toFixed(2)}`);

  const test: GuidedTest = { id: 'eat:gi:x', kind: 'eat', symptomClass: 'gi', group: 'x', label: 'x', chance: 0.5,
    tests: ['x'], testLabels: ['x'], meals: 3, foodName: 'Gum', gain: 0.5, ifInvolved: 0.8, ifNot: 0.1 };
  const e = (h: number, name: string): EatEvent => ({ barcode: name, productName: name, timestamp: t0 + h * HOUR, portionGrams: 10, exposures: { x: 1 } });
  const prog = testProgress(test, t0, [e(1, 'Gum'), e(1.5, 'Gum'), e(5, 'Gum'), e(5.5, 'Toast'), e(10, 'Gum'), e(20, 'Gum')], t0 + DAY);
  check('test meals count only alone and spaced out', prog.done === 3 && prog.slips === 1 && prog.finished, JSON.stringify(prog));
  const skip: GuidedTest = { ...test, id: 'skip:gi:x', kind: 'skip', meals: undefined, days: 14 };
  const sp = testProgress(skip, t0, [e(30, 'Toast')], t0 + 5 * DAY + HOUR);
  check('skip test counts days and slips', sp.done === 5 && sp.slips === 1 && !sp.finished, JSON.stringify(sp));
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
