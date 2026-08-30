// Open Food Facts client + normalization into our Product shape.
import type { Product, IngredientInfo } from '../types';
import { groupsForIngredient, groupsForAllergenTags } from './triggers';
import { estimateMassFractions } from './massEstimate';

const OFF_BASE = 'https://world.openfoodfacts.org';

// OFF asks for a descriptive User-Agent; browsers won't let us set UA, but
// they accept app identification via a custom param-free polite usage.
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

interface FlatIngredient {
  ing: OffIngredient;
  /** Enclosing compound ingredients, outermost first. */
  ancestors: OffIngredient[];
}

/** Flatten OFF's nested ingredient tree, preserving order. Only leaf nodes
 * carry mass (so totals stay at 100%), but each leaf remembers its
 * ancestors: a compound ingredient's own trigger groups ("chocolate chips"
 * → cocoa) must not be lost just because it was broken into parts. */
function flattenIngredients(
  list: OffIngredient[],
  ancestors: OffIngredient[] = [],
  out: FlatIngredient[] = []
): FlatIngredient[] {
  for (const ing of list) {
    if (ing.ingredients?.length) {
      flattenIngredients(ing.ingredients, [...ancestors, ing], out);
    } else {
      out.push({ ing, ancestors });
    }
  }
  return out;
}

export async function lookupProduct(barcode: string): Promise<Product | null> {
  const url = `${OFF_BASE}/api/v2/product/${encodeURIComponent(barcode)}.json?fields=${FIELDS}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Open Food Facts error ${res.status}`);
  const data = await res.json();
  if (data.status === 0 || !data.product) return null;
  const p = data.product;

  const rawIngredients: OffIngredient[] = Array.isArray(p.ingredients) ? p.ingredients : [];
  const flat = flattenIngredients(rawIngredients);

  const displayText = (i: OffIngredient) =>
    i.text || (i.id ?? '').replace(/^[a-z]{2}:/, '').replace(/-/g, ' ');
  const texts = flat.map(f => displayText(f.ing));
  const offPercents = flat.map(f =>
    typeof f.ing.percent === 'number' ? f.ing.percent :
    typeof f.ing.percent_estimate === 'number' ? f.ing.percent_estimate : undefined
  );
  const { fracs, sources } = estimateMassFractions(texts, offPercents);

  const allergenTags: string[] = Array.isArray(p.allergens_tags) ? p.allergens_tags : [];

  const ingredients: IngredientInfo[] = flat.map(({ ing, ancestors }, i) => ({
    id: ing.id ?? `text:${texts[i].toLowerCase().replace(/\s+/g, '-')}`,
    text: ancestors.length ? `${texts[i]} (in ${displayText(ancestors[ancestors.length - 1])})` : texts[i],
    rank: i,
    percentEstimate: offPercents[i],
    massFrac: fracs[i] ?? 0,
    groups: unionGroups(
      groupsForIngredient(ing.id ?? '', texts[i]),
      ...ancestors.map(a => groupsForIngredient(a.id ?? '', displayText(a)))
    ),
    estimateSource: sources[i] ?? 'rank-model',
  }));

  // Allergen tags can imply groups not caught by text matching (e.g. cryptic
  // derivatives). Attach them to the first matching ingredient, or as a
  // zero-rank trace if no ingredient matched.
  const tagGroups = groupsForAllergenTags(allergenTags);
  const covered = new Set(ingredients.flatMap(i => i.groups));
  for (const tg of tagGroups) {
    if (!covered.has(tg)) {
      ingredients.push({
        id: `allergen:${tg}`, text: `(declared allergen: ${tg})`, rank: ingredients.length,
        massFrac: 0.005, groups: [tg], estimateSource: 'rank-model',
      });
    }
  }

  const n = p.nutriments ?? {};
  const servingGrams = typeof p.serving_quantity === 'number' ? p.serving_quantity
    : parseFloat(p.serving_quantity) || undefined;

  return {
    barcode: String(p.code ?? barcode),
    name: p.product_name || `Product ${barcode}`,
    brand: p.brands || undefined,
    imageUrl: p.image_front_small_url || p.image_front_url || undefined,
    servingGrams,
    ingredients,
    allergenTags,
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
    },
    fetchedAt: Date.now(),
    source: 'off',
  };
}

const unionGroups = (...lists: string[][]): string[] => [...new Set(lists.flat())];

/** Split an ingredient list on separators that sit outside any bracket, so
 * "flour (wheat, niacin), sugar" yields two items rather than three. */
function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === ',' || ch === ';')) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out
    // " and " only separates when there's no bracket group to confuse it
    .flatMap(s => (/[([]/.test(s) ? [s] : s.split(/\band\b/i)))
    .map(s => s.trim())
    .filter(Boolean);
}

/** Peel one bracket level: "chips (sugar, cocoa)" → parent + sub-ingredients. */
function splitSubIngredients(item: string): { parent: string; children: string[] } {
  let depth = 0;
  let parent = '';
  let inner = '';
  for (const ch of item) {
    if (ch === '(' || ch === '[') {
      depth++;
      if (depth === 1) continue; // drop the outermost bracket itself
    } else if (ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) { inner += ', '; continue; }
    }
    if (depth === 0) parent += ch; else inner += ch;
  }
  return { parent: parent.replace(/\s+/g, ' ').trim(), children: splitTopLevel(inner) };
}

interface Leaf { text: string; ancestors: string[] }

/** Recursively resolve an item to its leaf sub-ingredients, remembering the
 * compound ingredients they came from. */
function leavesOf(item: string, ancestors: string[] = []): Leaf[] {
  const { parent, children } = splitSubIngredients(item);
  if (!children.length) return parent ? [{ text: parent, ancestors }] : [];
  const next = parent ? [...ancestors, parent] : ancestors;
  return children.flatMap(c => leavesOf(c, next));
}

/** Build a Product from a hand-typed ingredient list (OCR/manual fallback).
 * Parenthesized sub-ingredients are kept as their own entries — they carry
 * real trigger signal ("emulsifier (soy lecithin)" is a soy exposure) even
 * though they sit at the trace end of the list. */
export function productFromManualEntry(barcode: string, name: string, ingredientsText: string): Product {
  const items = splitTopLevel(ingredientsText);
  // Label order describes the top-level items, so rank them by their own
  // names; a compound item then splits its mass across its parts.
  const topNames = items.map(it => splitSubIngredients(it).parent || it);
  const { fracs, sources } = estimateMassFractions(topNames);

  const ingredients: IngredientInfo[] = [];
  items.forEach((item, i) => {
    const leaves = leavesOf(item);
    if (!leaves.length) return;
    const share = leaves.length > 1
      ? estimateMassFractions(leaves.map(l => l.text)).fracs
      : [1];
    leaves.forEach((leaf, j) => {
      ingredients.push({
        id: `text:${leaf.text.toLowerCase().replace(/\s+/g, '-')}`,
        text: leaf.ancestors.length
          ? `${leaf.text} (in ${leaf.ancestors[leaf.ancestors.length - 1]})`
          : leaf.text,
        rank: ingredients.length,
        massFrac: (fracs[i] ?? 0) * (share[j] ?? 0),
        groups: unionGroups(
          groupsForIngredient('', leaf.text),
          ...leaf.ancestors.map(a => groupsForIngredient('', a))
        ),
        estimateSource: sources[i],
      });
    });
  });
  return {
    barcode: barcode || `manual:${Date.now()}`,
    name: name || 'Manual entry',
    ingredients, allergenTags: [], ingredientsText,
    nutriments: {}, fetchedAt: Date.now(), source: 'manual',
  };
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
