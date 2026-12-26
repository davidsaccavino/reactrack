// Ingredient mass-fraction estimation.
//
// Labels list ingredients in descending order by weight (US FDA 21 CFR
// 101.4; EU Reg. 1169/2011), but give amounts only now and then. What this
// file has to go on, firmest first:
//
//  1. A percentage printed on the label ("tomatoes 45%"). Taken as given.
//  2. The nutrition panel. Pure ingredients have a nearly fixed make-up, so
//     the panel caps them: salt can't exceed the product's salt, an oil its
//     fat, sugar its sugars, a flour or starch its carbohydrate, a protein
//     isolate its protein, and so on. Each bound uses the lowest plausible
//     content (flour at 55% carbohydrate), so it holds.
//  3. Chemistry and food practice. Additives, acids, gums, emulsifiers,
//     colours, flavourings, preservatives, leavening, enzymes, vitamins,
//     high-intensity sweeteners and spices are used in small amounts, almost
//     always well under 1 to 2%. Each class has a typical share and a cap.
//  4. Open Food Facts' bounds (percent_min / percent_max), which follow from
//     the order and any stated percentages. Open Food Facts' own
//     percent_estimate is NOT used: without stated percentages it halves
//     down the list, which put citric acid, third on one label, at 12%.
//  5. The order on the label, as a non-increasing constraint, with a
//     Zipf-like decay over rank for the foods themselves.
//
// The tree is estimated level by level: a compound ingredient's share is
// estimated among its siblings, then split among its own sub-ingredients.
// Flattening first would rank the citric acid inside "crushed tomatoes
// (tomatoes, citric acid)" against the next top-level ingredient.
//
// Order is enforced among the foods, and a small-amount ingredient can't
// outweigh a food listed before it. Small-amount ingredients are not ordered
// among themselves: under 2% both US and EU rules allow any order. A
// small-amount ingredient listed before a food does not cap that food: the
// usual cause is a compound ingredient whose brackets were lost, or a
// "2% or less of" tail, and chemistry is firmer evidence than a position in
// a flattened list.
import { normalizeAdditiveNumbers } from './triggers';

// Bump when the estimate changes: stored products and logged meals get new
// amounts on the next app start (see db.ts). Separate from MAPPING_VERSION,
// which the bundled food file is built with.
export const ESTIMATE_VERSION = 2;

/** Per-100 g nutrition used to bound pure ingredients. */
export interface NutritionPanel {
  salt100g?: number;
  sugars100g?: number;
  fat100g?: number;
  carbs100g?: number;
  protein100g?: number;
  fiber100g?: number;
  polyols100g?: number;
}

/** What the estimator reads from an ingredient node. */
export interface EstNode {
  text: string;
  /** Percentage printed on the label (0-100). */
  stated?: number;
  /** Open Food Facts' lower / upper bound (0-100, share of the whole product). */
  min?: number;
  max?: number;
  /** Upper bound from a "contains 2% or less of" statement (0-100, of the whole product). */
  maxPct?: number;
  children: EstNode[];
}

export type EstimateSource = 'off' | 'rank-model' | 'label' | 'nutrition';

interface ClassRule {
  name: string;
  pattern: RegExp;
  typical: number; // typical share of its list
  max: number;     // practical cap
  /** First position (0-based) where the cap applies. Earlier, the ingredient
   * is a main component (a seasoning mix that is mostly salt). */
  from: number;
  spice?: boolean;
}

