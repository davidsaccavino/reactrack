// Unit tests for everyday serving amounts and the amount where symptoms start.
// Run: npx tsx test/servings.test.ts
import { everyday, servingUnit, thirdsLabels, servingWords, count, stepWords, doseNote, type ServingUnit } from '../src/lib/servings';
import { doseShape } from '../src/lib/stats';
import { findThreshold, type DosePoint } from '../src/lib/threshold';
import type { EatEvent } from '../src/types';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

// everyday amounts
const egg = servingUnit(['egg'], 50, [])!;
check('1 egg', everyday(50, egg) === '1 egg', everyday(50, egg));
check('2 eggs', everyday(95, egg) === '2 eggs', everyday(95, egg));
check('half an egg', everyday(26, egg) === '½ egg', everyday(26, egg));
const milkSmall = servingUnit(['milk'], 40, [])!;
check('small milk in tablespoons', everyday(40, milkSmall) === '2½ tablespoons of milk', everyday(40, milkSmall));
const milkBig = servingUnit(['milk'], 245, [])!;
check('a cup of milk', everyday(245, milkBig) === '1 cup of milk', everyday(245, milkBig));
const eats = [
  { productName: 'Nacho Chips', exposures: { msg: 0.3 } },
  { productName: 'Nacho Chips', exposures: { msg: 0.32 } },
  { productName: 'Ramen', exposures: { msg: 0.9 } },
] as unknown as EatEvent[];
const msg = servingUnit(['msg'], 0.3, eats)!;
check('no everyday measure: the product eaten most', msg.fromProduct === true && msg.grams === 0.32 && everyday(0.64, msg) === '2 servings of Nacho Chips', everyday(0.64, msg));
const mayo = [{ productName: 'Mayo', exposures: { egg: 3 } }, { productName: 'Mayo', exposures: { egg: 3 } }] as unknown as EatEvent[];
check('tiny egg amounts in servings of the product', everyday(3, servingUnit(['egg'], 3, mayo)!) === '1 serving of Mayo');
check('under a quarter', count(1, egg) === 'Under ¼');
const t = thirdsLabels([25, 50], egg);
check('thirds labels', t.labels.join('|') === 'Up to ½|½ to 1|Over 1' && t.caption === 'Amount per meal, in eggs', t.labels.join('|'));

// amount bar labels never read as the same range twice
const pack: ServingUnit = { one: 'serving of Ramen', many: 'servings of Ramen', grams: 1, fromProduct: true };
const L = (c0: number, c1: number) => thirdsLabels([c0, c1], pack).labels.join('|');
check('both cuts round to 1, low under it and middle at it', L(0.9, 1) === 'Less than 1|About 1|More than 1', L(0.9, 1));
check('both cuts round to 1, both above it: decimals', L(1.05, 1.2) === 'Up to 1.1|1.1 to 1.2|Over 1.2', L(1.05, 1.2));
check('both cuts round to 1, both below it: decimals', L(0.9, 0.95) === 'Up to 0.9|0.9 to 0.95|Over 0.95', L(0.9, 0.95));
check('cuts that straddle a step', L(0.6, 1.2) === 'Up to ½|½ to 1|Over 1', L(0.6, 1.2));
check('Under ¼ then a larger cut', L(0.1, 0.5) === 'Under ¼|¼ to ½|Over ½', L(0.1, 0.5));
check('Under ¼ then ¼: no "¼ to ¼"', L(0.1, 0.25) === 'Up to 0.1|0.1 to 0.25|Over 0.25', L(0.1, 0.25));
check('both under ¼', L(0.05, 0.12) === 'Up to 0.05|0.05 to 0.12|Over 0.12', L(0.05, 0.12));
check('large amounts that round alike', L(30, 30.4) === 'Up to 30|30 to 30.4|Over 30.4', L(30, 30.4));
{
  let bad = '';
  let z = 11;
  const r = () => ((z = (z * 16807) % 2147483647) / 2147483647);
  for (let n = 0; n < 5000 && !bad; n++) {
    const c0 = Math.exp(r() * 7 - 4), c1 = c0 * (1 + r() * (r() < 0.5 ? 0.3 : 3)) + 1e-6;
    const [lo, mid, hi] = thirdsLabels([c0, c1], pack).labels;
    const m = /^(.+) to (.+)$/.exec(mid);
    if (new Set([lo, mid, hi]).size < 3 || /Under/.test(mid + hi) || (m && m[1] === m[2]) || /^About/.test(mid) && !/^Less than/.test(lo)) bad = `${c0} ${c1}: ${lo}|${mid}|${hi}`;
  }
  check('labels distinct for any cuts', !bad, bad);
}

