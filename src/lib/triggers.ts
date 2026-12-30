// Canonical trigger groups: the feature space the model learns over.
// Raw ingredient strings are too sparse to learn from (every product names
// them differently); mapping to ~40 canonical groups lets evidence
// accumulate across products.

export interface TriggerGroup {
  key: string;
  label: string;
  // regexes tested against the OFF taxonomy id AND the free text (lowercased)
  patterns: RegExp[];
  // OFF allergen tags that force-add this group
  allergenTags?: string[];
}

const g = (key: string, label: string, patterns: (RegExp | string)[], allergenTags?: string[]): TriggerGroup => ({
  key, label,
  patterns: patterns.map(p => typeof p === 'string' ? new RegExp(`\\b${p}`, 'i') : p),
  allergenTags,
});

// Bump when the mapping changes: stored products and meals are re-mapped on
// the next app start (see db.ts).
export const MAPPING_VERSION = 7;

const PLANT_MILK_SOURCES = 'coconut|almond|oat|soy|soya|rice|cashew|hemp|pea|macadamia|hazelnut|flax|walnut|pistachio|quinoa|nut|plant';
const NUT_SEED_BUTTERS = 'peanut|cocoa|cacao|shea|nut|almond|cashew|seed|sunflower|apple|soy|soya|sesame|coconut|mango|illipe|kokum|sal|pumpkin|hazelnut|pistachio|macadamia|pecan|walnut';
const NON_WHEAT_FLOURS = 'free|rice|corn|almond|coconut|oat|potato|tapioca|chickpea|garbanzo|cassava|sorghum|buckwheat|quinoa|millet|teff|bean|soy|soya|pea|banana|arrowroot|nut|peanut|sunflower|flax|hemp|amaranth|lentil|cricket|acorn|chestnut|tigernut|lupin|carob|mesquite|plantain|yuca|cauliflower|cashew|hazelnut|pecan|walnut|pumpkin|sesame|seed|masa|maize';

// Hard and ripened cheeses, butter and ghee hold little lactose (Barrett &
// Gibson 2012, table 1): the milk or cream listed inside them, as in
// "cheddar cheese (pasteurized milk, cultures, salt)", isn't counted as lactose.
const LOW_LACTOSE = String.raw`(?:cheddar|parmesan|parmigiano|pecorino|romano|swiss|emmentaler|emmental|gruy[eè]re|gouda|edam|provolone|asiago|manchego|colby|monterey jack|jack|mozzarella|havarti|muenster|brie|camembert|blue|feta|halloumi)\s+cheese|\bbutter|\bghee`;
const NOT_IN_LOW_LACTOSE = String.raw`(?<!(?:${LOW_LACTOSE})[^()]*\([^)]*)`;
// Fermented sauces made with wheat (soy sauce, miso) keep the gluten but
// little of the fructan.
const NOT_WHISKY = String.raw`(?![\s-]+(?:barley[\s-]+)?(?:(?:scotch|irish|single|blended)[\s-]+)*whisk)`;
const NOT_IN_FERMENTED = String.raw`(?<!(?:soy sauce|shoyu|tamari|miso)[^()]*\([^)]*)`;

// Fruit and vegetables that are sources of sorbitol or mannitol (Barrett &
// Gibson 2012, table 1; Gibson & Shepherd 2010; Yao et al. 2014, J Hum Nutr
// Diet 27 S2:263). Not a flavour: "cherry flavor" holds no cherries.
const NOT_FLAVOUR = '(?![\\s-]+(?:flavou?r|essence|aroma))';
const SORBITOL_FOODS = [
  `apples?(?!\\s+(?:cider\\s+)?vinegar)(?!\\s+pectin)${NOT_FLAVOUR}`, `pears?\\b(?!l)${NOT_FLAVOUR}`, `(?<!pine)apricots?${NOT_FLAVOUR}`,
  `peach(?:es)?${NOT_FLAVOUR}`, `nectarines?${NOT_FLAVOUR}`, `plums?\\b${NOT_FLAVOUR}`, 'prunes?\\b', `cherr(?:y|ies)${NOT_FLAVOUR}`,
  `blackberr(?:y|ies)${NOT_FLAVOUR}`, 'avocado(?!\\s+oil)', `lych?ees?${NOT_FLAVOUR}`,
];
const MANNITOL_FOODS = ['mushroom', 'cauliflower', 'snow peas?', 'sweet potato(?:es)?', `watermelon${NOT_FLAVOUR}`];

