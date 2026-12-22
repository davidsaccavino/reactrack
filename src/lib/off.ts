// Open Food Facts client + normalization into our Product shape.
import type { Product, IngredientInfo } from '../types';
import { servingWords } from './servings';
import { groupsForIngredient, groupsForAllergenTags, GROUP_LABEL } from './triggers';
import { estimateMassFractions } from './massEstimate';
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
  percent?: number;
  rank?: number;
  ingredients?: OffIngredient[]; // nested sub-ingredients
}

/** One node of an ingredient list, possibly with sub-ingredients. */
export interface IngNode {
  id?: string;        // OFF taxonomy id, when known
  text: string;
  percent?: number;   // OFF percent / percent_estimate (0-100)
  children: IngNode[];
}

function offToNodes(list: OffIngredient[]): IngNode[] {
  return list.map(i => ({
    id: i.id,
    text: i.text || (i.id ?? '').replace(/^[a-z]{2}:/, '').replace(/-/g, ' '),
    percent: typeof i.percent === 'number' ? i.percent
      : typeof i.percent_estimate === 'number' ? i.percent_estimate : undefined,
    children: Array.isArray(i.ingredients) ? offToNodes(i.ingredients) : [],
  }));
}

interface Leaf { node: IngNode; groups: string[]; frac?: number }

/**
 * Flatten to leaves (only leaves carry mass). A compound ingredient's own
 * groups go to its first leaf when none of its leaves already carries them,
 * so "enriched flour (niacin, reduced iron)" still counts as gluten while
 * "milk chocolate (sugar, cocoa butter, milk)" doesn't smear milk over sugar.
 * With parentFrac set, mass is split hierarchically with the rank model.
 */
function flattenNodes(nodes: IngNode[], parentFrac?: number): Leaf[] {
  const fr = parentFrac == null ? undefined : estimateMassFractions(nodes.map(n => n.text)).fracs;
  const out: Leaf[] = [];
  nodes.forEach((n, i) => {
    const own = groupsForIngredient(n.id ?? '', n.text);
    const frac = fr ? fr[i] * parentFrac! : undefined;
    if (!n.children.length) { out.push({ node: n, groups: own, frac }); return; }
    const leaves = flattenNodes(n.children, frac);
    if (!leaves.length) { out.push({ node: n, groups: own, frac }); return; }
    const missing = own.filter(g => !leaves.some(l => l.groups.includes(g)));
    if (missing.length) leaves[0].groups = [...new Set([...leaves[0].groups, ...missing])];
    out.push(...leaves);
  });
  return out;
}

/** Add declared allergens (OFF tags, a label's "Contains:" line) that no
 * ingredient matched, as a small trace so the group isn't missed. */
function addDeclared(ingredients: IngredientInfo[], declaredGroups: string[]) {
  const covered = new Set(ingredients.flatMap(i => i.groups));
  for (const tg of new Set(declaredGroups)) {
    if (covered.has(tg)) continue;
    ingredients.push({
      id: `allergen:${tg}`, text: `(declared allergen: ${GROUP_LABEL[tg] ?? tg})`, rank: ingredients.length,
      massFrac: 0.005, groups: [tg], estimateSource: 'rank-model',
    });
  }
}

const slug = (t: string) => `text:${t.toLowerCase().replace(/\s+/g, '-')}`;

function ingredientsFromOffNodes(nodes: IngNode[], allergenTags: string[]): IngredientInfo[] {
  const leaves = flattenNodes(nodes);
  const texts = leaves.map(l => l.node.text);
  const { fracs, sources } = estimateMassFractions(texts, leaves.map(l => l.node.percent));
  const ingredients: IngredientInfo[] = leaves.map((l, i) => ({
    id: l.node.id ?? slug(texts[i]),
    text: texts[i],
    rank: i,
    percentEstimate: l.node.percent,
    massFrac: fracs[i] ?? 0,
    groups: l.groups,
    estimateSource: sources[i] ?? 'rank-model',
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
  const ingredients = tree.length
    ? ingredientsFromOffNodes(tree, allergenTags)
    : p.ingredients_text
      // OFF has the label text but couldn't parse it: use our own parser
      ? ingredientsFromText(p.ingredients_text, allergenTags)
      : ingredientsFromOffNodes([], allergenTags);

  const n = p.nutriments ?? {};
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
    nutriments: {
      energyKcal100g: n['energy-kcal_100g'],
      fat100g: n.fat_100g,
      saturatedFat100g: n['saturated-fat_100g'],
      carbs100g: n.carbohydrates_100g,
      sugars100g: n.sugars_100g,
      fiber100g: n.fiber_100g,
      protein100g: n.proteins_100g,
      salt100g: n.salt_100g,
      polyols100g: n.polyols_100g,
      alcohol100g: n.alcohol_100g,
    },
    fetchedAt: Date.now(),
    source: 'off',
    micros: offMicros(p.nutriments),
  };
}

// ---------- label text parser (manual entry, OCR later) ----------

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
  text = text.replace(SMALL_AMOUNT_PHRASE, ',');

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
    for (const item of items) {
      const t = item.trim().replace(/^(?:and|&)\s+/i, '').replace(/[*†‡]+/g, '').trim();
      if (!t) continue;
      const open = t.search(/[([{]/);
      if (open < 0) { nodes.push({ text: t, children: [] }); continue; }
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
        nodes.push({ text: t.replace(/\s+/g, ' '), children: [] }); // annotation, keep in the name
      } else {
        nodes.push({ text: name || kids[0].text, children: name ? kids : kids.slice(1) });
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

function ingredientsFromText(ingredientsText: string, allergenTags: string[] = []): IngredientInfo[] {
  const { nodes, declared } = parseIngredientText(ingredientsText);
  const leaves = flattenNodes(nodes, 1);
  const ingredients: IngredientInfo[] = leaves.map((l, i) => ({
    id: slug(l.node.text), text: l.node.text, rank: i, massFrac: l.frac ?? 0,
    groups: l.groups, estimateSource: 'rank-model',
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
    ingredients: ingredientsFromText(ingredientsText, p.allergenTags),
    source: 'manual', fetchedAt: Date.now(),
  };
}

/** Re-derive a stored product's ingredient groups with the current mapping. */
export function regroupProduct(p: Product): Product {
  if (p.ingredientTree?.length) return { ...p, ingredients: ingredientsFromOffNodes(p.ingredientTree, p.allergenTags) };
  if (p.source === 'manual' && p.ingredientsText) return { ...p, ingredients: ingredientsFromText(p.ingredientsText, p.allergenTags) };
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