// Matched against lower-cased text with additive numbers normalised to "e330".
const POLYOL_NUMBERS = /\be(?:420|421|953|96[5-8])\b/;
const CLASSES: ClassRule[] = [
  { name: 'salt', pattern: /\b(salt|sodium chloride)\b/, typical: 0.012, max: 0.03, from: 2 },
  { name: 'salt substitute', pattern: /\bpotassium chloride\b/, typical: 0.005, max: 0.02, from: 1 },
  { name: 'leavening', pattern: /\b(baking (soda|powder)|bicarbonate|raising agents?|leavening|sodium aluminum phosphate|(sodium|calcium) acid pyrophosphate|monocalcium phosphate|cream of tartar)\b/, typical: 0.012, max: 0.03, from: 2 },
  { name: 'yeast', pattern: /\byeast\b(?! extract)/, typical: 0.01, max: 0.03, from: 2 },
  { name: 'flavour enhancer', pattern: /\b(monosodium glutamate|msg|yeast extract|hydrolyzed (vegetable|soy|corn|wheat) protein)\b/, typical: 0.006, max: 0.02, from: 2 },
  { name: 'nucleotide', pattern: /\b(disodium (inosinate|guanylate|ribonucleotides)|e62[7-9]|e635)\b/, typical: 0.0005, max: 0.002, from: 1 },
  { name: 'acid', pattern: /\b(citric|ascorbic|malic|lactic|fumaric|tartaric|phosphoric|adipic|succinic|erythorbic|acetic) acid\b|\b(sodium|potassium|calcium) (citrate|lactate|diacetate|acetate|erythorbate|ascorbate)\b|\bacidity regulators?\b|\bacidulants?\b|\bglucono.?delta.?lactone\b/, typical: 0.004, max: 0.02, from: 1 },
  { name: 'gum', pattern: /\b(xanthan|guar|gellan|tara|acacia|arabic|karaya|tragacanth|cellulose|locust bean|carob bean) gum\b|\bgum (arabic|acacia)\b|\b(xanthan|carrageenan|alginate|agar|konjac|carboxymethyl ?cellulose|methyl ?cellulose|hydroxypropyl methylcellulose|thickeners?|gelling agents?|stabili[sz]ers?)\b/, typical: 0.003, max: 0.012, from: 1 },
  { name: 'pectin', pattern: /\bpectin\b/, typical: 0.005, max: 0.02, from: 1 },
  { name: 'emulsifier', pattern: /\b(lecithin|emulsifiers?|mono.? ?(and|&) ?di.?glycerides|monoglycerides|diglycerides|polysorbate|datem|stearoyl lactylate|sorbitan|polyglycerol|sucrose esters)\b/, typical: 0.003, max: 0.01, from: 1 },
  { name: 'preservative', pattern: /\b(preservatives?|benzoate|sorbate|propionate|nitrite|nitrate|sulfites?|sulphites?|metabisulfite|sulfur dioxide|bha|bht|tbhq|edta|natamycin|nisin|tocopherols?|rosemary extract|antioxidants?)\b/, typical: 0.001, max: 0.004, from: 1 },
  { name: 'colour', pattern: /\b(colou?rs?|colou?ring|tartrazine|allura|carmine|cochineal|annatto|beta.?carotene|paprika extract|oleoresin|turmeric extract|spirulina extract|titanium dioxide|(red|yellow|blue|green) (no\.? ?)?\d+)\b/, typical: 0.001, max: 0.005, from: 1 },
  { name: 'flavouring', pattern: /\b(natural|artificial|nature.identical)? ?flavou?r(ing)?s?\b|\b(vanilla|smoke) extract\b|\bvanillin\b/, typical: 0.003, max: 0.012, from: 1 },
  { name: 'enzyme or culture', pattern: /\b(enzymes?|rennet|cultures?|bacterial cultures?|lactobacillus|bifidobacterium|streptococcus|probiotics?)\b/, typical: 0.0005, max: 0.002, from: 1 },
  { name: 'fortificant', pattern: /\b(vitamins?|niacin|niacinamide|riboflavin|thiamin(e)?|folic acid|folate|pyridoxine|cyanocobalamin|biotin|pantothen\w*|retinyl|cholecalciferol|ergocalciferol|ferrous|ferric|reduced iron|electrolytic iron|zinc (oxide|sulfate|gluconate)|potassium iodide|calcium carbonate|tricalcium phosphate|calcium phosphate|dicalcium phosphate|magnesium oxide)\b/, typical: 0.001, max: 0.012, from: 1 },
  { name: 'processing aid', pattern: /\b(silicon dioxide|calcium silicate|magnesium stearate|calcium (chloride|sulfate)|sodium (tri|hexameta|tripoly|acid )?phosphates?|phosphates?|dough conditioners?|anti.?caking agents?|firming agents?|azodicarbonamide|l.?cysteine|caffeine)\b/, typical: 0.003, max: 0.01, from: 1 },
  { name: 'sweetener', pattern: /\b(sucralose|aspartame|acesulfame|saccharin|cyclamate|neotame|advantame|thaumatin|steviol|stevia|rebaudioside|reb a|monk fruit extract|luo han guo|e95[0-24-9]|e96[0-29])\b/, typical: 0.0005, max: 0.002, from: 1 },
  { name: 'spice', pattern: /\b(spices?|herbs?|black pepper|white pepper|ground pepper|pepper|cayenne|paprika|chil[ie] powder|chil[ie] pepper|chipotle|cumin|turmeric|oregano|basil|thyme|rosemary|parsley|dill|sage|marjoram|tarragon|bay lea(f|ves)|cinnamon|nutmeg|cloves?|cardamom|allspice|coriander|fennel seed|ground ginger|ginger powder|garlic powder|onion powder|dried garlic|dried onion|dehydrated (garlic|onion)|mustard (seed|powder|flour)|celery (seed|powder)|seasonings?)\b/, typical: 0.006, max: 0.03, from: 2, spice: true },
  // any other additive given only by its E-number (not E14xx modified starches,
  // which can be a main ingredient, nor polyols, which are bulk sweeteners)
  { name: 'additive', pattern: /\be[1-9]\d{2}\b/, typical: 0.002, max: 0.01, from: 1 },
];
// "pepper" alone is a spice; "peppers", "bell pepper", "pepperoni" are foods.
const NOT_SPICE = /\b(bell|sweet|roasted|jalape[nñ]o|banana|cherry|piquillo|poblano|green|yellow)\s+peppers?\b|\bpeppers\b|\bpepperoni\b|\bpepperoncini\b/;
const NOT_GUM = /\bgum base\b|\bchewing gum\b/;
const FOOD_PRODUCT = /\b(tortillas?|bread|crumbs?|crackers?|wraps?|dough|batter|pasta|noodles?|cookies?|cake|biscuits?|chips|pieces|bits)\b/;