export const TRIGGER_GROUPS: TriggerGroup[] = [
  // --- Major allergens ---
  g('milk', 'Milk / dairy', [
    `(?<!\\b(?:${PLANT_MILK_SOURCES})\\s)milk`,
    `(?<!(?:${NUT_SEED_BUTTERS})\\s|bread\\s(?:and|&|n')\\s)butter(?!\\s*beans?)`,
    `(?<!\\b(?:${PLANT_MILK_SOURCES})\\s)cream\\b(?!\\s+of\\s+tartar)`,
    `(?<!\\b(?:${PLANT_MILK_SOURCES}|vegan|plant.based|dairy.free|non.?dairy)\\s)cheese`,
    `(?<!\\b(?:${PLANT_MILK_SOURCES})\\s)yogh?urt`,
    'lactose', 'casein', 'whey', 'ghee', '(?<!non.?)dairy(?!.?free)',
  ], ['en:milk']),
  g('gluten', 'Gluten (wheat/barley/rye)', [
    'wheat', 'gluten(?!.?free)', 'barley', 'rye\\b', 'spelt', 'kamut', 'semolina',
    // distilling leaves the gluten behind: malt whisky is gluten free (Coeliac UK, "Alcohol")
    `malt\\b${NOT_WHISKY}`, `malted${NOT_WHISKY}`,
    'farina', 'durum', 'triticale', 'seitan',
    // In US labeling plain "flour" (enriched, bleached, self-rising...) means wheat flour (21 CFR 137.105).
    `(?<!(?:${NON_WHEAT_FLOURS})\\s)flour\\b`,
  ], ['en:gluten']),
  g('egg', 'Egg', ['eggs?\\b', 'albumen', 'albumin', 'ovalbumin', 'lysozyme', 'mayonnaise'], ['en:eggs']),
  // Highly refined soybean oil is exempt from US allergen labeling; it stays in seed_oils only.
  g('soy', 'Soy', ['soy(?!(?:a|bean)?\\s+oil)', 'soja', 'edamame', 'tofu', 'tempeh'], ['en:soybeans']),
  g('peanut', 'Peanut', ['peanut', 'groundnut', 'arachis'], ['en:peanuts']),
  g('tree_nut', 'Tree nuts', ['tree.?nuts?', 'almond', 'hazelnut', 'walnut', 'cashew', 'pistachio', 'pecan', 'macadamia', 'brazil nut', 'pine nut', '(?<!water\\s)chestnut', 'praline'], ['en:nuts']),
  g('sesame', 'Sesame', ['sesame', 'tahini'], ['en:sesame-seeds']),
  g('fish', 'Fish', ['\\bfish', 'anchov', 'salmon', 'tuna', 'cod\\b', 'sardine', 'herring', 'worcestershire'], ['en:fish']),
  g('shellfish', 'Shellfish', ['shrimp', 'prawn', 'crab', 'lobster', 'crustacean', 'mollus[ck]', 'oyster', 'mussel', 'clam', 'squid', 'scallop'], ['en:crustaceans', 'en:molluscs']),
  g('mustard', 'Mustard', ['mustard'], ['en:mustard']),
  g('celery', 'Celery', ['celery', 'celeriac'], ['en:celery']),
  g('lupin', 'Lupin', ['lupine?\\b'], ['en:lupin']),
  g('sulfites', 'Sulfites', [/sul(?:f|ph)ites?\b/i, 'sulfur dioxide', 'sulphur dioxide', 'e22[0-8]\\b'], ['en:sulphur-dioxide-and-sulphites']),

  // --- FODMAP / carbohydrate malabsorption ---
  // Subgroups as the FODMAP literature splits them (Barrett & Gibson 2012,
  // Ther Adv Gastroenterol 5:261, table 1; Gibson & Shepherd 2010, J
  // Gastroenterol Hepatol 25:252): lactose, excess fructose, fructans, GOS,
  // sorbitol and mannitol. A food is tagged when it's a known source, not by
  // measured content: amounts come from the grams eaten.
  // Lactose: milk sugar, apart from milk protein, so a lactose pattern can be
  // told from a dairy-protein one by hard cheese and butter (little lactose)
  // and lactose-free milk (no lactose, all the protein).
  g('lactose', 'Lactose (milk sugar)', [
    `${NOT_IN_LOW_LACTOSE}(?<!\\b(?:${PLANT_MILK_SOURCES}|lactose.?free|lactose.?reduced)\\s)(?:butter)?milk(?!\\s*(?:fat|protein|chocolate flavou?r))(?!fat)`,
    `${NOT_IN_LOW_LACTOSE}(?<!\\b(?:${PLANT_MILK_SOURCES}|lactose.?free)\\s)(?:ice\\s+|sour\\s+|heavy\\s+|whipping\\s+|light\\s+)?cream\\b(?!\\s+of\\s+tartar)(?!\\s+cheese)`,
    `(?<!\\b(?:${PLANT_MILK_SOURCES}|lactose.?free)\\s)yogh?urt`,
    `(?<!-)lactose(?![\\s-]*(?:free|reduced))`,
    'whey(?!\\s+protein\\s+isolate)', 'cream cheese', 'ricotta', 'cottage cheese', 'mascarpone', 'quark',
    'kefir', 'custard', 'dulce de leche',
  ], undefined),
  // Excess fructose: more fructose than glucose. Apple, pear, mango and
  // watermelon are the fruits measured with it (Muir et al. 2009, J Agric
  // Food Chem 57:554); honey, agave and high-fructose syrups by label.
  g('fructose', 'Excess fructose (honey, apple, pear)', ['fructose', 'high.?fructose', 'agave', 'fruit juice concentrate', 'invert sugar', 'honey(?!dew)',
    'apples?(?!\\s+(?:cider\\s+)?vinegar)(?!\\s+pectin)', 'pears?\\b(?!l)', 'mangos?(?:es)?\\b', 'watermelon'], undefined),
  // Any sugar alcohol, added or in fruit and vegetables; sorbitol and
  // mannitol also by themselves, since people react to one and not the other.
  g('polyols', 'Sugar alcohols (polyols)', ['sorbitol', 'mannitol', 'xylitol', 'maltitol', 'isomalt', 'erythritol', 'lactitol', 'polyol', 'sugar alcohol', 'e42[01]\\b', 'e96[578]\\b', 'e953\\b',
    ...SORBITOL_FOODS, ...MANNITOL_FOODS], undefined),
  g('sorbitol', 'Sorbitol (apple, pear, stone fruit)', ['sorbitol', 'e420\\b', ...SORBITOL_FOODS], undefined),
  g('mannitol', 'Mannitol (mushroom, cauliflower)', ['mannitol', 'e421\\b', ...MANNITOL_FOODS], undefined),
  // Fructans: wheat, rye and barley (Biesiekierski et al. 2011, J Hum Nutr
  // Diet 24:154), onion, garlic and artichoke, and added inulin. Garlic and
  // onion stay groups of their own too; this one lets wheat fructans be told
  // from gluten: onion without wheat has fructans, seitan has gluten and
  // almost none.
  g('fructans', 'Fructans (wheat, onion, garlic, inulin)', ['inulin', 'chicory', 'fructo.?oligo', '\\bfos\\b', 'oligofructose', 'artichoke',
    `${NOT_IN_FERMENTED}(?<!buck)wheat(?![\\s-]+(?:starch|gluten|protein|dextrin|maltodextrin))(?!\\s*grass)`, 'rye\\b', 'barley(?!\\s+malt)', 'semolina', 'durum', 'farina', 'couscous', 'bulgur',
    `(?<!(?:${NON_WHEAT_FLOURS})\\s)flour\\b`,
    'garlic', 'onion', 'shallot', 'leek'], undefined),
  g('gos_legumes', 'Legumes / GOS', ['(?<!(?:cocoa|cacao|coffee|vanilla|locust|carob|soy|jelly|castor)\\s)beans?\\b', 'lentil', 'chickpea', 'garbanzo', 'pea protein', 'peas?\\b', 'hummus', 'galacto.?oligo'], undefined),
  g('garlic', 'Garlic', ['garlic'], undefined),
  g('onion', 'Onion', ['onion', 'shallot', 'leek', 'scallion', 'chive'], undefined),

  // --- Additives ---
  g('carrageenan', 'Carrageenan', ['carrageenan', 'e407'], undefined),
  g('gums', 'Gums (xanthan/guar etc.)', ['xanthan', 'guar', 'locust bean', 'carob bean gum', 'gellan', 'tara gum', 'acacia gum', 'gum arabic', 'e41[024568]\\b'], undefined),
  g('emulsifiers', 'Emulsifiers', ['polysorbate', 'mono.?and di.?glyceride', 'monoglyceride', 'diglyceride', 'lecithin', 'e322\\b', 'e47[1-9]\\b', 'e433\\b', 'e435\\b', 'sodium stearoyl', 'datem', 'cmc\\b', 'carboxymethyl'], undefined),
  g('msg', 'MSG / glutamates', ['monosodium glutamate', '\\bmsg\\b', 'e62[0-5]\\b', 'yeast extract', 'hydrolyzed.*protein', 'autolyzed yeast'], undefined),
  g('nitrites', 'Nitrites / nitrates', ['nitrite', 'nitrate', 'e24[9-9]\\b', 'e25[01]\\b'], undefined),
  g('benzoates', 'Benzoates', ['benzoate', 'benzoic acid', 'e21[0-9]\\b'], undefined),
  g('sorbates', 'Sorbates', ['sorbate', 'sorbic acid', 'e20[0-3]\\b'], undefined),
  g('propionates', 'Propionates', ['propionate', 'propionic acid', 'e28[0-3]\\b'], undefined),
  g('azo_dyes', 'Artificial colors', ['tartrazine', 'e10[24]\\b', 'e110\\b', 'e12[249]\\b', 'e133\\b', '(?:fd&c\\s+)?(?:red|yellow|blue|green)\\s+(?:no\\.?\\s*)?\\d+\\b', 'allura', 'sunset yellow', 'carmoisine', 'ponceau', 'brilliant blue', 'artificial colou?r'], undefined),
  g('artificial_sweeteners', 'Artificial sweeteners', ['aspartame', 'sucralose', 'acesulfame', 'ace.?k\\b', 'saccharin', 'cyclamate', 'neotame', 'advantame', 'nutrasweet', 'splenda', 'sweet.?n.?low', 'e95[0-2]\\b', 'e95[45]\\b', 'e96[129]\\b'], undefined),
  g('bha_bht', 'BHA / BHT / TBHQ', ['\\bbha\\b', '\\bbht\\b', 'tbhq', 'butylated hydroxy', 'e32[01]\\b', 'e319\\b'], undefined),
  g('phosphates', 'Added phosphates', [/phosphates?\b/i, 'phosphoric acid', 'e33[89]\\b', 'e34[01]\\b', 'e45[012]\\b'], undefined),

  // --- Pharmacologically active / amines ---
  // Histamine: foods made by long ripening or fermentation, or prone to it in
  // storage (Maintz & Novak 2007, Am J Clin Nutr 85:1185; EFSA 2011 opinion on
  // biogenic amines), and the plant foods with the most measured histamine:
  // spinach, eggplant and avocado (Sánchez-Pérez et al. 2018, Foods 7:205;
  // tomato is a group of its own). Leftovers get it by age (lib/inference.ts).
  g('histamine', 'Histamine-rich / fermented', ['fermented', 'aged cheese', 'parmesan', 'parmigiano', 'pecorino', 'romano', 'grana padano',
    'gruy[eè]re', 'emmenta[l]', 'swiss cheese', 'gouda', '(?:sharp|aged|mature|extra sharp|old) cheddar', 'blue cheese', 'roquefort', 'gorgonzola', 'stilton', 'camembert', '\\bbrie\\b',
    'sauerkraut', 'kimchi', 'miso', 'tempeh', 'natto', 'soy sauce', 'tamari', 'fish sauce', 'anchov', 'sardine', 'mackerel', 'smoked (?:salmon|fish|herring|trout|mackerel)',
    'cured', 'salami', 'pepperoni', 'prosciutto', 'chorizo', 'summer sausage', 'dry sausage', 'vinegar', 'kombucha', 'wine\\b',
    'spinach', 'eggplant', 'aubergine', 'avocado(?!\\s+oil)'], undefined),
  g('caffeine', 'Caffeine', ['caffeine', 'coffee', 'guarana', 'yerba mate', 'green tea extract', 'black tea'], undefined),
  g('cocoa', 'Cocoa / chocolate', ['cocoa', 'chocolate', 'cacao'], undefined),
  g('alcohol', 'Alcohol', ['(?<!sugar\\s)alcohol', 'wine\\b', 'beer\\b', 'rum\\b', 'liqueur', 'bourbon'], undefined),

  // --- Common whole-food sensitivities ---
  g('corn', 'Corn / maize', ['corn(?:starch|meal|flour)?\\b', 'popcorn', 'maize', 'polenta', 'masa\\b', 'hominy'], undefined),
  g('tomato', 'Tomato', ['tomato'], undefined),
  // Not citric acid: commercial citric acid is made by fermentation, not from citrus.
  // "Orange" is also a colour: orange-fleshed sweet potatoes, orange bell
  // peppers and tomatoes, orange roughy (a fish), orange pekoe (a black tea).
  g('citrus', 'Citrus', ['citrus', 'lemon(?!grass)', 'lime\\b',
    `(?<!\\b(?:roughy|bell|peppers?|tomato(?:es)?|sweet potato(?:es)?|carrots?|squash|pumpkins?),?\\s)orange(?![\\s-]+(?:colou?r|flesh|fleshed|roughy|pekoe|(?:bell\\s+)?peppers?|tomato|sweet potato|pumpkin)\\b)`,
    'grapefruit', 'tangerine', 'mandarin', 'clementine', 'yuzu'], undefined),
  g('capsaicin', 'Chili / hot spice', ['chil[ei]', 'chilli', 'cayenne', 'capsicum extract', 'jalape[nñ]', 'hot pepper', 'paprika extract', 'sriracha', 'habanero', 'chipotle'], undefined),
  g('coconut', 'Coconut', ['coconut'], undefined),
  g('oats', 'Oats', ['\\boat', 'avena'], ['en:oats']),
  g('yeast', 'Yeast', ['\\byeast\\b'], undefined),
  g('seed_oils', 'Seed oils', ['soy(?:a|bean)? oil', 'canola', 'rapeseed oil', 'sunflower oil', 'safflower oil', 'corn oil', 'cottonseed oil', 'vegetable oil'], undefined),
];

