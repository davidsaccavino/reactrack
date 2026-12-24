// Ingredient amount estimates.
// Run: npx tsx test/estimate.test.ts
//
// The first case is a rice bowl scanned in December 2026 whose list showed
// Open Food Facts' halving estimates as is (rice 51.6%, crushed tomatoes
// 24.2%, citric acid 12.1% = 62 g of a 510 g portion). The first eleven
// ingredients, the nutrition line and the portion are from that screen; the
// rest of the 32 are filled in with typical names, since the screen cut off.
import { lookupProduct, productFromManualEntry, parseIngredientText } from '../src/lib/off';
import { estimateMassFractions, estimateTree, classRule, composition } from '../src/lib/massEstimate';
import { fmtNutrient, fmtShare } from '../src/lib/format';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const pct = (f: number) => `${(f * 100).toFixed(2)}%`;

// ---------- the rice bowl from Open Food Facts ----------
{
  const names = [
    'Rice', 'Crushed Tomatoes', 'Citric Acid', 'Cheddar Cheese', 'Rice Flour', 'Black Beans', 'Green Tomato',
    'Corn', 'Cauliflower', 'Yellow Corn Flour', 'Xanthan Gum', 'Salt',
    'Onion', 'Water', 'Canola Oil', 'Garlic', 'Jalapeno Peppers', 'Cilantro', 'Cumin', 'Chili Powder',
    'Lime Juice', 'Sugar', 'Spices', 'Paprika', 'Natural Flavor', 'Yeast Extract', 'Garlic Powder',
    'Onion Powder', 'Annatto', 'Lactic Acid', 'Cheese Cultures', 'Enzymes',
  ];
  // Open Food Facts' estimator without stated percentages: halving down the
  // list, with min/max from the order alone.
  let rest = 100;
  const ingredients = names.map((text, i) => {
    const est = i === names.length - 1 ? rest : rest / 2 + (i === 0 ? 1.6 : 0);
    rest -= est;
    return { id: `en:${text.toLowerCase().replace(/\s+/g, '-')}`, text, percent_estimate: est, percent_min: i === 0 ? 100 / names.length : 0, percent_max: 100 / (i + 1) };
  });
  const nutriments = {
    'energy-kcal_100g': 129.411764705882, fat_100g: 5.49019607843137, carbohydrates_100g: 14.9019607843137,
    sugars_100g: 2.35294117647059, fiber_100g: 2.35294117647059, proteins_100g: 5.49019607843137, salt_100g: 0.774509803921569,
  };
  (globalThis as any).fetch = async () => ({
    status: 200, ok: true,
    json: async () => ({ status: 1, product: { code: '1', product_name: 'Rice bowl', serving_quantity: 510, ingredients, nutriments } }),
  });
  const p = (await lookupProduct('1'))!;
  const by = Object.fromEntries(p.ingredients.map(i => [i.text, i.massFrac]));
  const portion = p.servingGrams!;
  const sum = p.ingredients.reduce((a, i) => a + i.massFrac, 0);
  check('rice bowl: shares add up to the whole portion', Math.abs(sum * portion - portion) < 0.01, `${(sum * portion).toFixed(2)} g of ${portion} g`);
  check('rice bowl: citric acid at most 2%', by['Citric Acid'] <= 0.02, `${pct(by['Citric Acid'])} = ${(by['Citric Acid'] * portion).toFixed(1)} g`);
  check('rice bowl: xanthan gum at most 1.2%', by['Xanthan Gum'] <= 0.012, pct(by['Xanthan Gum']));
  check('rice bowl: salt no more than the panel\'s salt', by['Salt'] <= 0.00775 / 0.98 + 1e-9, pct(by['Salt']));
  check('rice bowl: rice flour within the carbohydrate', by['Rice Flour'] <= 0.149 / 0.55 + 1e-9, pct(by['Rice Flour']));
  check('rice bowl: oil within the fat', by['Canola Oil'] <= 0.0549 / 0.95 + 1e-9, pct(by['Canola Oil']));
  check('rice bowl: sugar within the sugars', by['Sugar'] <= 0.0235 / 0.95 + 1e-9, pct(by['Sugar']));
  check('rice bowl: cheddar is not capped by the citric acid before it', by['Cheddar Cheese'] > 0.04, pct(by['Cheddar Cheese']));
  check('rice bowl: foods do not keep halving down the list', by['Cheddar Cheese'] / by['Crushed Tomatoes'] > 0.55 && by['Rice Flour'] / by['Cheddar Cheese'] > 0.6 && by['Cauliflower'] > 0.01,
    `${pct(by['Rice'])}, ${pct(by['Crushed Tomatoes'])}, ${pct(by['Cheddar Cheese'])}, ${pct(by['Rice Flour'])}, cauliflower ${pct(by['Cauliflower'])}`);
  const foods = p.ingredients.filter(i => !classRule(i.text));
  check('rice bowl: foods keep the label order', foods.every((f, i) => i === 0 || f.massFrac <= foods[i - 1].massFrac + 1e-9),
    foods.map(f => `${f.text} ${pct(f.massFrac)}`).join(', '));
  const small = p.ingredients.filter(i => classRule(i.text));
  check('rice bowl: every additive and seasoning under 3%', small.every(i => i.massFrac <= 0.03), small.map(i => `${i.text} ${pct(i.massFrac)}`).join(', '));
  check('rice bowl: the halving estimate is kept for reference only', p.ingredients[2].percentEstimate! > 10);
  check('rice bowl: nutriments stored as numbers', p.nutriments.salt100g === nutriments.salt_100g);
}