/** A small-amount class for this ingredient, if any. */
export function classRule(text: string): ClassRule | undefined {
  const t = normalizeAdditiveNumbers(text.toLowerCase());
  if (POLYOL_NUMBERS.test(t)) return undefined;
  return CLASSES.find(c => {
    if (!c.pattern.test(t)) return false;
    if (c.spice && NOT_SPICE.test(t) && !/\b(black|white|ground|cayenne) pepper\b|\bspices?\b/.test(t)) return false;
    if (c.name === 'gum' && NOT_GUM.test(t)) return false;
    // a food that is salted, not salt
    if (c.name === 'salt' && /\b(salt pork|salt cod)\b/.test(t)) return false;
    return true;
  });
}

// ---------- nutrition-panel bounds ----------

type Nutrient = 'salt100g' | 'sugars100g' | 'fat100g' | 'carbs100g' | 'protein100g' | 'fiber100g' | 'polyols100g';
interface Composition { nutrient: Nutrient; content: number } // lowest plausible share, so the bound holds

/** The ingredient's name without parentheticals, notes or qualifiers, lower-cased. */
const headName = (text: string) => normalizeAdditiveNumbers(text.toLowerCase())
  .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/[*†‡.]+/g, ' ')
  .replace(/\b(organic|natural|pure|refined|unrefined|non.?gmo|expeller.?pressed|cold.?pressed|and\/or)\b/g, ' ')
  .replace(/\d+(?:[.,]\d+)?\s*%/g, ' ').replace(/\s+/g, ' ').trim();

