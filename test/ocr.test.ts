// Validation of the OCR label-text parser against realistic (messy)
// recognized text. Run: npx tsx test/ocr.test.ts
import { parseLabelText } from '../src/lib/ocr';
import { productFromManualEntry } from '../src/lib/off';
import { groupsForIngredient } from '../src/lib/triggers';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

// ---------- typical US cereal box, ALL CAPS, wrapped lines ----------
{
  const raw = `NET WT 12 OZ (340g)
INGREDIENTS: WHOLE GRAIN OATS, SUGAR, CANOLA
OIL, HONEY, SALT, NATURAL FLAVOR.
CONTAINS: MILK, SOY.
DISTRIBUTED BY ACME FOODS INC.`;
  const p = parseLabelText(raw);
  check('US label: ingredient list extracted',
    p.ingredients.startsWith('whole grain oats, sugar, canola oil, honey, salt, natural flavor'),
    p.ingredients);
  check('US label: line-wrapped "CANOLA OIL" rejoined', p.ingredients.includes('canola oil'));
  check('US label: Contains statement captured',
    p.contains.length === 2 && p.contains.includes('milk') && p.contains.includes('soy'),
    p.contains.join('/'));
  check('US label: declared allergens folded in',
    p.ingredients.includes('milk') && p.ingredients.includes('soy'));
  check('US label: distributor line dropped', !p.ingredients.includes('acme'));
}

// ---------- "contains 2% or less of:" is a separator, not allergens ----------
{
  const raw = `Ingredients: Water, Enriched Flour (Wheat Flour, Niacin),
Sugar, Contains 2% or less of: Salt, Yeast, Soybean Oil.
CONTAINS: WHEAT.`;
  const p = parseLabelText(raw);
  check('2%-or-less kept as ingredients',
    p.ingredients.includes('salt') && p.ingredients.includes('yeast') && p.ingredients.includes('soybean oil'),
    p.ingredients);
  check('2%-or-less not mistaken for allergen statement',
    p.contains.length === 1 && p.contains[0] === 'wheat', p.contains.join('/'));
}

// ---------- period-separated list (common on imports), OCR | for l ----------
{
  const raw = `INGREDIENTS SUGAR. COCOA BUTTER. WHOLE M|LK POWDER. COCOA MASS. EMULSIFIER (SOY LECITHIN). VANILLA.
May contain traces of nuts. Best before: see base.`;
  const p = parseLabelText(raw);
  check('period separators converted to commas',
    p.ingredients.split(',').length >= 5, p.ingredients);
  check('M|LK misread fixed to "milk"', p.ingredients.includes('whole milk powder'), p.ingredients);
  check('fixed text maps to milk group',
    groupsForIngredient('', 'whole milk powder').includes('milk'));
  check('"may contain" section dropped', !p.ingredients.includes('nuts'));
}

// ---------- no INGREDIENTS header at all ----------
{
  const p = parseLabelText('tomatoes, water, salt, basil, citric acid');
  check('headerless text passes through',
    p.ingredients === 'tomatoes, water, salt, basil, citric acid', p.ingredients);
}

// ---------- junk / empty OCR output ----------
{
  check('empty OCR → empty result', parseLabelText('  \n ').ingredients === '');
  const junk = parseLabelText('NUTRITION FACTS Serving size 2/3 cup Calories 230');
  check('nutrition-panel-only photo → nothing kept', junk.ingredients === '', junk.ingredients);
}

// ---------- parsed output flows into the trigger mapper ----------
{
  const raw = `INGREDIENTS: WHEAT FLOUR, WATER, HIGH FRUCTOSE CORN SYRUP,
CARRAGEENAN, SODIUM BENZOATE. CONTAINS: WHEAT.`;
  const p = parseLabelText(raw);
  const groups = new Set(p.ingredients.split(',').flatMap(t => groupsForIngredient('', t.trim())));
  check('parsed ingredients map to trigger groups',
    groups.has('gluten') && groups.has('carrageenan'),
    [...groups].join('/'));
}

// ---------- OCR text → Product: trace ingredients must survive ----------
// Small quantities still matter to a sensitive user, so nothing on the label
// may be dropped: not the "2% or less" tail, not bracketed sub-ingredients.
{
  const raw = `INGREDIENTS: WATER, ENRICHED FLOUR (WHEAT FLOUR, NIACIN), SUGAR,
CONTAINS 2% OR LESS OF: SALT, YEAST, SOYBEAN OIL, EMULSIFIER (SOY LECITHIN),
SODIUM BENZOATE, YELLOW 5.`;
  const p = productFromManualEntry('x', 'bread', parseLabelText(raw).ingredients);
  const groups = new Set(p.ingredients.flatMap(i => i.groups));

  for (const [what, grp] of [['soy lecithin', 'soy'], ['sodium benzoate', 'benzoates'],
    ['yellow 5', 'azo_dyes'], ['wheat flour', 'gluten']] as const) {
    check(`trace ingredient kept: ${what} → ${grp}`, groups.has(grp), [...groups].join('/'));
  }
  check('every ingredient carries nonzero mass (all count as exposure)',
    p.ingredients.every(i => i.massFrac > 0),
    p.ingredients.filter(i => i.massFrac <= 0).map(i => i.text).join(',') || 'none zero');
  const sum = p.ingredients.reduce((a, b) => a + b.massFrac, 0);
  check('mass fractions still sum to 1 (no double counting)', Math.abs(sum - 1) < 1e-6, sum.toFixed(4));
}

// ---------- compound ingredients keep their own trigger groups ----------
{
  const p = productFromManualEntry('x', 'y', 'oats, chocolate chips (sugar, cocoa mass, milk fat), salt');
  const texts = p.ingredients.map(i => i.text);
  check('sub-ingredients listed individually',
    texts.some(t => t.includes('cocoa mass')) && texts.some(t => t.includes('milk fat')), texts.join(' | '));
  const milk = p.ingredients.find(i => i.groups.includes('milk'));
  check('milk fat inside a compound still registers milk', !!milk && milk.massFrac > 0, milk?.text);
  const parentGroup = p.ingredients.filter(i => i.groups.includes('cocoa'));
  check("compound's own group survives being split",
    parentGroup.length > 0, parentGroup.map(i => i.text).join(','));
}

if (failures) {
  console.error(`\n${failures} FAILURE(S)`);
  process.exit(1);
}
console.log('\nALL TESTS PASSED');
