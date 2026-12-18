// Trigger groups for generic foods from USDA FoodData Central, by name.
//
// USDA names a food by what it is ("Bread, white, commercially prepared"),
// not by its ingredients, so the label patterns in triggers.ts miss foods
// whose name never says the ingredient: bread never says wheat. These extra
// rules apply only to USDA foods, so scanned products map exactly as before
// and MAPPING_VERSION doesn't change.
//
// Kept to foods that nearly always contain the group. A wrong "contains" here
// would blame a food for nothing; a missed one only leaves it unknown.

import { groupsForIngredient } from './triggers';

const GLUTEN_FOODS = new RegExp(String.raw`\b(?:bread|breads|bagels?|buns?|rolls?|croissants?|muffins?|biscuits?|crackers?|pretzels?|pasta|spaghetti|macaroni|noodles?|lasagna|ravioli|tortellini|gnocchi|couscous|bulgur|pizza|cakes?|cupcakes?|cookies?|brownies?|doughnuts?|donuts?|pies?|pastry|pastries|danish|waffles?|pancakes?|crepes?|croutons?|stuffing|bread ?crumbs?|graham|pita|naan|dumplings?|wontons?|pot ?stickers?|egg rolls?|sandwich(?:es)?|cheeseburgers?|hamburgers?|hot ?dogs?|burritos?|wraps?|crust|french toast|cereal bars?|beer|ale|lager|soy sauce)\b`, 'i');
// Made without wheat, or with "flour" meaning corn or rice.
const NOT_GLUTEN = /gluten.?free|\b(?:chicken|turkey|breast|beef|ham|pork|veal|lamb|bologna),? rolls?\b|\b(?:rice|corn|potato|sweet potato|shirataki|glass|cellophane|bean thread|konjac) (?:noodles?|crackers?|cakes?|pasta|tortillas?)\b|\b(?:noodles?|crackers?|cakes?|pasta|tortillas?), (?:rice|corn|potato)\b|\bcorn tortillas?\b|\brice cakes?\b|\bsushi\b|\bnon.?alcoholic\b|\bginger ale\b|\broot beer\b|\bpie filling\b|\bpie, crust removed\b/i;

const MILK_FOODS = /\b(?:cheeses?|cheesecake|yogh?urts?|ice cream|ice milk|frozen yogh?urt|pudding|custard|kefir|milkshakes?|eggnog|latte|cappuccino|mocha|alfredo|queso|ricotta|mozzarella|parmesan|cheddar|brie|feta|gouda|provolone)\b/i;
// "Pudding, rice" contains milk; plant-based cheeses and milks don't.
const NOT_MILK = /\b(?:soy|soya|rice|almond|oat|coconut|cashew|vegan|imitation|non.?dairy|dairy.?free|plant.?based|nondairy) (?:cheese|yogh?urt|ice cream|frozen dessert|milk|beverage)\b|\b(?:cheese|yogh?urt|milk|ice cream), (?:soy|almond|rice|oat|coconut|cashew|imitation|non.?dairy|vegan)\b|\bcream of tartar\b|\bcoconut cream\b|\bpeanut butter\b|\bcocoa butter\b/i;

const EGG_FOODS = /\b(?:egg noodles?|custard|meringue|quiche|frittata|omelets?|omelettes?|souffle|eggnog|french toast|mayonnaise|aioli|hollandaise|egg salad)\b/i;
const NOT_EGG = /\begg.?free\b|\beggless\b|\bvegan mayonnaise\b|\begg substitute, .*egg.?free\b/i;

const CAFFEINE_FOODS = /\b(?:coffee|espresso|tea|colas?|energy drinks?|matcha)\b/i;
const NOT_CAFFEINE = /\bdecaf|\bherbal\b|\bherb tea\b|\bcaffeine.?free\b|\bchamomile\b|\brooibos\b|\bpeppermint tea\b|\bcoffee substitute\b|\btea, (?:herb|chamomile)\b/i;

const ALCOHOL_FOODS = /\b(?:wine|beer|ale|lager|vodka|whiskey|whisky|gin|rum|tequila|brandy|liqueur|cocktail|margarita|martini|sake|cider, hard|hard cider|daiquiri|mojito|sangria|mimosa)\b/i;
const NOT_ALCOHOL = /\bnon.?alcoholic\b|\balcohol.?free\b|\broot beer\b|\bginger ale\b|\bwine vinegar\b|\bcooking wine\b|\bginger\b(?! beer)|\brum extract\b/i;

const sorted = (s: Set<string>) => [...s].sort();

/**
 * Groups a USDA food contains, from its name: the label patterns, plus the
 * rules above for foods whose names don't name the ingredient.
 */
export function usdaNameGroups(name: string): string[] {
  const n = name.toLowerCase();
  const out = new Set(groupsForIngredient('', n));
  if (GLUTEN_FOODS.test(n) && !NOT_GLUTEN.test(n)) out.add('gluten');
  if (NOT_GLUTEN.test(n) && !/\b(?:wheat|flour|barley|rye|bread|bun)\b/.test(n.replace(/\b(?:rice|corn|potato) flour\b/g, ''))) out.delete('gluten');
  if (MILK_FOODS.test(n) && !NOT_MILK.test(n)) out.add('milk');
  if (NOT_MILK.test(n) && !/\b(?:with|and) (?:milk|cheese|cream|butter)\b|\bmilk chocolate\b/.test(n)) out.delete('milk');
  if (EGG_FOODS.test(n) && !NOT_EGG.test(n)) out.add('egg');
  if (NOT_EGG.test(n)) out.delete('egg');
  if (CAFFEINE_FOODS.test(n) && !NOT_CAFFEINE.test(n)) out.add('caffeine');
  if (NOT_CAFFEINE.test(n)) out.delete('caffeine');
  if (ALCOHOL_FOODS.test(n) && !NOT_ALCOHOL.test(n)) out.add('alcohol');
  if (NOT_ALCOHOL.test(n)) out.delete('alcohol');
  // Beer and ale are made with barley.
  if (out.has('alcohol') && /\b(?:beer|ale|lager)\b/.test(n) && !/gluten.?free/.test(n)) out.add('gluten');
  return sorted(out);
}

/**
 * One ingredient of a USDA survey dish: its grams in the recipe and its
 * groups, either as a list (all of it) or as each group's share of it (an
 * ingredient that is itself a dish, like scrambled egg made with oil).
 */
export interface DishPart { grams: number; groups: string[] | Record<string, number> }

/**
 * Share of a dish's mass in each group (0-1), from its ingredients' grams.
 * A group with any ingredient in it is kept, however small its share: a
 * dish with a little butter does contain milk.
 */
export function groupFractions(parts: DishPart[]): Record<string, number> {
  const total = parts.reduce((a, p) => a + (p.grams > 0 ? p.grams : 0), 0);
  const out: Record<string, number> = {};
  if (!(total > 0)) return out;
  for (const p of parts) {
    if (!(p.grams > 0)) continue;
    const shares = Array.isArray(p.groups) ? Object.fromEntries(p.groups.map(g => [g, 1])) : p.groups;
    for (const [g, share] of Object.entries(shares)) if (share > 0) out[g] = (out[g] ?? 0) + p.grams * Math.min(1, share) / total;
  }
  for (const g of Object.keys(out)) out[g] = Math.min(1, Math.round(out[g] * 1000) / 1000) || 0.001;
  return out;
}

/** A single food: every group it contains makes up all of it. */
export function wholeFood(groups: string[]): Record<string, number> {
  return Object.fromEntries(groups.map(g => [g, 1]));
}
