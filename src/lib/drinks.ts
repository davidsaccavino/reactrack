// Drinks, logged like foods. Each drink is a USDA food from the bundled list,
// so the engine tags what survives into the glass from the food's name
// (lib/foodGroups.ts): gluten in beer, histamine and sulfites in wine,
// apple sugars in cider, fructose in rum and sweet wine. Distilled spirits
// carry none of those, so a mixer is logged beside them as a food of its own.
//
// The alcohol itself is counted once, as a day with alcohol (the check-in's
// "Had alcohol"), not again as a food group of the drink: see alcoholDay()
// and lib/inference.ts.

import type { EatEvent } from '../types';
import { foodMeal, type FoodIndex, type GenericFood } from './foods';

export type DrinkKind = 'beer' | 'wine' | 'cider' | 'seltzer' | 'spirit' | 'mixer';

export interface DrinkDef {
  key: string;
  label: string;
  kind: DrinkKind;
  // USDA FoodData Central ids, first found wins: SR Legacy ids (fixed since
  // 2018) first where there is one, then the survey (FNDDS) id, then the exact
  // name, since survey ids change between releases
  ids: string[];
  names: string[];
  unit: string;    // one standard pour, as shown
  flOz: number;    // its size in US fluid ounces
}

// Standard pours: 12 fl oz of beer, 5 fl oz of wine, 1.5 fl oz of spirits
// (NIAAA, "What is a standard drink?"); 3.5 fl oz of dessert wine (USDA's
// glass); a mixer is 5 fl oz, a usual highball.
const BEER = { unit: 'can (12 fl oz)', flOz: 12 };
const WINE = { unit: 'glass (5 fl oz)', flOz: 5 };
const SHOT = { unit: 'shot (1.5 fl oz)', flOz: 1.5 };
const MIX = { unit: 'mixer (5 fl oz)', flOz: 5 };

export const DRINKS: DrinkDef[] = [
  { key: 'beer', label: 'Beer', kind: 'beer', ids: ['168746', '2710616'], names: ['Beer'], ...BEER },
  { key: 'light_beer', label: 'Light beer', kind: 'beer', ids: ['168749', '2710617'], names: ['Beer, light'], ...BEER },
  { key: 'na_beer', label: 'Alcohol-free beer', kind: 'beer', ids: ['2710610', '174863'], names: ['Beer, nonalcoholic'], ...BEER },
  { key: 'red_wine', label: 'Red wine', kind: 'wine', ids: ['173190', '2710688'], names: ['Wine, red'], ...WINE },
  { key: 'white_wine', label: 'White wine', kind: 'wine', ids: ['174837', '2710689'], names: ['Wine, white'], ...WINE },
  { key: 'rose', label: 'Rosé', kind: 'wine', ids: ['171908', '2710690'], names: ['Wine, rose'], ...WINE },
  { key: 'sparkling', label: 'Sparkling wine', kind: 'wine', ids: ['2710687'], names: ['Wine, sparkling'], ...WINE },
  { key: 'dessert_wine', label: 'Dessert wine', kind: 'wine', ids: ['173176', '2710692'], names: ['Wine, dessert, sweet'], unit: 'glass (3.5 fl oz)', flOz: 3.5 },
  { key: 'cider', label: 'Hard cider', kind: 'cider', ids: ['2710621', '174146'], names: ['Hard cider'], ...BEER },
  // no gluten: the name rules it out over USDA's malt-beverage recipe (foodGroups.ts groupsRuledOutByName)
  { key: 'seltzer', label: 'Hard seltzer', kind: 'seltzer', ids: ['2710622'], names: ['Hard seltzer'], ...BEER },
  { key: 'vodka', label: 'Vodka', kind: 'spirit', ids: ['174818', '2710704'], names: ['Vodka'], ...SHOT },
  { key: 'gin', label: 'Gin', kind: 'spirit', ids: ['2710702', '174815'], names: ['Gin'], ...SHOT },
  { key: 'whiskey', label: 'Whiskey', kind: 'spirit', ids: ['174819', '2710700'], names: ['Whiskey'], ...SHOT },
  { key: 'rum', label: 'Rum', kind: 'spirit', ids: ['174817', '2710703'], names: ['Rum'], ...SHOT },
  { key: 'tequila', label: 'Tequila', kind: 'spirit', ids: ['2710705', '174815'], names: ['Tequila'], ...SHOT },
  { key: 'brandy', label: 'Brandy', kind: 'spirit', ids: ['2710699', '174815'], names: ['Brandy'], ...SHOT },
];

