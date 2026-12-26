// Open Food Facts client + normalization into our Product shape.
import type { Product, IngredientInfo, Nutriments } from '../types';
import { servingWords } from './servings';
import { groupsForIngredient, groupsForAllergenTags, groupsDroppedUnder, GROUP_LABEL } from './triggers';
import { estimateTree, type EstNode, type NodeEstimate, type NutritionPanel } from './massEstimate';
import { OFF_USER_AGENT } from './appInfo';
import { isNative } from './platform';
import { offMicros } from './micros/offMicros';

const OFF_BASE = 'https://world.openfoodfacts.org';

// OFF asks apps to identify themselves with a User-Agent of the form
// "AppName/Version (contact)". Browsers don't allow setting User-Agent, so
// only the native build sends it (through Capacitor's native HTTP client).
const FIELDS = [
  'code', 'product_name', 'brands', 'image_front_small_url', 'image_front_url',
  'serving_quantity', 'serving_size',
  'ingredients', 'ingredients_text', 'allergens_tags', 'traces_tags',
  'nutriments',
].join(',');

interface OffIngredient {
  id?: string;
  text?: string;
  percent_estimate?: number;
  percent_min?: number;
  percent_max?: number;
  percent?: number;     // only when the label states it
  rank?: number;
  ingredients?: OffIngredient[]; // nested sub-ingredients
}

/** One node of an ingredient list, possibly with sub-ingredients. */
export interface IngNode {
  id?: string;        // OFF taxonomy id, when known
  text: string;
  stated?: number;    // percentage printed on the label (0-100)
  estimate?: number;  // OFF percent_estimate (0-100); shown, not used for amounts
  min?: number;       // OFF percent_min / percent_max (0-100, of the whole product)
  max?: number;
  maxPct?: number;    // from a "contains 2% or less of" statement (0-100)
  /** @deprecated stored by older versions: OFF percent or percent_estimate, mixed. Ignored. */
  percent?: number;
  children: IngNode[];
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

function offToNodes(list: OffIngredient[]): IngNode[] {
  return list.map(i => {
    const node: IngNode = {
      id: i.id,
      text: i.text || (i.id ?? '').replace(/^[a-z]{2}:/, '').replace(/-/g, ' '),
      children: Array.isArray(i.ingredients) ? offToNodes(i.ingredients) : [],
    };
    const stated = num(i.percent), estimate = num(i.percent_estimate), min = num(i.percent_min), max = num(i.percent_max);
    if (stated != null) node.stated = stated;
    if (estimate != null) node.estimate = estimate;
    if (min != null) node.min = min;
    if (max != null) node.max = max;
    return node;
  });
}

interface Leaf { node: IngNode; groups: string[]; frac: number; source: IngredientInfo['estimateSource'] }

/**
 * Flatten to leaves (only leaves carry mass). A compound ingredient's own
 * groups go to its first leaf when none of its leaves already carries them,
 * so "enriched flour (niacin, reduced iron)" still counts as gluten while
 * "milk chocolate (sugar, cocoa butter, milk)" doesn't smear milk over sugar.
 * Mass comes from estimateTree, which splits it level by level.
 */
function flattenNodes(nodes: IngNode[], est: Map<EstNode, NodeEstimate>): Leaf[] {
  const out: Leaf[] = [];
  nodes.forEach(n => {
    const own = groupsForIngredient(n.id ?? '', n.text);
    const e = est.get(n);
    const frac = e?.frac ?? 0, source = e?.source ?? 'rank-model';
    if (!n.children.length) { out.push({ node: n, groups: own, frac, source }); return; }
    const leaves = flattenNodes(n.children, est);
    if (!leaves.length) { out.push({ node: n, groups: own, frac, source }); return; }
    // "cheddar cheese (milk, cultures)": the milk inside is no lactose source
    const drop = groupsDroppedUnder(n.text).filter(g => !own.includes(g));
    if (drop.length) for (const l of leaves) l.groups = l.groups.filter(g => !drop.includes(g));
    const missing = own.filter(g => !leaves.some(l => l.groups.includes(g)));
    if (missing.length) leaves[0].groups = [...new Set([...leaves[0].groups, ...missing])];
    out.push(...leaves);
  });
  return out;
}

/** Add declared allergens (OFF tags, a label's "Contains:" line) that no
 * ingredient matched, as a small trace so the group isn't missed. The rest
 * shrink to make room, so the shares still add up to the whole portion. */
const DECLARED_TRACE = 0.005;
function addDeclared(ingredients: IngredientInfo[], declaredGroups: string[]) {
  const covered = new Set(ingredients.flatMap(i => i.groups));
  const missing = [...new Set(declaredGroups)].filter(tg => !covered.has(tg));
  if (!missing.length) return;
  const listed = ingredients.reduce((a, i) => a + i.massFrac, 0);
  const room = listed > 0 ? Math.max(0, 1 - DECLARED_TRACE * missing.length) / listed : 0;
  if (listed > 0) for (const i of ingredients) i.massFrac *= room;
  for (const tg of missing) {
    ingredients.push({
      id: `allergen:${tg}`, text: `(declared allergen: ${GROUP_LABEL[tg] ?? tg})`, rank: ingredients.length,
      massFrac: DECLARED_TRACE, groups: [tg], estimateSource: 'rank-model',
    });
  }
}

/** The parts of a product's nutrition that bound pure ingredients. */
function panelOf(n: Nutriments | undefined): NutritionPanel | undefined {
  if (!n) return undefined;
  const p: NutritionPanel = {
    salt100g: num(n.salt100g), sugars100g: num(n.sugars100g), fat100g: num(n.fat100g), carbs100g: num(n.carbs100g),
    protein100g: num(n.protein100g), fiber100g: num(n.fiber100g), polyols100g: num(n.polyols100g),
  };
  return Object.values(p).some(v => v != null) ? p : undefined;
}

const slug = (t: string) => `text:${t.toLowerCase().replace(/\s+/g, '-')}`;

function ingredientsFromOffNodes(nodes: IngNode[], allergenTags: string[], nutriments?: Nutriments): IngredientInfo[] {
  const leaves = flattenNodes(nodes, estimateTree(nodes, panelOf(nutriments)));
  const ingredients: IngredientInfo[] = leaves.map((l, i) => ({
    id: l.node.id ?? slug(l.node.text),
    text: l.node.text,
    rank: i,
    percentEstimate: l.node.stated ?? l.node.estimate,
    massFrac: l.frac,
    groups: l.groups,
    estimateSource: l.source,
  }));
  addDeclared(ingredients, groupsForAllergenTags(allergenTags));
  return ingredients;
}

/** GET a JSON document: native HTTP with our User-Agent in the app, fetch on the web. */
async function getJson(url: string): Promise<{ status: number; data: unknown }> {
  if (isNative) {
    const { CapacitorHttp } = await import('@capacitor/core');
    const res = await CapacitorHttp.get({
      url,
      headers: { Accept: 'application/json', 'User-Agent': OFF_USER_AGENT },
      connectTimeout: 15_000,
      readTimeout: 20_000,
    });
    let data: unknown = res.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch { data = null; }
    }
    return { status: res.status, data };
  }
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  return { status: res.status, data: res.ok ? await res.json() : null };
}

