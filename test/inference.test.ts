// Synthetic-data validation of the inference engine.
// Run: npx tsx test/inference.test.ts
import { trainModel, scoreProduct, buildDataset } from '../src/lib/inference';
import { estimateMassFractions } from '../src/lib/massEstimate';
import { groupsForIngredient } from '../src/lib/triggers';
import type { EatEvent, ReactionEvent, Product } from '../src/types';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

// deterministic RNG
let seed = 42;
const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;

// ---------- scenario: user reacts to MILK; gluten/soy/corn are innocent ----------
const HOUR = 3600_000;
const t0 = Date.parse('2026-06-01T08:00:00');
const eats: EatEvent[] = [];
const reactions: ReactionEvent[] = [];

const menus: Record<string, number>[] = [
  { milk: 12, gluten: 30 },          // cereal with milk
  { gluten: 40, soy: 2 },            // bread
  { corn: 25 },                      // chips
  { milk: 20 },                      // yogurt
  { soy: 8, gluten: 15, corn: 10 },  // snack mix
  { gluten: 35, corn: 5 },           // crackers
  { milk: 8, cocoa: 5, gluten: 10 }, // chocolate cookie
  { corn: 30, soy: 3 },              // tortilla
];

for (let day = 0; day < 30; day++) {
  const meal = menus[Math.floor(rand() * menus.length)];
  const ts = t0 + day * 24 * HOUR + (10 + rand() * 8) * HOUR; // spaced >12h apart
  eats.push({
    barcode: 'x', productName: 'meal', timestamp: ts,
    portionGrams: 100, exposures: meal,
  });
  const milk = meal.milk ?? 0;
  if (milk > 5 && rand() < 0.85) {
    reactions.push({ timestamp: ts + (2 + rand() * 4) * HOUR, symptom: 'bloating', severity: 2 });
  } else if (rand() < 0.06) { // background noise
    reactions.push({ timestamp: ts + (1 + rand() * 6) * HOUR, symptom: 'headache', severity: 1 });
  }
}

// dataset labeling sanity
const data = buildDataset(eats, reactions);
const milkEvents = data.filter(d => (d.eat.exposures.milk ?? 0) > 5);
const labeledMilk = milkEvents.filter(d => d.label === 1).length / milkEvents.length;
check('attribution links milk meals to reactions', labeledMilk > 0.6, `${(labeledMilk * 100).toFixed(0)}% labeled`);

const model = trainModel(eats, reactions);
check('model ready with 30 events', model.ready);

const milkStat = model.groupStats.find(s => s.group === 'milk')!;
const cornStat = model.groupStats.find(s => s.group === 'corn')!;
const glutenStat = model.groupStats.find(s => s.group === 'gluten')!;
check('milk flagged high', milkStat.suspicion === 'high',
  `RR=${milkStat.relativeRisk.toFixed(1)}, CI ${(milkStat.ciLow * 100).toFixed(0)}-${(milkStat.ciHigh * 100).toFixed(0)}%`);
check('corn not flagged', cornStat.suspicion !== 'high' && cornStat.suspicion !== 'possible',
  `suspicion=${cornStat.suspicion}, RR=${cornStat.relativeRisk.toFixed(1)}`);
check('gluten not flagged high', glutenStat.suspicion !== 'high',
  `suspicion=${glutenStat.suspicion}, RR=${glutenStat.relativeRisk.toFixed(1)} (co-occurs with milk)`);
check('milk has largest LR weight', milkStat.lrWeight === Math.max(...model.groupStats.map(s => s.lrWeight)),
  `w_milk=${milkStat.lrWeight.toFixed(2)}`);

// ---------- scan-time scoring ----------
const mkProduct = (groups: Record<string, number>): Product => ({
  barcode: 'p', name: 'test', allergenTags: [], nutriments: {}, fetchedAt: 0, source: 'manual',
  ingredients: Object.entries(groups).map(([grp, frac], i) => ({
    id: grp, text: grp, rank: i, massFrac: frac, groups: [grp], estimateSource: 'rank-model' as const,
  })),
});

const milkProd = scoreProduct(model, mkProduct({ milk: 0.15, gluten: 0.5 }), 100);
const safeProd = scoreProduct(model, mkProduct({ corn: 0.6, soy: 0.05 }), 100);
check('milk product flagged', milkProd.verdict === 'high' || milkProd.verdict === 'caution',
  `verdict=${milkProd.verdict}, p=${milkProd.probability?.toFixed(2)}`);
check('milk-free product low risk', safeProd.verdict === 'low',
  `verdict=${safeProd.verdict}, p=${safeProd.probability?.toFixed(2)}`);
check('milk top contributor', milkProd.contributors[0]?.group === 'milk');

// ---------- cold start gating ----------
const empty = trainModel(eats.slice(0, 4), reactions.slice(0, 1));
check('small data → not ready', !empty.ready);
const gated = scoreProduct(empty, mkProduct({ milk: 0.2 }), 100);
check('not-ready model refuses verdict', gated.status === 'insufficient-data');

// ---------- mass estimation ----------
const { fracs } = estimateMassFractions(
  ['wheat flour', 'sugar', 'palm oil', 'cocoa powder', 'salt', 'baking soda', 'natural flavor']);
const sum = fracs.reduce((a, b) => a + b, 0);
check('fractions sum to 1', Math.abs(sum - 1) < 1e-6, `sum=${sum.toFixed(4)}`);
check('monotonic non-increasing', fracs.every((f, i) => i === 0 || f <= fracs[i - 1] + 1e-9),
  fracs.map(f => (f * 100).toFixed(1)).join(', '));
const saltIdx = 4;
check('salt anchored ~1.2%', fracs[saltIdx] > 0.005 && fracs[saltIdx] < 0.03,
  `salt=${(fracs[saltIdx] * 100).toFixed(2)}%`);
check('flour dominates', fracs[0] > 0.25, `flour=${(fracs[0] * 100).toFixed(1)}%`);

// ---------- trigger mapping ----------
check('taxonomy id maps', groupsForIngredient('en:whole-milk', 'whole milk').includes('milk'));
check('free text maps', groupsForIngredient('', 'high-fructose corn syrup').includes('fructose'));
check('E-number maps', groupsForIngredient('', 'e621').includes('msg'));
check('no false milk on coconut milk-free', !groupsForIngredient('', 'rice').includes('milk'));

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