/** Make-up of a pure ingredient that the nutrition panel can bound. */
export function composition(text: string): Composition | undefined {
  const h = headName(text);
  if (!h) return undefined;
  const ends = (re: RegExp) => new RegExp(`(?:^|\\s)(?:${re.source})$`).test(h);
  if (ends(/salt|sodium chloride/) && !/\bseasoning\b/.test(h)) return { nutrient: 'salt100g', content: 0.98 };
  if (POLYOL_NUMBERS.test(h) || ends(/sorbitol|maltitol|xylitol|erythritol|mannitol|isomalt|lactitol|polyols?/)) return { nutrient: 'polyols100g', content: 0.95 };
  if (ends(/sugar|sugars|dextrose|glucose|fructose|sucrose/)) return { nutrient: 'sugars100g', content: 0.95 };
  if (ends(/honey/)) return { nutrient: 'sugars100g', content: 0.75 };
  if (ends(/molasses|treacle/)) return { nutrient: 'sugars100g', content: 0.5 };
  if (ends(/syrup|syrup solids|nectar/)) return { nutrient: 'sugars100g', content: 0.3 };
  if (ends(/(?:apple|pumpkin|pear|plum|fruit) butter/)) return undefined;
  if (ends(/(?:peanut|nut|almond|cashew|seed|sunflower|sesame|hazelnut|soy|soya) butter|tahini/)) return { nutrient: 'fat100g', content: 0.4 };
  if (ends(/oils?|shortening|lard|tallow|ghee|suet|cocoa butter|shea butter|butter oil|butterfat|milkfat|milk fat/)) return { nutrient: 'fat100g', content: 0.95 };
  if (ends(/butter/)) return { nutrient: 'fat100g', content: 0.78 };
  if (ends(/margarine/)) return { nutrient: 'fat100g', content: 0.35 };
  if (ends(/cream/) && !/\b(sour|ice|coconut)\b/.test(h)) return { nutrient: 'fat100g', content: 0.18 };
  if (ends(/starch|starches|cornstarch|maltodextrin/) && !FOOD_PRODUCT.test(h)) return { nutrient: 'carbs100g', content: 0.8 };
  if (ends(/flour|semolina|cornmeal|meal|grits|polenta/) && !FOOD_PRODUCT.test(h)
    && !/\b(bone|fish|soy|soya|almond|nut|seed|flax|flaxseed|coconut|chickpea|pea|bean|lentil|cricket|lupin|peanut|hemp|sunflower)\s+(flour|meal)$/.test(h)) return { nutrient: 'carbs100g', content: 0.55 };
  if (ends(/protein|protein isolate|protein concentrate|protein hydrolysate|isolate|concentrate|wheat gluten|gelatin|gelatine|collagen|collagen peptides/)
    && /\b(protein|gluten|gelatine?|collagen|whey|casein)\b/.test(h)) return { nutrient: 'protein100g', content: 0.6 };
  if (ends(/fiber|fibre|inulin|psyllium|psyllium husk|polydextrose|oligofructose/)) return { nutrient: 'fiber100g', content: 0.6 };
  return undefined;
}

// ---------- estimation of one list of siblings ----------

const PCT_IN_TEXT = /(?:^|[\s(,])(\d{1,3}(?:[.,]\d+)?)\s*%(?!\s*(?:or\s+less|of\b))/;

/** A percentage written into the ingredient's own text ("tomatoes 45%"). */
function percentInText(text: string): number | undefined {
  if (/\b(less|under|max(imum)?|min(imum)?|at least)\b/i.test(text)) return undefined;
  const m = PCT_IN_TEXT.exec(text);
  if (!m) return undefined;
  const v = parseFloat(m[1].replace(',', '.'));
  return v > 0 && v <= 100 ? v : undefined;
}

type Kind = 'fixed' | 'small' | 'food';
interface Slot {
  kind: Kind;
  tail: boolean;  // in a "2% or less" tail
  lo: number; hi: number; prior: number;
  source: EstimateSource;
}

/** Weighted isotonic regression, non-increasing, over the given indices. */
function pavDecreasing(x: number[], w: number[], idx: number[]) {
  if (idx.length < 2) return;
  const blocks: { sum: number; wsum: number; members: number[] }[] = [];
  for (const i of idx) {
    blocks.push({ sum: x[i] * w[i], wsum: w[i], members: [i] });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
      if (a.sum / a.wsum >= b.sum / b.wsum - 1e-15) break;
      blocks.pop();
      a.sum += b.sum; a.wsum += b.wsum; a.members.push(...b.members);
    }
  }
  for (const b of blocks) { const v = b.sum / b.wsum; for (const i of b.members) x[i] = v; }
}