// threshold card words never match on both sides
const sw = (a: number, b: number) => { const w = stepWords(a, b, egg); return `${w.below}|${w.above}|${w.head}`; };
check('threshold sides that round apart', sw(26, 50) === 'up to ½ egg|from 1 egg|about 1 egg', sw(26, 50));
check('threshold sides that round alike, straddling 1', sw(45, 55) === 'under 1 egg|from 1 egg|about 1 egg', sw(45, 55));
check('threshold sides that round alike, both over 1', sw(52, 60) === 'up to 1 egg|from 1.2 eggs|about 1.2 eggs', sw(52, 60));

// the line under the bars
const st = (pairs: [number, number][]) => pairs.map(([meals, followed]) => ({ meals, followed }));
check('climbing bars: rising', doseShape(st([[30, 3], [30, 9], [30, 18]]), 1.645) === 'rising');
check('middle dips, top jumps: top only', doseShape(st([[17, 7], [12, 4], [12, 11]]), 1.645) === 'top', String(doseShape(st([[17, 7], [12, 4], [12, 11]]), 1.645)));
check('flat bars: nothing', doseShape(st([[30, 9], [30, 9], [30, 9]]), 1.645) === undefined);
check('falling bars: nothing', doseShape(st([[30, 18], [30, 9], [30, 3]]), 1.645) === undefined);
check('middle highest: nothing', doseShape(st([[30, 3], [30, 20], [30, 12]]), 1.645) === undefined, String(doseShape(st([[30, 3], [30, 20], [30, 12]]), 1.645)));
check('rising note', doseNote({ rising: true }) === 'More of it, more often: a sign the link is real.');
check('top-only note names the top bar', doseNote({ rising: false, topOnly: true }, 'More than 1') === 'Symptoms were clearly more common only after the largest amounts (more than 1). The two smaller amounts show no clear difference.', doseNote({ rising: false, topOnly: true }, 'More than 1'));
check('plain note otherwise', doseNote({ rising: false }) === 'How often symptoms followed smaller and larger amounts.');

// package serving words
check('cup kept', servingWords('1 cup (240 ml)') === '1 cup');
check('cookies kept', servingWords('2 cookies (30g)') === '2 cookies');
check('weight only dropped', servingWords('28 g') === undefined && servingWords('30g (1 oz)') === undefined);

// threshold: a planted step at 3 g
let s = 7;
const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
const amounts = [0.5, 1, 1.5, 2, 2.5, 4, 6, 10, 25, 50];
const pts: DosePoint[] = [];
for (let i = 0; i < 160; i++) {
  const a = amounts[i % amounts.length];
  pts.push({ amount: a, followed: rnd() < (a >= 3 ? 0.5 : 0.03) });
}
const th = findThreshold(pts, 0.03);
check('finds a planted step', !!th && th.upTo === 2.5 && th.from === 4, JSON.stringify(th));
check('range holds it', !!th && th.lo <= 4 && th.hi >= 2.5);
// no step: same chance at every amount
const flat: DosePoint[] = pts.map((p, i) => ({ amount: p.amount, followed: (i * 7) % 10 < 3 }));
check('no step when the chance is flat', findThreshold(flat, 0.3) === undefined);
// rising from the smallest amounts: no amount to stay under
const early: DosePoint[] = pts.map(p => ({ amount: p.amount, followed: rnd() < (p.amount >= 25 ? 0.95 : 0.5) }));
check('no threshold when small amounts matter too', findThreshold(early, 0.03) === undefined);
check('too few meals', findThreshold(pts.slice(0, 8), 0.03) === undefined);

if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
console.log('\nALL TESTS PASSED');
