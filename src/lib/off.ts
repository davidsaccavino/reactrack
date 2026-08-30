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

/** Flatten OFF's nested ingredient tree, preserving order. Sub-ingredients
 * are kept (they matter for triggers) but only leaf nodes carry mass. */
function flattenIngredients(list: OffIngredient[], out: OffIngredient[] = []): OffIngredient[] {
  for (const ing of list) {
    if (ing.ingredients?.length) {
      flattenIngredients(ing.ingredients, out);
    } else {
      out.push(ing);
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

  const texts = flat.map(i => i.text || (i.id ?? '').replace(/^[a-z]{2}:/, '').replace(/-/g, ' '));
  const offPercents = flat.map(i =>
    typeof i.percent === 'number' ? i.percent :
    typeof i.percent_estimate === 'number' ? i.percent_estimate : undefined
  );
  const { fracs, sources } = estimateMassFractions(texts, offPercents);

  const allergenTags: string[] = Array.isArray(p.allergens_tags) ? p.allergens_tags : [];

  const ingredients: IngredientInfo[] = flat.map((ing, i) => ({
    id: ing.id ?? `text:${texts[i].toLowerCase().replace(/\s+/g, '-')}`,
    text: texts[i],
    rank: i,
    percentEstimate: offPercents[i],
    massFrac: fracs[i] ?? 0,
    groups: groupsForIngredient(ing.id ?? '', texts[i]),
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

/** Build a Product from a hand-typed ingredient list (OCR/manual fallback). */
export function productFromManualEntry(barcode: string, name: string, ingredientsText: string): Product {
  const texts = ingredientsText
    .split(/[,;]|\band\b/i)
    .map(s => s.replace(/\(.*?\)/g, ' ').trim())
    .filter(Boolean);
  const { fracs, sources } = estimateMassFractions(texts);
  const ingredients: IngredientInfo[] = texts.map((t, i) => ({
    id: `text:${t.toLowerCase().replace(/\s+/g, '-')}`,
    text: t, rank: i, massFrac: fracs[i], groups: groupsForIngredient('', t),
    estimateSource: sources[i],
  }));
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