const finitePos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * Shares of one list of siblings, summing to 1 (relative to the parent).
 * @param parentAbs the parent's share of the whole product (1 at the top level)
 */
function estimateLevel(items: EstNode[], parentAbs: number, panel: NutritionPanel | undefined): { rel: number[]; sources: EstimateSource[] } {
  const n = items.length;
  if (n === 0) return { rel: [], sources: [] };
  if (n === 1) return { rel: [1], sources: [items[0].stated != null ? 'label' : 'rank-model'] };
  const pa = Math.max(parentAbs, 1e-9);
  const top = parentAbs >= 0.999;
  const toRel = (pct: number) => pct / 100 / pa;

  // A compound with several sub-ingredients ("seasoning (salt, sugar, ...)")
  // is a food in its own right, whatever its name.
  const rules = items.map(it => (it.children.length >= 3 ? undefined : classRule(it.text)));
  // A list that is mostly spices is a spice blend: spices are its main components.
  const spiceBlend = rules.filter(r => r?.spice).length >= n / 2;

  const slots: Slot[] = items.map((it, i) => {
    let rule = rules[i];
    if (rule && (i < Math.min(rule.from, n - 1) || (rule.spice && spiceBlend))) rule = undefined;
    const s: Slot = rule
      ? { kind: 'small', tail: false, lo: 0, hi: rule.max, prior: rule.typical, source: 'rank-model' }
      : { kind: 'food', tail: false, lo: 0, hi: 1, prior: 0, source: 'rank-model' };

    // nutrition panel
    const comp = it.children.length ? undefined : composition(it.text);
    const avail = comp && panel ? panel[comp.nutrient] : undefined;
    if (comp && finitePos(avail)) {
      const boundRel = avail / 100 / comp.content / pa;
      if (comp.nutrient === 'salt100g' && top && s.kind === 'small') {
        // at the top level the panel says more about salt than the class cap does
        s.hi = Math.min(1, boundRel);
        s.prior = 0.6 * s.hi;
      } else {
        s.hi = Math.min(s.hi, boundRel);
      }
      s.source = 'nutrition';
    }
    // Open Food Facts bounds
    if (finitePos(it.max) || it.max === 0) { s.hi = Math.min(s.hi, toRel(it.max!)); if (s.source === 'rank-model') s.source = 'off'; }
    if (finitePos(it.min)) { s.lo = Math.max(s.lo, toRel(it.min)); if (s.source === 'rank-model') s.source = 'off'; }
    // "2% or less of" tail
    if (finitePos(it.maxPct)) {
      s.hi = Math.min(s.hi, toRel(it.maxPct));
      s.tail = true;
      if (s.kind === 'food') { s.kind = 'small'; s.prior = s.hi * 0.4; }
    }
    // a percentage on the label
    const inText = percentInText(it.text);
    let fixed: number | undefined;
    if (finitePos(it.stated)) {
      const abs = it.stated / 100;
      // Open Food Facts gives shares of the whole product; a sub-ingredient's
      // percentage larger than its parent's share must be relative to the parent.
      fixed = abs <= pa * 1.0001 ? abs / pa : abs;
    } else if (inText != null) fixed = inText / 100;
    if (fixed != null) {
      const v = Math.min(fixed, 1);
      Object.assign(s, { kind: 'fixed', tail: false, lo: v, hi: v, prior: v, source: 'label' });
    }
    s.hi = Math.max(0, Math.min(1, s.hi));
    s.lo = Math.min(s.lo, s.hi);
    s.prior = Math.min(Math.max(s.prior, s.lo), s.hi);
    return s;
  });
  const free = (s: Slot) => s.kind !== 'fixed';

  // Stated percentages that add up to more than the whole: scale them down.
  const fixedSum = slots.reduce((a, s) => a + (free(s) ? 0 : s.prior), 0);
  if (fixedSum > 1) for (const s of slots) if (!free(s)) { s.prior /= fixedSum; s.lo = s.hi = s.prior; }

  // Foods: Zipf-like decay over their own rank, filling what's left.
  const foodIdx = slots.map((s, i) => (s.kind === 'food' ? i : -1)).filter(i => i >= 0);
  const smallSum = slots.reduce((a, s) => a + (s.kind !== 'food' ? s.prior : 0), 0);
  const left = Math.max(1 - smallSum, 0.05);
  const zw = foodIdx.map((_, j) => 1 / Math.pow(j + 1, 1.15));
  const zs = zw.reduce((a, b) => a + b, 0);
  foodIdx.forEach((i, j) => { const s = slots[i]; s.prior = Math.min(Math.max(left * zw[j] / zs, s.lo), s.hi); });

  // Bounds that can't reach the whole (everything capped): relax the caps.
  const fixedNow = slots.reduce((a, s) => a + (free(s) ? 0 : s.prior), 0);
  const freeHi = slots.reduce((a, s) => a + (free(s) ? s.hi : 0), 0);
  if (fixedNow + freeHi < 1 - 1e-9) {
    const f = freeHi > 0 ? (1 - fixedNow) / freeHi : 0;
    for (const s of slots) if (free(s)) s.hi = f > 0 ? Math.min(1, s.hi * f) : 1;
  }
  const loSum = slots.reduce((a, s) => a + s.lo, 0);
  if (loSum > 1) for (const s of slots) if (free(s)) s.lo *= Math.max(0, 1 - fixedNow) / Math.max(loSum - fixedNow, 1e-9);

  // Projection: order, bounds and total, repeated until they agree.
  const x = slots.map(s => s.prior);
  const w = slots.map(s => (free(s) ? 1 : 1e6));
  const orderFood = slots.map((s, i) => (s.kind !== 'small' ? i : -1)).filter(i => i >= 0);
  const spread = (pick: (s: Slot) => boolean, amount: number): number => {
    const cand = slots.map((_, i) => i).filter(i => pick(slots[i])
      && (amount > 0 ? x[i] < slots[i].hi - 1e-12 : x[i] > slots[i].lo + 1e-12));
    const base = cand.reduce((a, i) => a + Math.max(x[i], 1e-6), 0);
    if (!cand.length) return amount;
    let rest = amount;
    for (const i of cand) {
      const nv = Math.min(Math.max(x[i] + amount * Math.max(x[i], 1e-6) / base, slots[i].lo), slots[i].hi);
      rest -= nv - x[i];
      x[i] = nv;
    }
    return rest;
  };
  for (let iter = 0; iter < 400; iter++) {
    pavDecreasing(x, w, orderFood);
    let lastFood = Infinity;
    for (let i = 0; i < n; i++) {
      const s = slots[i];
      if (!free(s)) { x[i] = s.prior; lastFood = Math.min(lastFood, x[i]); continue; }
      const hi = s.kind === 'small' ? Math.max(Math.min(s.hi, lastFood), s.lo) : s.hi; // can't outweigh a food listed before it
      x[i] = Math.min(Math.max(x[i], s.lo), hi);
      if (s.kind === 'food') lastFood = Math.min(lastFood, x[i]);
    }
    const d = 1 - x.reduce((a, b) => a + b, 0);
    if (Math.abs(d) < 1e-10) break;
    // Spread the difference over the foods first (in proportion, so their
    // order holds), then over the small-amount ingredients.
    let rest = spread(s => s.kind === 'food', d);
    if (Math.abs(rest) > 1e-12) rest = spread(s => s.kind === 'small', rest);
    if (Math.abs(rest) > 1e-12) {
      // nothing has room: scale everything that isn't stated
      const freeSum = x.reduce((a, v, i) => a + (free(slots[i]) ? v : 0), 0);
      if (freeSum > 0) { const f = Math.max(0, freeSum + rest) / freeSum; for (let i = 0; i < n; i++) if (free(slots[i])) x[i] *= f; }
      break;
    }
  }
  const total = x.reduce((a, b) => a + b, 0) || 1;
  return { rel: x.map(v => v / total), sources: slots.map(s => s.source) };
}

