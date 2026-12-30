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
const NOT_GLUTEN = /gluten.?free|\b(?:chicken|turkey|breast|beef|ham|pork|veal|lamb|bologna),? rolls?\b|\b(?:rice|corn|potato|sweet potato|shirataki|glass|cellophane|bean thread|konjac) (?:noodles?|crackers?|cakes?|pasta|tortillas?)\b|\b(?:noodles?|crackers?|cakes?|pasta|tortillas?), (?:rice|corn|potato)\b|\bcorn tortillas?\b|\brice cakes?\b|\bsushi\b|\bginger (?:ale|beer)\b|\broot beer\b|\bpie filling\b|\bpie, crust removed\b/i;

const MILK_FOODS = /\b(?:cheeses?|cheesecake|yogh?urts?|ice creams?|ice milk|frozen yogh?urt|pudding|custard|kefir|milkshakes?|eggnog|latte|cappuccino|mocha|alfredo|queso|ricotta|mozzarella|parmesan|cheddar|brie|feta|gouda|provolone)\b/i;
// "Pudding, rice" contains milk; plant-based cheeses and milks don't.
const NOT_MILK = /\b(?:soy|soya|rice|almond|oat|coconut|cashew|vegan|imitation|non.?dairy|dairy.?free|plant.?based|nondairy) (?:cheese|yogh?urt|ice cream|frozen dessert|milk|beverage)\b|\b(?:cheese|yogh?urt|milk|ice cream), (?:soy|almond|rice|oat|coconut|cashew|imitation|non.?dairy|vegan)\b|\bcream of tartar\b|\bcoconut cream\b|\bpeanut butter\b|\bcocoa butter\b/i;

const EGG_FOODS = /\b(?:egg noodles?|custard|meringue|quiche|frittata|omelets?|omelettes?|souffle|eggnog|french toast|mayonnaise|aioli|hollandaise|egg salad)\b/i;
const NOT_EGG = /\begg.?free\b|\beggless\b|\bvegan mayonnaise\b|\begg substitute, .*egg.?free\b/i;

const CAFFEINE_FOODS = /\b(?:coffee|espresso|tea|colas?|energy drinks?|matcha)\b/i;
const NOT_CAFFEINE = /\bdecaf|\bherbal\b|\bherb tea\b|\bcaffeine.?free\b|\b(?:no|without) caffeine\b|\bchamomile\b|\brooibos\b|\bpeppermint tea\b|\bcoffee substitute\b|\btea, (?:herb|chamomile)\b/i;

const ALCOHOL_FOODS = /\b(?:wine|beer|ale|lager|malt liquor|vodka|whiskey|whisky|scotch|bourbon|gin|rum|tequila|brandy|cognac|liqueur|cocktail|margarita|martini|sake|cider, hard|hard cider|daiquiri|mojito|sangria|mimosa)\b/i;
// Not drinks with alcohol in them: alcohol-free versions, sodas, vinegar,
// extracts, and "cocktail" or "mix" meaning a juice drink, a sauce or a
// mixer ("Fruit cocktail", "Cocktail sauce", "Whiskey sour mix").
const NOT_ALCOHOL = /\bnon.?alcoholic\b|\balcohol.?free\b|\broot beer\b|\bginger ale\b|\bvinegar\b|\bcooking wine\b|\bginger\b(?! beer)|\brum extract\b|\b(?:fruit|juice|shrimp|crab|seafood) cocktail\b|\bcocktail (?:sauce|mix)\b|\bsauce, cocktail\b|\b(?:sour|margarita|daiquiri|colada|bloody mary|cocktail|drink) mix\b|\bmixers?\b/i;
// Said outright: "Alcoholic beverage, ..." (not "non-alcoholic").
const SAYS_ALCOHOLIC = /(?<!non[\s-]?)\balcoholic\b/i;
// Beer and its kin are brewed from barley or wheat malt, and keep the gluten,
// alcohol-free beer included (Coeliac UK: beers, lagers, stouts and ales
// contain gluten unless labelled gluten free). Distilling leaves it behind:
// spirits, malt whisky included, are gluten free, as are wine and cider
// (Coeliac UK, "Alcohol"), so none of those get gluten here.
const BREWED_FROM_GRAIN = /\b(?:beer|ale|lager|stout|malt liquor|malt beverage|malt beer)\b/i;
// Sulfites: wine and cider nearly always hold more than 10 ppm, the level at
// which a label must declare them (FDA 21 CFR 101.100(a)(4); TTB 27 CFR
// 4.32(e) for wine), and wine is the main drink source (Vally & Misso 2012,
// Gastroenterol Hepatol Bed Bench 5:16).
const SULFITE_DRINKS = /\b(?:wines?|champagne|prosecco|sangria|vermouth|sherry|port wine|marsala|cider, hard|hard cider|wine cooler|spritzer|mimosa)\b/i;
// Excess fructose in drinks (Monash University, as summarised by FODMAP
// Everyday, "Drinking alcohol on the low FODMAP diet"): rum, tested down to
// 10 ml, and sweet dessert wines such as port or marsala. Not a mixed list
// like "distilled, all (gin, rum, vodka, whiskey)".
const FRUCTOSE_DRINKS = /\brum\b(?!,? (?:vodka|whiskey))|\bwine, dessert, sweet\b|\b(?:dessert|sweet|late harvest|ice) wine\b|\blate harvest\b|\bport wine\b|\bmarsala\b/i;
// Hard cider is made from apples, a source of excess fructose and sorbitol
// (Muir et al. 2009; Barrett & Gibson 2012); brewing yeast doesn't ferment
// sorbitol, so it stays. From the apple, not a measured cider figure.
const APPLE_DRINKS = /\b(?:cider, hard|hard cider)\b/i;