// Groups that come from how a meal was kept, not its ingredients (set by the
// engine, lib/inference.ts withLeftover).
export const DERIVED_GROUP_LABEL: Record<string, string> = {
  leftover: 'Leftovers (cooked a day or more before)',
};

export const GROUP_LABEL: Record<string, string> = {
  ...Object.fromEntries(TRIGGER_GROUPS.map(t => [t.key, t.label])),
  ...DERIVED_GROUP_LABEL,
};

// Additive classes that EU, UK, Australian and Codex labels put before a bare
// number, as in "sweetener (951)" or "colour 102".
const ADDITIVE_CLASSES = 'sweeteners?|colou?rs?|preservatives?|emulsifiers?|stabili[sz]ers?|thickeners?|flavou?r enhancers?|antioxidants?|acidity regulators?|raising agents?|gelling agents?|humectants?|firming agents?|glazing agents?|food acids?|mineral salts?';

/**
 * Write additive numbers one way, so "E 955", "E-955", "INS 955", "E955(i)"
 * and "sweetener (955)" all read as e955.
 */
export function normalizeAdditiveNumbers(text: string): string {
  return text
    .replace(/\b(?:e|ins)[\s.\-]*(\d{3,4})[a-z]?(?:\s*\((?:i{1,3}|iv|v|vi{0,3})\))?/gi, ' e$1 ')
    .replace(new RegExp(`\\b(${ADDITIVE_CLASSES})\\s*[:(]?\\s*((?:\\d{3,4}[a-z]?\\s*[,/&]?\\s*)+)\\)?`, 'gi'),
      (_m, cls: string, nums: string) => `${cls} ${nums.match(/\d{3,4}/g)!.map(n => `e${n}`).join(' ')} `);
}