export interface NodeEstimate { frac: number; source: EstimateSource }

/** Estimate each node's share of the whole product, level by level. */
export function estimateTree<T extends EstNode>(nodes: T[], panel?: NutritionPanel): Map<EstNode, NodeEstimate> {
  const out = new Map<EstNode, NodeEstimate>();
  const walk = (list: EstNode[], parentAbs: number) => {
    const { rel, sources } = estimateLevel(list, parentAbs, panel);
    list.forEach((nd, i) => {
      const abs = rel[i] * parentAbs;
      out.set(nd, { frac: abs, source: sources[i] });
      if (nd.children.length) walk(nd.children, abs);
    });
  };
  walk(nodes, 1);
  if (panel) capNutrientTotals(nodes, out, panel);
  return out;
}

/**
 * Several ingredients can draw on the same nutrient (sugar and honey, two
 * oils). Where their total exceeds the panel, scale them down and give the
 * mass to the foods.
 */
function capNutrientTotals(nodes: EstNode[], est: Map<EstNode, NodeEstimate>, panel: NutritionPanel) {
  const leaves: EstNode[] = [];
  const collect = (l: EstNode[]) => l.forEach(nd => (nd.children.length ? collect(nd.children) : leaves.push(nd)));
  collect(nodes);
  const by = new Map<Nutrient, { nd: EstNode; content: number }[]>();
  for (const nd of leaves) {
    if (est.get(nd)!.source === 'label') continue;
    const c = composition(nd.text);
    if (!c) continue;
    if (!by.has(c.nutrient)) by.set(c.nutrient, []);
    by.get(c.nutrient)!.push({ nd, content: c.content });
  }
  for (const [nut, list] of by) {
    const avail = panel[nut];
    if (!finitePos(avail) || list.length < 2) continue;
    const used = list.reduce((a, { nd, content }) => a + est.get(nd)!.frac * content, 0);
    const limit = avail / 100;
    if (used <= limit + 1e-9) continue;
    const f = limit / used;
    let freed = 0;
    for (const { nd } of list) { const e = est.get(nd)!; freed += e.frac * (1 - f); e.frac *= f; }
    const capped = new Set(list.map(l => l.nd));
    const takers = leaves.filter(nd => !capped.has(nd) && !classRule(nd.text) && !composition(nd.text) && est.get(nd)!.source !== 'label');
    const base = takers.reduce((a, nd) => a + est.get(nd)!.frac, 0);
    if (base > 0) for (const nd of takers) est.get(nd)!.frac += freed * est.get(nd)!.frac / base;
    else for (const { nd } of list) est.get(nd)!.frac /= f; // nowhere to put it: leave as it was
  }
}

/**
 * Estimate mass fractions for a flat ordered ingredient list.
 * @param items ordered ingredient display texts (rank order as printed)
 * @returns fractions summing to 1, plus the source of each estimate
 */
export function estimateMassFractions(items: string[], panel?: NutritionPanel): { fracs: number[]; sources: EstimateSource[] } {
  const nodes: EstNode[] = items.map(text => ({ text, children: [] }));
  const est = estimateTree(nodes, panel);
  return { fracs: nodes.map(nd => est.get(nd)!.frac), sources: nodes.map(nd => est.get(nd)!.source) };
}