// ---------- level by level: a sub-ingredient is ranked within its parent ----------
{
  const p = productFromManualEntry('2', 'x', 'Rice, crushed tomatoes (tomatoes, tomato juice, citric acid), cheddar cheese (pasteurized milk, cheese culture, salt, enzymes, annatto), black beans');
  const by = Object.fromEntries(p.ingredients.map(i => [i.text, i.massFrac]));
  check('compound: citric acid is a small part of the tomatoes', by['citric acid'] < 0.01, pct(by['citric acid']));
  check('compound: cheddar bigger than the citric acid in the tomatoes', by['pasteurized milk'] > by['citric acid'] * 5);
  check('compound: salt in the cheese is a small part of the cheese', by['salt'] < 0.01, pct(by['salt']));
  const sum = p.ingredients.reduce((a, i) => a + i.massFrac, 0);
  check('compound: shares sum to 1', Math.abs(sum - 1) < 1e-9, sum.toFixed(6));
}

// ---------- stated percentages ----------
{
  const p = productFromManualEntry('3', 'x', 'Water, tomatoes (45%), onion, olive oil, salt, basil');
  const t = p.ingredients.find(i => i.text.startsWith('tomatoes'))!;
  check('label percentage taken as given', Math.abs(t.massFrac - 0.45) < 1e-6 && t.estimateSource === 'label', pct(t.massFrac));
  const w = p.ingredients.find(i => i.text === 'Water')!;
  check('items before a stated one keep the order', w.massFrac >= 0.45 - 1e-9, pct(w.massFrac));
}

// ---------- "contains 2% or less of" ----------
{
  const r = parseIngredientText('enriched flour, water, sugar, contains 2% or less of: dried cranberries, salt, yeast');
  check('2% tail marked', r.nodes.slice(3).every(n => n.maxPct === 2) && r.nodes.slice(0, 3).every(n => n.maxPct == null),
    r.nodes.map(n => `${n.text}:${n.maxPct ?? '-'}`).join(' '));
  const p = productFromManualEntry('4', 'x', 'enriched flour, water, sugar, contains 2% or less of: dried cranberries, salt, yeast');
  const c = p.ingredients.find(i => i.text === 'dried cranberries')!;
  check('2% tail capped at 2%', c.massFrac <= 0.02 + 1e-9, pct(c.massFrac));
  const p1 = productFromManualEntry('5', 'x', 'milk, sugar, less than 1% of: vanilla bean, salt');
  check('less than 1% tail capped at 1%', p1.ingredients.find(i => i.text === 'vanilla bean')!.massFrac <= 0.01 + 1e-9);
}

