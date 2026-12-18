// Unit tests for everyday serving amounts and the amount where symptoms start.
// Run: npx tsx test/servings.test.ts
import { everyday, servingUnit, thirdsLabels, servingWords, count } from '../src/lib/servings';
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