export const MIXERS: DrinkDef[] = [
  { key: 'soda_water', label: 'Soda water', kind: 'mixer', ids: ['174842'], names: ['Beverages, carbonated, club soda'], ...MIX },
  { key: 'tonic', label: 'Tonic', kind: 'mixer', ids: ['171869'], names: ['Beverages, carbonated, tonic water'], ...MIX },
  { key: 'cola', label: 'Cola', kind: 'mixer', ids: ['174852', '2710541'], names: ['Soft drink, cola'], ...MIX },
  { key: 'diet_cola', label: 'Diet cola', kind: 'mixer', ids: ['174850', '2710542'], names: ['Soft drink, cola, diet'], ...MIX },
  { key: 'ginger_ale', label: 'Ginger ale', kind: 'mixer', ids: ['174846', '2710555'], names: ['Soft drink, ginger ale'], ...MIX },
  { key: 'lemon_lime', label: 'Lemon-lime soda', kind: 'mixer', ids: ['173205'], names: ['Beverages, carbonated, lemon-lime soda, no caffeine'], ...MIX },
  { key: 'orange_juice', label: 'Orange juice', kind: 'mixer', ids: ['169100'], names: ['Orange juice, chilled, includes from concentrate'], ...MIX },
  { key: 'cranberry', label: 'Cranberry juice', kind: 'mixer', ids: ['171903'], names: ['Cranberry juice cocktail, bottled'], ...MIX },
  { key: 'lemonade', label: 'Lemonade', kind: 'mixer', ids: ['173217'], names: ['Lemonade, frozen concentrate, white, prepared with water'], ...MIX },
];

/** How a logged drink reads: "Red wine", "Vodka and tonic". */
export function drinkName(drink: DrinkDef, mixer?: DrinkDef): string {
  return mixer ? `${drink.label} and ${mixer.label.toLowerCase()}` : drink.label;
}

/** The food for a drink in the bundled list, by id, then by exact name. */
export function drinkFood(foods: readonly GenericFood[] | FoodIndex, def: DrinkDef): GenericFood | undefined {
  const list = Array.isArray(foods) ? foods : (foods as FoodIndex).foods;
  for (const id of def.ids) {
    const f = list.find(x => x.id === id);
    if (f) return f;
  }
  const names = def.names.map(n => n.toLowerCase());
  return list.find(x => names.includes(x.name.toLowerCase()));
}

/** Grams in one pour, from the food's own grams per fluid ounce where USDA gives it. */
export function pourGrams(food: GenericFood, def: DrinkDef): number {
  const perOz = food.portions.find(p => /^fl oz\b/i.test(p.unit) && p.grams > 0)?.grams ?? 29.6;
  return Math.round(def.flOz * perOz);
}

/**
 * A meal entry for `count` pours of a drink, at `t`: the USDA food, with the
 * pour as its measure and the drink's everyday name.
 */
export function drinkMeal(food: GenericFood, def: DrinkDef, count: number, t: number, name = def.label): EatEvent {
  const withPour: GenericFood = { ...food, portions: [{ unit: def.unit, grams: pourGrams(food, def) }, ...food.portions] };
  return { ...foodMeal(withPour, count, def.unit, t), productName: name };
}

/** Grams of alcohol that make a drink count (a quarter of a standard drink, 14 g). */
export const ALCOHOL_DAY_MIN = 3;

/** A drink with enough alcohol in it to make its day a day with alcohol. */
export function isAlcoholicDrink(e: Pick<EatEvent, 'alcoholG'>): boolean {
  return (e.alcoholG ?? 0) >= ALCOHOL_DAY_MIN;
}

/** Whether any drink logged on `day` (by `dayOf`) makes it a day with alcohol. */
export function alcoholDay(eats: readonly EatEvent[], day: string, dayOf: (t: number) => string): boolean {
  return eats.some(e => isAlcoholicDrink(e) && dayOf(e.timestamp) === day);
}
