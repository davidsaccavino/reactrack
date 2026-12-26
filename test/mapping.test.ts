// Ingredient → trigger-group mapping corpus.
// Run: npx tsx test/mapping.test.ts
//
// Each line is one ingredient as it is typically printed on US labels, with
// the exact set of groups it should map to ('' = none). These were written
// from common US label wording, not scraped from a database; add real
// strings that misbehave here first, then fix the patterns.
import { groupsForIngredient } from '../src/lib/triggers';
import { parseIngredientText, productFromManualEntry } from '../src/lib/off';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  if (!cond) console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

const CORPUS: [string, string][] = [
  // --- dairy and its look-alikes ---
  ['milk', 'lactose+milk'],
  ['whole milk', 'lactose+milk'],
  ['skim milk', 'lactose+milk'],
  ['nonfat dry milk', 'lactose+milk'],
  ['milkfat', 'milk'],
  ['cultured pasteurized milk', 'lactose+milk'],
  ['buttermilk', 'lactose+milk'],
  ['butter', 'milk'],
  ['butter (cream, salt)', 'milk'],
  ['cream', 'lactose+milk'],
  ['heavy cream', 'lactose+milk'],
  ['sour cream', 'lactose+milk'],
  ['cheddar cheese (pasteurized milk, cheese culture, salt, enzymes)', 'milk'],
  ['parmesan cheese', 'milk+histamine'],
  ['cream cheese', 'lactose+milk'],
  ['yogurt', 'lactose+milk'],
  ['greek yoghurt', 'lactose+milk'],
  ['whey', 'lactose+milk'],
  ['whey protein concentrate', 'lactose+milk'],
  ['whey (milk)', 'lactose+milk'],
  ['sodium caseinate', 'milk'],
  ['milk protein concentrate', 'milk'],
  ['lactose', 'lactose+milk'],
  ['ghee', 'milk'],
  ['ice cream', 'lactose+milk'],
  ['peanut butter', 'peanut'],
  ['cocoa butter', 'cocoa'],
  ['shea butter', ''],
  ['almond butter', 'tree_nut'],
  ['sunflower seed butter', ''],
  ['apple butter', 'fructose+polyols+sorbitol'],
  ['butter beans', 'gos_legumes'],
  ['coconut milk', 'coconut'],
  ['almond milk', 'tree_nut'],
  ['oat milk', 'oats'],
  ['soy milk', 'soy'],
  ['coconut cream', 'coconut'],
  ['cream of tartar', ''],
  ['non-dairy creamer', ''],
  ['dairy-free cheese', ''],
  ['vegan cheese', ''],
  ['bread and butter pickles', ''],
  ['milk chocolate', 'cocoa+lactose+milk'],
  ['butterscotch chips', 'milk'],
  ['buttermilk powder', 'lactose+milk'],
  // --- gluten ---
  ['wheat flour', 'fructans+gluten'],
  ['enriched wheat flour', 'fructans+gluten'],
  ['enriched flour', 'fructans+gluten'],
  ['bleached flour', 'fructans+gluten'],
  ['unbleached enriched flour', 'fructans+gluten'],
  ['whole wheat flour', 'fructans+gluten'],
  ['all-purpose flour', 'fructans+gluten'],
  ['flour', 'fructans+gluten'],
  ['rice flour', ''],
  ['corn flour', 'corn'],
  ['almond flour', 'tree_nut'],
  ['coconut flour', 'coconut'],
  ['tapioca flour', ''],
  ['potato flour', ''],
  ['chickpea flour', 'gos_legumes'],
  ['oat flour', 'oats'],
  ['gluten-free flour blend', ''],
  ['buckwheat flour', ''],
  ['barley malt', 'gluten'],
  ['malted barley flour', 'fructans+gluten'],
  ['malt extract', 'gluten'],
  ['malt vinegar', 'gluten+histamine'],
  ['rye flour', 'fructans+gluten'],
  ['semolina', 'fructans+gluten'],
  ['durum wheat semolina', 'fructans+gluten'],
  ['wheat gluten', 'gluten'],
  ['vital wheat gluten', 'gluten'],
  ['spelt', 'gluten'],
  ['farina', 'fructans+gluten'],
  ['couscous (durum wheat)', 'fructans+gluten'],
  ['maltodextrin', ''],
  ['dextrose', ''],
  ['modified food starch', ''],
  ['wheat starch', 'gluten'],
  // --- egg ---
  ['eggs', 'egg'],
  ['whole eggs', 'egg'],
  ['egg whites', 'egg'],
  ['egg yolks', 'egg'],
  ['dried egg', 'egg'],
  ['mayonnaise', 'egg'],
  ['eggplant', 'histamine'],
  ['egg noodles', 'egg'],
  // --- soy ---
  ['soy lecithin', 'soy+emulsifiers'],
  ['soybean oil', 'seed_oils'],
  ['soya oil', 'seed_oils'],
  ['soy protein isolate', 'soy'],
  ['soy flour', 'soy'],
  ['soy sauce (water, wheat, soybeans, salt)', 'soy+gluten+histamine'],
  ['tofu', 'soy'],
  ['edamame', 'soy'],
  ['textured soy protein', 'soy'],
  ['sunflower lecithin', 'emulsifiers'],
  ['lecithin', 'emulsifiers'],
  // --- nuts, seeds ---
  ['peanuts', 'peanut'],
  ['dry roasted peanuts', 'peanut'],
  ['peanut oil', 'peanut'],
  ['almonds', 'tree_nut'],
  ['cashews', 'tree_nut'],
  ['walnuts', 'tree_nut'],
  ['pecans', 'tree_nut'],
  ['hazelnuts', 'tree_nut'],
  ['pistachios', 'tree_nut'],
  ['water chestnuts', ''],
  ['coconut', 'coconut'],
  ['sesame seeds', 'sesame'],
  ['tahini', 'sesame'],
  ['sunflower seeds', ''],
  ['pumpkin seeds', ''],
  ['nutmeg', ''],
  // --- fish / shellfish ---
  ['anchovies', 'fish+histamine'],
  ['tuna', 'fish'],
  ['salmon', 'fish'],
  ['fish sauce', 'fish+histamine'],
  ['worcestershire sauce', 'fish'],
  ['shrimp', 'shellfish'],
  ['crab meat', 'shellfish'],
  ['oyster sauce', 'shellfish'],
  // --- other allergens ---
  ['mustard', 'mustard'],
  ['mustard seed', 'mustard'],
  ['dijon mustard', 'mustard'],
  ['celery', 'celery'],
  ['celery seed', 'celery'],
  ['sodium bisulfite', 'sulfites'],
  ['sulfur dioxide', 'sulfites'],
  ['potassium metabisulfite', 'sulfites'],
  ['lupin flour', 'lupin'],
  // --- sugars, FODMAP ---
  ['sugar', ''],
  ['cane sugar', ''],
  ['brown sugar', ''],
  ['corn syrup', 'corn'],
  ['high fructose corn syrup', 'fructose+corn'],
  ['high-fructose corn syrup', 'fructose+corn'],
  ['honey', 'fructose'],
  ['agave syrup', 'fructose'],
  ['invert sugar', 'fructose'],
  ['apple juice concentrate', 'fructose+polyols+sorbitol'],
  ['fruit juice concentrate', 'fructose'],
  ['crystalline fructose', 'fructose'],
  ['sorbitol', 'polyols+sorbitol'],
  ['maltitol', 'polyols'],
  ['erythritol', 'polyols'],
  ['xylitol', 'polyols'],
  ['sugar alcohols', 'polyols'],
  ['inulin', 'fructans'],
  ['chicory root fiber', 'fructans'],
  ['oligofructose', 'fructans'],
  ['black beans', 'gos_legumes'],
  ['kidney beans', 'gos_legumes'],
  ['lentils', 'gos_legumes'],
  ['chickpeas', 'gos_legumes'],
  ['pea protein', 'gos_legumes'],
  ['green peas', 'gos_legumes'],
  ['cocoa beans', 'cocoa'],
  ['coffee beans', 'caffeine'],
  ['vanilla bean', ''],
  ['jelly beans', ''],
  ['garlic', 'fructans+garlic'],
  ['garlic powder', 'fructans+garlic'],
  ['dehydrated garlic', 'fructans+garlic'],
  ['onion', 'fructans+onion'],
  ['onion powder', 'fructans+onion'],
  ['dried onions', 'fructans+onion'],
  ['green onions', 'fructans+onion'],
  ['shallots', 'fructans+onion'],
  ['chives', 'onion'],
  // --- additives ---
  ['carrageenan', 'carrageenan'],
  ['xanthan gum', 'gums'],
  ['guar gum', 'gums'],
  ['locust bean gum', 'gums'],
  ['gellan gum', 'gums'],
  ['gum arabic', 'gums'],
  ['mono- and diglycerides', 'emulsifiers'],
  ['mono and diglycerides', 'emulsifiers'],
  ['polysorbate 80', 'emulsifiers'],
  ['sodium stearoyl lactylate', 'emulsifiers'],
  ['datem', 'emulsifiers'],
  ['cellulose gum', ''],
  ['monosodium glutamate', 'msg'],
  ['yeast extract', 'msg+yeast'],
  ['autolyzed yeast extract', 'msg+yeast'],
  ['hydrolyzed soy protein', 'msg+soy'],
  ['sodium nitrite', 'nitrites'],
  ['celery powder', 'celery'],
  ['sodium benzoate', 'benzoates'],
  ['potassium benzoate', 'benzoates'],
  ['potassium sorbate', 'sorbates'],
  ['sorbic acid', 'sorbates'],
  ['calcium propionate', 'propionates'],
  ['red 40', 'azo_dyes'],
  ['fd&c red no. 40', 'azo_dyes'],
  ['yellow 5', 'azo_dyes'],
  ['yellow 6 lake', 'azo_dyes'],
  ['blue 1', 'azo_dyes'],
  ['artificial color', 'azo_dyes'],
  ['caramel color', ''],
  ['annatto (color)', ''],
  ['turmeric (color)', ''],
  ['paprika extract (color)', 'capsaicin'],
  ['aspartame', 'artificial_sweeteners'],
  ['sucralose', 'artificial_sweeteners'],
  ['acesulfame potassium', 'artificial_sweeteners'],
  // --- the same additive under other names and numbers ---
  ['E 955', 'artificial_sweeteners'],
  ['E-955', 'artificial_sweeteners'],
  ['INS 955', 'artificial_sweeteners'],
  ['sweetener (951)', 'artificial_sweeteners'],
  ['sweeteners (950, 955)', 'artificial_sweeteners'],
  ['sweetener: 954', 'artificial_sweeteners'],
  ['acesulfame K', 'artificial_sweeteners'],
  ['ace-K', 'artificial_sweeteners'],
  ['sodium cyclamate', 'artificial_sweeteners'],
  ['E952', 'artificial_sweeteners'],
  ['E961', 'artificial_sweeteners'],
  ['E962', 'artificial_sweeteners'],
  ['Splenda', 'artificial_sweeteners'],
  ['steviol glycosides (E960)', ''],
  ['E 965', 'polyols'],
  ['flavour enhancer (621)', 'msg'],
  ['colour (102)', 'azo_dyes'],
  ['preservative 211', 'benzoates'],
  ['E 322 (soy)', 'emulsifiers+soy'],
  ['E160a(ii)', ''],
  ['vitamin E', ''],
  ['water (E-free)', ''],
  ['stevia leaf extract', ''],
  ['bht (to preserve freshness)', 'bha_bht'],
  ['tbhq', 'bha_bht'],
  ['sodium phosphate', 'phosphates'],
  ['disodium phosphate', 'phosphates'],
  ['sodium aluminum phosphate', 'phosphates'],
  ['phosphoric acid', 'phosphates'],
  ['calcium carbonate', ''],
  ['citric acid', ''],
  ['ascorbic acid (vitamin c)', ''],
  ['natural flavor', ''],
  ['natural flavors', ''],
  ['artificial flavor', ''],
  ['spices', ''],
  ['salt', ''],
  ['sea salt', ''],
  ['water', ''],
  ['baking soda', ''],
  ['leavening (baking soda, sodium aluminum phosphate)', 'phosphates'],
  ['niacin', ''],
  ['reduced iron', ''],
  ['thiamine mononitrate', ''],
  ['riboflavin', ''],
  ['folic acid', ''],
  ['vitamin d3', ''],
  // --- amines, stimulants ---
  ['vinegar', 'histamine'],
  ['distilled vinegar', 'histamine'],
  ['apple cider vinegar', 'histamine'],
  ['sauerkraut', 'histamine'],
  ['miso', 'histamine'],
  ['pepperoni', 'histamine'],
  ['cured bacon', 'histamine'],
  ['coffee', 'caffeine'],
  ['caffeine', 'caffeine'],
  ['green tea extract', 'caffeine'],
  ['cocoa', 'cocoa'],
  ['cocoa processed with alkali', 'cocoa'],
  ['chocolate', 'cocoa'],
  ['unsweetened chocolate', 'cocoa'],
  ['wine', 'alcohol+histamine'],
  ['beer', 'alcohol'],
  ['vanilla extract', ''],
  // --- whole foods ---
  ['corn', 'corn'],
  ['cornstarch', 'corn'],
  ['corn starch', 'corn'],
  ['cornmeal', 'corn'],
  ['whole grain corn', 'corn'],
  ['corn masa flour', 'corn'],
  ['popcorn', 'corn'],
  ['peppercorn', ''],
  ['acorn squash', ''],
  ['tomatoes', 'tomato'],
  ['tomato paste', 'tomato'],
  ['tomato puree (water, tomato paste)', 'tomato'],
  ['lemon juice', 'citrus'],
  ['lemon juice concentrate', 'citrus'],
  ['lime juice', 'citrus'],
  ['orange juice', 'citrus'],
  ['orange peel', 'citrus'],
  ['orange juice concentrate', 'citrus'],
  ['cranberry-orange relish', 'citrus'],
  ['sweet potatoes, orange flesh, without skin, raw', 'mannitol+polyols'],
  ['orange-fleshed sweet potato', 'mannitol+polyols'],
  ['peppers, bell, orange, raw', ''],
  ['orange bell peppers', ''],
  ['fish, roughy, orange, raw', 'fish'],
  ['orange roughy', ''],
  ['tomatoes, orange, raw', 'tomato'],
  ['orange pekoe black tea', 'caffeine'],
  ['lemongrass', ''],
  ['chili powder', 'capsaicin'],
  ['red chile peppers', 'capsaicin'],
  ['cayenne pepper', 'capsaicin'],
  ['jalapeño peppers', 'capsaicin'],
  ['chipotle peppers in adobo sauce', 'capsaicin'],
  ['black pepper', ''],
  ['red bell peppers', ''],
  ['paprika', ''],
  ['rolled oats', 'oats'],
  ['whole grain oats', 'oats'],
  ['oat fiber', 'oats'],
  ['goat milk', 'lactose+milk'],
  ['yeast', 'yeast'],
  ['dry yeast', 'yeast'],
  ['canola oil', 'seed_oils'],
  ['vegetable oil', 'seed_oils'],
  ['sunflower oil', 'seed_oils'],
  ['corn oil', 'corn+seed_oils'],
  ['olive oil', ''],
  ['palm oil', ''],
  ['coconut oil', 'coconut'],
  // --- FODMAP subgroups and histamine (MAPPING_VERSION 6) ---
  ['lactose-free milk', 'milk'],
  ['lactose free milk', 'milk'],
  ['lactase enzyme', ''],
  ['aged cheddar cheese', 'histamine+milk'],
  ['mozzarella cheese (pasteurized milk, cultures, salt, enzymes)', 'milk'],
  ['ricotta cheese', 'lactose+milk'],
  ['cottage cheese', 'lactose+milk'],
  ['whey protein isolate', 'milk'],
  ['sweetened condensed milk', 'lactose+milk'],
  ['wheat starch', 'gluten'],
  ['vital wheat gluten', 'gluten'],
  ['buckwheat flour', ''],
  ['rice flour', ''],
  ['inulin (chicory root)', 'fructans'],
  ['artichoke hearts', 'fructans'],
  ['leeks', 'fructans+onion'],
  ['dried apricots', 'polyols+sorbitol'],
  ['prunes', 'polyols+sorbitol'],
  ['pear juice concentrate', 'fructose+polyols+sorbitol'],
  ['mango puree', 'fructose'],
  ['pineapple', ''],
  ['honeydew melon', ''],
  ['natural cherry flavor', ''],
  ['avocado oil', ''],
  ['avocado', 'histamine+polyols+sorbitol'],
  ['mushrooms', 'mannitol+polyols'],
  ['cauliflower', 'mannitol+polyols'],
  ['mannitol', 'mannitol+polyols'],
  ['xylitol', 'polyols'],
  ['spinach', 'histamine'],
  ['tempeh', 'histamine+soy'],
  ['chorizo', 'histamine'],
  ['smoked salmon', 'fish+histamine'],
];