export async function lookupProduct(barcode: string): Promise<Product | null> {
  const url = `${OFF_BASE}/api/v2/product/${encodeURIComponent(barcode)}.json?fields=${FIELDS}`;
  const res = await getJson(url);
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) throw new Error(`Open Food Facts error ${res.status}`);
  const data = res.data as { status?: number; product?: any } | null;
  if (!data || data.status === 0 || !data.product) return null;
  const p = data.product;

  const tree = offToNodes(Array.isArray(p.ingredients) ? p.ingredients : []);
  const allergenTags: string[] = Array.isArray(p.allergens_tags) ? p.allergens_tags : [];
  const traceTags: string[] = Array.isArray(p.traces_tags) ? p.traces_tags.filter((t: unknown) => typeof t === 'string') : [];
  const nutriments = nutrimentsFromOff(p.nutriments ?? {});
  const ingredients = tree.length
    ? ingredientsFromOffNodes(tree, allergenTags, nutriments)
    : p.ingredients_text
      // OFF has the label text but couldn't parse it: use our own parser
      ? ingredientsFromText(p.ingredients_text, allergenTags, nutriments)
      : ingredientsFromOffNodes([], allergenTags);

  const servingGrams = typeof p.serving_quantity === 'number' ? p.serving_quantity
    : parseFloat(p.serving_quantity) || undefined;

  return {
    barcode: String(p.code ?? barcode),
    name: p.product_name || `Product ${barcode}`,
    brand: p.brands || undefined,
    imageUrl: p.image_front_small_url || p.image_front_url || undefined,
    servingGrams,
    servingText: servingWords(p.serving_size),
    ingredients,
    ingredientTree: tree.length ? tree : undefined,
    allergenTags,
    traceTags,
    ingredientsText: p.ingredients_text || undefined,
    nutriments,
    fetchedAt: Date.now(),
    source: 'off',
    micros: offMicros(p.nutriments),
  };
}

