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

export const TRIGGER_GROUPS: TriggerGroup[] = [
  // --- Major allergens ---
  g('milk', 'Milk / dairy', ['milk', 'lactose', 'casein', 'whey', 'butter', 'cream\\b', 'cheese', 'yogh?urt', 'ghee', 'dairy'], ['en:milk']),
  g('gluten', 'Gluten (wheat/barley/rye)', ['wheat', 'gluten', 'barley', 'rye\\b', 'spelt', 'kamut', 'semolina', 'malt\\b', 'malted', 'farina', 'durum', 'triticale', 'seitan'], ['en:gluten']),
  g('egg', 'Egg', ['\\begg', 'albumin', 'ovalbumin', 'lysozyme', 'mayonnaise'], ['en:eggs']),
  g('soy', 'Soy', ['\\bsoy', 'soja', 'edamame', 'tofu', 'tempeh', 'lecithin.*soy', 'soy.*lecithin'], ['en:soybeans']),
  g('peanut', 'Peanut', ['peanut', 'groundnut', 'arachis'], ['en:peanuts']),
  g('tree_nut', 'Tree nuts', ['almond', 'hazelnut', 'walnut', 'cashew', 'pistachio', 'pecan', 'macadamia', 'brazil nut', 'pine nut', 'chestnut', 'praline'], ['en:nuts']),
  g('sesame', 'Sesame', ['sesame', 'tahini'], ['en:sesame-seeds']),
  g('fish', 'Fish', ['\\bfish', 'anchov', 'salmon', 'tuna', 'cod\\b', 'sardine', 'herring', 'worcestershire'], ['en:fish']),
  g('shellfish', 'Shellfish', ['shrimp', 'prawn', 'crab', 'lobster', 'crustacean', 'mollus[ck]', 'oyster', 'mussel', 'clam', 'squid', 'scallop'], ['en:crustaceans', 'en:molluscs']),
  g('mustard', 'Mustard', ['mustard'], ['en:mustard']),
  g('celery', 'Celery', ['celery', 'celeriac'], ['en:celery']),
  g('lupin', 'Lupin', ['lupine?\\b'], ['en:lupin']),
  g('sulfites', 'Sulfites', ['sulfite', 'sulphite', 'sulfur dioxide', 'sulphur dioxide', 'e22[0-8]\\b', 'metabisulfite', 'metabisulphite'], ['en:sulphur-dioxide-and-sulphites']),

  // --- FODMAP / carbohydrate malabsorption ---
  g('fructose', 'Fructose / HFCS', ['fructose', 'high.?fructose', 'agave', 'fruit juice concentrate', 'invert sugar', 'honey'], undefined),
  g('polyols', 'Polyols (sorbitol etc.)', ['sorbitol', 'mannitol', 'xylitol', 'maltitol', 'isomalt', 'erythritol', 'lactitol', 'polyol', 'e42[01]\\b', 'e96[578]\\b', 'e953\\b'], undefined),
  g('fructans', 'Fructans (inulin/chicory)', ['inulin', 'chicory', 'fructo.?oligo', '\\bfos\\b', 'oligofructose', 'jerusalem artichoke'], undefined),
  g('gos_legumes', 'Legumes / GOS', ['\\bbean\\b', 'beans', 'lentil', 'chickpea', 'garbanzo', 'pea protein', '\\bpeas?\\b', 'hummus', 'galacto.?oligo'], undefined),
  g('garlic', 'Garlic', ['garlic'], undefined),
  g('onion', 'Onion', ['onion', 'shallot', 'leek', 'scallion', 'chive'], undefined),
  g('lactose_extra', 'Added lactose', ['lactose'], undefined),

  // --- Additives ---
  g('carrageenan', 'Carrageenan', ['carrageenan', 'e407'], undefined),
  g('gums', 'Gums (xanthan/guar etc.)', ['xanthan', 'guar', 'locust bean', 'carob bean gum', 'gellan', 'tara gum', 'acacia gum', 'gum arabic', 'e41[024568]\\b'], undefined),
  g('emulsifiers', 'Emulsifiers', ['polysorbate', 'mono.?and di.?glyceride', 'monoglyceride', 'diglyceride', 'e47[1-9]\\b', 'e433\\b', 'e435\\b', 'sodium stearoyl', 'datem', 'cmc\\b', 'carboxymethyl'], undefined),
  g('msg', 'MSG / glutamates', ['monosodium glutamate', '\\bmsg\\b', 'e62[0-5]\\b', 'yeast extract', 'hydrolyzed.*protein', 'autolyzed yeast'], undefined),
  g('nitrites', 'Nitrites / nitrates', ['nitrite', 'nitrate', 'e24[9-9]\\b', 'e25[01]\\b'], undefined),
  g('benzoates', 'Benzoates', ['benzoate', 'benzoic acid', 'e21[0-9]\\b'], undefined),
  g('sorbates', 'Sorbates', ['sorbate', 'sorbic acid', 'e20[0-3]\\b'], undefined),
  g('propionates', 'Propionates', ['propionate', 'propionic acid', 'e28[0-3]\\b'], undefined),
  g('azo_dyes', 'Artificial colors', ['tartrazine', 'e10[24]\\b', 'e110\\b', 'e12[24 9]\\b', 'e129\\b', 'e133\\b', 'red 40', 'yellow [56]', 'blue [12]\\b', 'allura', 'sunset yellow', 'carmoisine', 'ponceau', 'brilliant blue', 'artificial colou?r'], undefined),
  g('artificial_sweeteners', 'Artificial sweeteners', ['aspartame', 'sucralose', 'acesulfame', 'saccharin', 'neotame', 'advantame', 'e95[01]\\b', 'e954\\b', 'e955\\b'], undefined),
  g('bha_bht', 'BHA / BHT / TBHQ', ['\\bbha\\b', '\\bbht\\b', 'tbhq', 'butylated hydroxy', 'e32[01]\\b', 'e319\\b'], undefined),
  g('phosphates', 'Added phosphates', ['phosphate', 'phosphoric acid', 'e33[89]\\b', 'e34[01]\\b', 'e45[012]\\b'], undefined),

  // --- Pharmacologically active / amines ---
  g('histamine', 'Histamine-rich / fermented', ['fermented', 'aged cheese', 'parmesan', 'blue cheese', 'sauerkraut', 'kimchi', 'miso', 'soy sauce', 'fish sauce', 'cured', 'salami', 'pepperoni', 'prosciutto', 'vinegar', 'kombucha'], undefined),
  g('caffeine', 'Caffeine', ['caffeine', 'coffee', 'guarana', 'yerba mate', 'green tea extract', 'black tea'], undefined),
  g('cocoa', 'Cocoa / chocolate', ['cocoa', 'chocolate', 'cacao'], undefined),
  g('alcohol', 'Alcohol', ['alcohol', '\\bwine\\b', '\\bbeer\\b', '\\brum\\b', 'liqueur', 'bourbon'], undefined),

  // --- Common whole-food sensitivities ---
  g('corn', 'Corn / maize', ['\\bcorn\\b', 'maize', 'polenta', 'masa\\b', 'hominy'], undefined),
  g('tomato', 'Tomato', ['tomato'], undefined),
  g('citrus', 'Citrus / citric', ['citric acid', 'citrus', 'lemon', 'lime\\b', 'orange', 'grapefruit'], undefined),
  g('capsaicin', 'Chili / hot spice', ['chili', 'chilli', 'cayenne', 'capsicum extract', 'jalapen', 'hot pepper', 'paprika extract'], undefined),
  g('coconut', 'Coconut', ['coconut'], undefined),
  g('oats', 'Oats', ['\\boat', 'avena'], ['en:oats']),
  g('yeast', 'Yeast', ['\\byeast\\b'], undefined),
  g('seed_oils', 'Seed oils', ['soybean oil', 'canola', 'rapeseed oil', 'sunflower oil', 'safflower oil', 'corn oil', 'cottonseed oil', 'vegetable oil'], undefined),
];

export const GROUP_LABEL: Record<string, string> = Object.fromEntries(
  TRIGGER_GROUPS.map(t => [t.key, t.label])
);

/** Map one ingredient (taxonomy id + display text) to trigger group keys. */
export function groupsForIngredient(id: string, text: string): string[] {
  const hay = `${id.replace(/^[a-z]{2}:/, '').replace(/-/g, ' ')} ${text}`.toLowerCase();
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