for (const [text, expected] of CORPUS) {
  const got = groupsForIngredient('', text).sort().join('+');
  const want = expected.split('+').filter(Boolean).sort().join('+');
  check(`maps "${text}"`, got === want, `got [${got}], want [${want}]`);
}
console.log(`mapping corpus: ${CORPUS.length} strings`);

// OFF taxonomy ids are mapped together with the display text
check('taxonomy id maps', groupsForIngredient('en:whole-milk', 'Vollmilch').includes('milk'));
check('E-number maps', groupsForIngredient('', 'e621').includes('msg'));

// ---------- label text parser ----------
type N = { text: string; children: N[] };
const show = (n: N): string => n.children.length ? `${n.text}(${n.children.map(show).join('|')})` : n.text;
const names = (t: string) => parseIngredientText(t).nodes.map(show);

check('no split on "and"',
  JSON.stringify(names('sugar, bread and butter pickles, salt and pepper')) ===
  JSON.stringify(['sugar', 'bread and butter pickles', 'salt and pepper']));
check('parenthesized sub-ingredients stay nested',
  JSON.stringify(names('enriched flour (wheat flour, niacin, reduced iron), sugar')) ===
  JSON.stringify(['enriched flour(wheat flour|niacin|reduced iron)', 'sugar']));