// ---------- classes ----------
{
  check('class: citric acid', classRule('Citric Acid')?.name === 'acid');
  check('class: xanthan gum', classRule('xanthan gum')?.name === 'gum');
  check('class: gum base is not a thickener', classRule('gum base') === undefined);
  check('class: E330 by number', classRule('E 330') !== undefined);
  check('class: sorbitol (E420) is not capped like an additive', classRule('E420') === undefined && classRule('sorbitol') === undefined);
  check('class: isomalt (E953) is not a high-intensity sweetener', classRule('E953') === undefined);
  check('class: sucralose capped', classRule('sucralose')?.name === 'sweetener');
  check('class: bell peppers are a food', classRule('red bell peppers') === undefined && classRule('jalapeno peppers') === undefined);
  check('class: black pepper is a spice', classRule('black pepper')?.name === 'spice');
  check('class: natural flavor', classRule('natural flavors')?.name === 'flavouring');
  check('composition: sea salt', composition('sea salt')?.nutrient === 'salt100g');
  check('composition: canola oil', composition('expeller pressed canola oil')?.nutrient === 'fat100g');
  check('composition: peanuts (oil roasted) are not an oil', composition('peanuts (oil roasted)') === undefined);
  check('composition: apple butter is not a fat', composition('apple butter') === undefined);
  check('composition: almond flour is not a starch', composition('almond flour') === undefined);
  check('composition: sugar snap peas are not sugar', composition('sugar snap peas') === undefined);
  check('composition: tortillas are not flour', composition('flour tortillas') === undefined);
}

// ---------- small lists and mixtures ----------
{
  const soda = estimateMassFractions(['carbonated water', 'citric acid', 'natural flavors', 'potassium citrate', 'aspartame', 'acesulfame potassium']);
  check('diet soda: water about 99%', soda.fracs[0] > 0.98, pct(soda.fracs[0]));
  const taco = estimateMassFractions(['chili pepper', 'salt', 'maltodextrin', 'onion powder', 'garlic powder', 'cumin', 'monosodium glutamate', 'paprika', 'natural flavor'],
    { salt100g: 25, carbs100g: 55 });
  check('spice blend: spices are main components', taco.fracs[0] > 0.2 && taco.fracs[3] > 0.03, taco.fracs.map(pct).join(', '));
  check('spice blend: salt from the panel', taco.fracs[1] <= 0.256 && taco.fracs[1] > 0.1, pct(taco.fracs[1]));
  const salt = estimateMassFractions(['salt']);
  check('one ingredient is the whole product', salt.fracs[0] === 1);
  const allSmall = estimateMassFractions(['salt', 'citric acid', 'xanthan gum']);
  const s = allSmall.fracs.reduce((a, b) => a + b, 0);
  check('all-additive list still sums to 1', Math.abs(s - 1) < 1e-9, allSmall.fracs.map(pct).join(', '));
  const cookie = estimateMassFractions(['sugar', 'enriched flour', 'palm oil', 'cocoa', 'honey', 'salt'], { sugars100g: 35, fat100g: 20, carbs100g: 70, salt100g: 0.5 });
  check('sugar and honey together within the sugars', cookie.fracs[0] * 0.95 + cookie.fracs[4] * 0.75 <= 0.35 + 1e-6, `${pct(cookie.fracs[0])} + ${pct(cookie.fracs[4])}`);
  check('panel bounds sum to 1', Math.abs(cookie.fracs.reduce((a, b) => a + b, 0) - 1) < 1e-6);
}

// ---------- the tree map covers every node ----------
{
  const r = parseIngredientText('a, b (c, d), e');
  const est = estimateTree(r.nodes);
  check('tree: every node estimated', est.size === 5);
  check('tree: children sum to parent', Math.abs(est.get(r.nodes[1].children[0])!.frac + est.get(r.nodes[1].children[1])!.frac - est.get(r.nodes[1])!.frac) < 1e-12);
}

// ---------- display rounding ----------
{
  check('kcal whole', fmtNutrient(129.411764705882, 'kcal') === '129 kcal', fmtNutrient(129.411764705882, 'kcal'));
  check('grams to 0.1', fmtNutrient(5.49019607843137, 'g') === '5.5 g' && fmtNutrient(14.9019607843137, 'g') === '14.9 g');
  check('small grams to 0.01', fmtNutrient(0.774509803921569, 'g') === '0.77 g', fmtNutrient(0.774509803921569, 'g'));
  check('whole grams lose the .0', fmtNutrient(2, 'g') === '2 g');
  check('zero and trace', fmtNutrient(0, 'g') === '0 g' && fmtNutrient(0.004, 'g') === '<0.01 g');
  check('share: tiny is not 0.0%', fmtShare(0.0004) === '<0.1%' && fmtShare(0.516) === '52%' && fmtShare(0.012) === '1.2%', `${fmtShare(0.0004)} ${fmtShare(0.516)} ${fmtShare(0.012)}`);
}

if (failures) { console.log(`\n${failures} estimate check(s) failed`); process.exit(1); }
console.log('\nAll estimate checks passed.');