/** Open Food Facts' nutriments, per 100 g, as numbers. */
function nutrimentsFromOff(n: Record<string, unknown>): Nutriments {
  return {
    energyKcal100g: num(n['energy-kcal_100g']),
    fat100g: num(n.fat_100g),
    saturatedFat100g: num(n['saturated-fat_100g']),
    carbs100g: num(n.carbohydrates_100g),
    sugars100g: num(n.sugars_100g),
    fiber100g: num(n.fiber_100g),
    protein100g: num(n.proteins_100g),
    salt100g: num(n.salt_100g),
    polyols100g: num(n.polyols_100g),
    alcohol100g: num(n.alcohol_100g),
  };
}

// ---------- label text parser (manual entry, OCR later) ----------

// Stands in for a "2% or less of" phrase while the list is split (private-use characters).
const SMALL_MARK = '\uE000', SMALL_MARK_END = '\uE001';
const SMALL_AMOUNT_PHRASE = new RegExp(
  String.raw`\b(?:contains\s+)?(?:(?:less\s+than\s+)?\d+(?:\.\d+)?\s*%\s+or\s+less\s+of|less\s+than\s+\d+(?:\.\d+)?\s*%\s+of)` +
  String.raw`(?:\s+each)?(?:\s+of)?(?:\s+the\s+following)?(?:\s+ingredients)?\s*:?`, 'gi');

/**
 * Parse a label's ingredient statement into a tree. Splits only on top-level
 * separators (commas, semicolons, colons, sentence ends), so
 * "enriched flour (wheat flour, niacin, reduced iron)" stays one ingredient
 * with three sub-ingredients, and "and" never splits ("bread and butter
 * pickles", "soybean and/or canola oil"). A single-item parenthetical is an
 * annotation and stays in the name: "whey (milk)", "lecithin (soy)".
 * Returns the allergen words from a trailing "Contains: ..." statement.
 */
/** Start of a "may contain" / shared-facility statement on a label. */
export const TRACE_STATEMENT = /\b(?:may\s+contain|manufactured\s+(?:in|on)|processed\s+(?:in|on)|made\s+(?:in|on)\s+(?:a\s+)?(?:facility|shared|equipment))/i;