// FODMAP subgroups by USDA name (sources in triggers.ts). Lactose: the
// dairy foods that are sources of it, not hard cheese or butter.
const LACTOSE_FOODS = /\b(?:milks?|yogh?urts?|ice creams?|ice milk|frozen yogh?urt|puddings?|custards?|kefir|milkshakes?|shakes?|eggnog|latte|cappuccino|mocha|cream|creamer|half and half|buttermilk|whey|ricotta|cottage|cream cheese|mascarpone|neufchatel|queso fresco|alfredo|cheese sauce|macaroni and cheese|mac and cheese|fondue|cheesecake|evaporated|condensed)\b/i;
const NOT_LACTOSE = /\blactose.?(?:free|reduced)|\blactaid\b|\bghee\b|\bbutter\b(?!milk)|\bcheese, (?:cheddar|parmesan|swiss|gouda|gruyere|edam|provolone|romano|blue|brie|camembert|mozzarella|monterey|colby|muenster|fontina|feta|limburger|roquefort|tilsit|caraway|gjetost|port de salut)\b|\bcream of tartar\b|\bice cream cones?\b/i;
// Wheat, rye and barley foods are fructan sources, apart from those brewed
// or fermented long enough to break the fructans down, and pure gluten.
const NOT_FRUCTANS = /\b(?:beer|ale|lager|stout|malt liquor|malt beverage|soy sauce|(?<!includes )sourdough|seitan|wheat gluten|gluten, wheat|miso)\b/i;
// Edible-podded peas (snow peas) are a mannitol source.
const MANNITOL_NAMES = /\bpeas, edible.podded\b/i;
const SORBITOL_NAMES = /\blitchis?\b|\blongans?\b/i;
// Named after a fruit without being one.
const NOT_THE_FRUIT = /\b(?:prickly pears?|rose.apples?|custard.apples?|sugar.apples?|seeds?, watermelon|watermelon seeds?|balsam.pear|pear, balsam)\b/i;
// Ripened cheeses and preserved fish are histamine sources (Maintz & Novak 2007).
const HISTAMINE_FOODS = /\bcheese, (?:cheddar|parmesan|swiss|gouda|gruyere|edam|provolone|romano|blue|brie|camembert|fontina|limburger|roquefort|muenster|tilsit)\b|\bfish\b.*\b(?:canned|smoked|pickled|dried|salted|kippered)\b|\b(?:tuna|herring|salmon)\b.*\b(?:canned|smoked|pickled|kippered)\b|\bsausage\b.*\bdry\b/i;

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
  if (SAYS_ALCOHOLIC.test(n) && !/\bmix\b/.test(n)) out.add('alcohol');
  // drinks: what survives into the glass (sources above)
  const drinkLike = out.has('alcohol') || /\b(?:beer|wine|malt beverage)\b.*\bnon.?alcoholic|\bnon.?alcoholic\b.*\b(?:beer|wine)\b/.test(n);
  if (drinkLike && BREWED_FROM_GRAIN.test(n) && !/gluten.?free|root beer|ginger beer/.test(n)) out.add('gluten');
  if (drinkLike && SULFITE_DRINKS.test(n) && !/vinegar/.test(n)) out.add('sulfites');
  if (out.has('alcohol') && FRUCTOSE_DRINKS.test(n)) out.add('fructose');
  if (out.has('alcohol') && APPLE_DRINKS.test(n)) for (const g of ['fructose', 'sorbitol', 'polyols']) out.add(g);
  // FODMAP subgroups
  if (out.has('milk') && LACTOSE_FOODS.test(n)) out.add('lactose');
  if (!out.has('milk') || NOT_LACTOSE.test(n)) out.delete('lactose');
  if (out.has('gluten') && !NOT_FRUCTANS.test(n)) out.add('fructans');
  if (NOT_FRUCTANS.test(n) && !/\b(?:onions?|garlic|leeks?|shallots?|inulin|chicory|artichokes?)\b/.test(n)) out.delete('fructans');
  if (!out.has('gluten') && out.has('fructans') && NOT_GLUTEN.test(n) && !/\b(?:onions?|garlic|leeks?|shallots?|inulin|chicory|artichokes?|wheat|rye|barley)\b/.test(n)) out.delete('fructans');
  if (NOT_THE_FRUIT.test(n)) for (const g of ['fructose', 'sorbitol', 'mannitol', 'polyols']) out.delete(g);
  if (MANNITOL_NAMES.test(n)) out.add('mannitol');
  if (SORBITOL_NAMES.test(n)) out.add('sorbitol');
  if (out.has('sorbitol') || out.has('mannitol')) out.add('polyols');
  if (HISTAMINE_FOODS.test(n)) out.add('histamine');
  for (const g of groupsRuledOutByName(n)) out.delete(g);
  return sorted(out);
}

/**
 * Groups a food's name rules out even when USDA's recipe for it lists them.
 * Hard seltzer: in the US its alcohol is usually fermented from cane sugar,
 * and the big brands (Truly, White Claw, High Noon, US Bud Light Seltzer)
 * are gluten free (Celiac.com, "Which alcoholic seltzers are gluten-free?",
 * 2021, updated 2023), though USDA's survey recipe makes it partly from a
 * malt beverage. A malt-based one would say so by name ("malt seltzer").
 */
export function groupsRuledOutByName(name: string): string[] {
  const n = name.toLowerCase();
  if (/\bhard seltzer\b/.test(n) && !/\bmalt\b/.test(n)) return ['gluten', 'fructans'];
  return [];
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