check('brackets nest too',
  JSON.stringify(names('chips [potatoes, oil (sunflower, canola)], salt')) ===
  JSON.stringify(['chips(potatoes|oil(sunflower|canola))', 'salt']));
check('one-item parenthetical is a note',
  JSON.stringify(names('whey (milk), lecithin (soy), annatto (color)')) ===
  JSON.stringify(['whey (milk)', 'lecithin (soy)', 'annatto (color)']));
check('"contains 2% or less of" is not an ingredient',
  JSON.stringify(names('water, contains 2% or less of: salt, yeast')) ===
  JSON.stringify(['water', 'salt', 'yeast']));
check('"Ingredients:" prefix dropped', names('Ingredients: oats, honey')[0] === 'oats');
check('decimal points do not split', names('water, 0.5% salt')[1] === '0.5% salt');
{
  const r = parseIngredientText('oats, sugar, salt. Contains: wheat, milk and soy.');
  check('allergen statement read', JSON.stringify(r.declared) === JSON.stringify(['wheat', 'milk', 'soy']), r.declared.join('|'));
  check('allergen statement not an ingredient', r.nodes.length === 3);
}
check('"may contain" ignored', names('oats, sugar. May contain peanuts and tree nuts.').length === 2);

{
  const p = productFromManualEntry('1', 'x', 'enriched flour (wheat flour, niacin, reduced iron), sugar, salt and pepper, bread and butter pickles');
  const byText = Object.fromEntries(p.ingredients.map(i => [i.text, i]));
  check('manual: nested leaf keeps its groups', byText['wheat flour']?.groups.includes('gluten'));
  check('manual: pickles are not milk', !p.ingredients.some(i => i.groups.includes('milk')));
  const sum = p.ingredients.reduce((a, i) => a + i.massFrac, 0);
  check('manual: mass fractions sum to 1', Math.abs(sum - 1) < 1e-6, sum.toFixed(4));
  check('manual: vitamins get trace mass', byText['niacin'].massFrac < 0.01, byText['niacin'].massFrac.toFixed(4));
}
{
  const p = productFromManualEntry('1', 'x', 'oats, sugar, natural flavor. Contains: wheat.');
  check('manual: declared allergen not found in the list is added', p.ingredients.some(i => i.groups.includes('gluten')));
}
{
  // a compound whose own group isn't in any of its leaves passes it down
  const p = productFromManualEntry('1', 'x', 'sugar, mayonnaise (soybean oil, water, vinegar), salt');
  check('manual: parent group inherited', p.ingredients.some(i => i.groups.includes('egg')));
}

{
  // a bare additive number is a trace amount, not a main ingredient
  const p = productFromManualEntry('1', 'x', 'carbonated water, E 330, E 211, E 955');
  const sw = p.ingredients.find(i => i.groups.includes('artificial_sweeteners'));
  check('additive number gets trace mass', !!sw && sw.massFrac < 0.005, sw?.massFrac.toFixed(4));
}

if (failures) { console.log(`\n${failures} mapping check(s) failed`); process.exit(1); }
console.log('All mapping checks passed.');