export function parseIngredientText(raw: string): { nodes: IngNode[]; declared: string[]; mayContain?: string } {
  let text = raw.replace(/\s+/g, ' ').trim().replace(/^ingredients?\s*:\s*/i, '');
  const declared: string[] = [];
  // "may contain..." / facility statements: kept apart as trace warnings
  let mayContain: string | undefined;
  const mayIdx = text.search(TRACE_STATEMENT);
  if (mayIdx >= 0) {
    mayContain = text.slice(mayIdx);
    text = text.slice(0, mayIdx);
    // a "Contains: ..." statement after the trace warning still belongs to the product
    const after = /[.;]\s*(contains\s*:.*)$/i.exec(mayContain);
    if (after) { text = `${text.replace(/[\s.;,]*$/, '')}. ${after[1]}`; mayContain = mayContain.slice(0, after.index); }
  }
  // allergen statement: "Contains: milk, soy." or a final "CONTAINS MILK AND SOY"
  const cm = /(?:^|[.;]\s*|\s)contains\s*:?\s+(?!(?:\d|less\b|one\b|two\b|no\b|added\b))([^()]*)$/i.exec(text);
  if (cm && (/contains\s*:/i.test(cm[0]) || /^[.;]/.test(cm[0].trim()) || cm.index === 0)) {
    declared.push(...cm[1].split(/,|;|\band\b|&/i).map(w => w.replace(/[.*]/g, '').trim()).filter(Boolean));
    text = text.slice(0, cm.index);
  }
  // "contains 2% or less of": each ingredient after it is at most that share
  text = text.replace(SMALL_AMOUNT_PHRASE, m => {
    const pct = /(\d+(?:\.\d+)?)\s*%/.exec(m);
    return `,${SMALL_MARK}${pct ? pct[1] : '2'}${SMALL_MARK_END},`;
  });

  const parse = (s: string): IngNode[] => {
    const items: string[] = [];
    let depth = 0, cur = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if ('([{'.includes(ch)) depth++;
      if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
      const sentenceEnd = ch === '.' && depth === 0 && !/\d/.test(s[i + 1] ?? '');
      if (depth === 0 && (ch === ',' || ch === ';' || ch === ':' || sentenceEnd)) { items.push(cur); cur = ''; continue; }
      cur += ch;
    }
    items.push(cur);
    const nodes: IngNode[] = [];
    let limit: number | undefined;
    const push = (node: IngNode) => nodes.push(limit != null ? { ...node, maxPct: limit } : node);
    for (const item of items) {
      const mark = new RegExp(`^\\s*${SMALL_MARK}([\\d.]+)${SMALL_MARK_END}\\s*$`).exec(item);
      if (mark) { limit = parseFloat(mark[1]); continue; }
      const t = item.trim().replace(/^(?:and|&)\s+/i, '').replace(/[*†‡]+/g, '').trim();
      if (!t) continue;
      const open = t.search(/[([{]/);
      if (open < 0) { push({ text: t, children: [] }); continue; }
      // find the matching close of the first group
      let d = 0, close = -1;
      for (let i = open; i < t.length; i++) {
        if ('([{'.includes(t[i])) d++;
        if (')]}'.includes(t[i])) { d--; if (d === 0) { close = i; break; } }
      }
      const inner = t.slice(open + 1, close < 0 ? undefined : close);
      const name = (t.slice(0, open) + ' ' + (close < 0 ? '' : t.slice(close + 1))).replace(/\s+/g, ' ').trim();
      const kids = parse(inner);
      if (kids.length <= 1 && !kids.some(k => k.children.length)) {
        push({ text: t.replace(/\s+/g, ' '), children: [] }); // annotation, keep in the name
      } else {
        push({ text: name || kids[0].text, children: name ? kids : kids.slice(1) });
      }
    }
    return nodes;
  };
  return { nodes: parse(text), declared, ...(mayContain ? { mayContain } : {}) };
}

/**
 * Groups a product "may contain" (traces / shared facility): from Open Food
 * Facts' trace tags and from a "may contain..." statement in the label text.
 * Groups the product actually contains are left out.
 */
export function traceGroups(p: Product): string[] {
  const tags = p.traceTags ?? [];
  const out = new Set([
    ...groupsForAllergenTags(tags),
    ...tags.flatMap(t => groupsForIngredient(t, '')),
  ]);
  if (p.ingredientsText) {
    const may = parseIngredientText(p.ingredientsText).mayContain;
    if (may) for (const g of groupsForIngredient('', may)) out.add(g);
  }
  const contained = new Set(p.ingredients.flatMap(i => i.groups));
  return [...out].filter(g => !contained.has(g));
}

function ingredientsFromText(ingredientsText: string, allergenTags: string[] = [], nutriments?: Nutriments): IngredientInfo[] {
  const { nodes, declared } = parseIngredientText(ingredientsText);
  const leaves = flattenNodes(nodes, estimateTree(nodes, panelOf(nutriments)));
  const ingredients: IngredientInfo[] = leaves.map((l, i) => ({
    id: slug(l.node.text), text: l.node.text, rank: i, massFrac: l.frac,
    groups: l.groups, estimateSource: l.source,
  }));
  addDeclared(ingredients, [
    ...declared.flatMap(w => groupsForIngredient('', w)),
    ...groupsForAllergenTags(allergenTags),
  ]);
  return ingredients;
}

/** Build a Product from a hand-typed ingredient list (OCR/manual fallback). */
export function productFromManualEntry(barcode: string, name: string, ingredientsText: string): Product {
  return {
    barcode: barcode || `manual:${Date.now()}`,
    name: name || 'Manual entry',
    ingredients: ingredientsFromText(ingredientsText), allergenTags: [], ingredientsText,
    nutriments: {}, fetchedAt: Date.now(), source: 'manual',
  };
}

/** Whether a product has an ingredient list (not just declared allergens). */
export function hasIngredientList(p: Product): boolean {
  return p.ingredients.some(i => !i.id.startsWith('allergen:')) || !!p.ingredientsText;
}

/**
 * Add the ingredient list the person copied or photographed from the label to a
 * product Open Food Facts has no list for. Its declared allergens are kept.
 */
export function withLabelText(p: Product, ingredientsText: string): Product {
  return {
    ...p, ingredientsText, ingredientTree: undefined,
    ingredients: ingredientsFromText(ingredientsText, p.allergenTags, p.nutriments),
    source: 'manual', fetchedAt: Date.now(),
  };
}

/** Re-derive a stored product's ingredient groups and amounts with the current mapping and estimator. */
export function regroupProduct(p: Product): Product {
  if (p.ingredientTree?.length) return { ...p, ingredients: ingredientsFromOffNodes(p.ingredientTree, p.allergenTags, p.nutriments) };
  if (p.source === 'manual' && p.ingredientsText) return { ...p, ingredients: ingredientsFromText(p.ingredientsText, p.allergenTags, p.nutriments) };
  // Older OFF cache entries kept only the flattened list: re-map each entry in place.
  const ingredients = p.ingredients.filter(i => !i.id.startsWith('allergen:'))
    .map(i => ({ ...i, groups: groupsForIngredient(i.id.startsWith('text:') ? '' : i.id, i.text) }));
  addDeclared(ingredients, groupsForAllergenTags(p.allergenTags));
  return { ...p, ingredients };
}

/** Grams of each trigger group in a given portion of a product. */
export function exposuresForPortion(product: Product, portionGrams: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const ing of product.ingredients) {
    const grams = ing.massFrac * portionGrams;
    for (const grp of ing.groups) {
      out[grp] = (out[grp] ?? 0) + grams;
    }
  }
  return out;
}