/** Map one ingredient (taxonomy id + display text) to trigger group keys. */
export function groupsForIngredient(id: string, text: string): string[] {
  const hay = normalizeAdditiveNumbers(`${id.replace(/^[a-z]{2}:/, '').replace(/-/g, ' ')} ${text}`.toLowerCase());
  const out: string[] = [];
  for (const tg of TRIGGER_GROUPS) {
    if (tg.patterns.some(p => p.test(hay))) out.push(tg.key);
  }
  return out;
}

/** Groups implied by OFF allergen tags (authoritative — includes "may contain" handling upstream). */
export function groupsForAllergenTags(tags: string[]): string[] {
  const out = new Set<string>();
  for (const tg of TRIGGER_GROUPS) {
    if (tg.allergenTags?.some(t => tags.includes(t))) out.add(tg.key);
  }
  return [...out];
}

const LOW_LACTOSE_RE = new RegExp(LOW_LACTOSE, 'i');
const FERMENTED_WHEAT_RE = /\b(?:soy sauce|shoyu|tamari|miso)\b/i;
/**
 * Groups a compound ingredient takes away from what's listed inside it: a
 * hard cheese or butter made from milk holds little lactose, and soy sauce
 * brewed from wheat little fructan.
 */
export function groupsDroppedUnder(text: string): string[] {
  const out: string[] = [];
  if (LOW_LACTOSE_RE.test(text) && !/\b(?:cream|cottage|ricotta|mascarpone)\s+cheese/i.test(text)) out.push('lactose');
  if (FERMENTED_WHEAT_RE.test(text)) out.push('fructans');
  return out;
}

