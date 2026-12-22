// Which links are worth testing at all: each food group (and meal pattern,
// and daily total) with the kinds of symptoms a known mechanism ties it to.
//
// Testing every food against every kind of symptom invites false links: with
// ~45 groups and 4 kinds of symptom, chance alone will make something look
// guilty sooner or later, and every extra test also raises the bar the real
// link has to clear. So:
// - the step-down chance check only tests the pairs below;
// - the all-foods model gives a pair outside them a much smaller starting
//   chance (IMPLAUSIBLE_PRIOR), so it can still show up, but only when the
//   logs clearly need it.
// "Other symptoms" stays open to every group, and a group not listed here is
// open to every kind (fail open: a missing entry never hides a link).
// The person's own suspected sensitivities are checked against every kind
// regardless, because they named them in advance.
//
// The lists are broad on purpose (an allergen can show in the gut or the
// skin); they only rule out pairs with no known route, such as a FODMAP and
// hives.
import type { SymptomClass } from '../types';

type Kinds = SymptomClass[];
const GUT: Kinds = ['gi'];
const GUT_SKIN: Kinds = ['gi', 'skin'];
const ALL: Kinds = ['gi', 'skin', 'neuro'];

/** Kinds of symptom a known mechanism links each group to ('other' is always open). */
export const MECHANISMS: Record<string, Kinds> = {
  // Allergens: gut and skin. Gluten also fatigue and headache.
  milk: GUT_SKIN, egg: GUT_SKIN, soy: GUT_SKIN, peanut: GUT_SKIN, tree_nut: GUT_SKIN, sesame: GUT_SKIN,
  fish: GUT_SKIN, shellfish: GUT_SKIN, mustard: GUT_SKIN, celery: GUT_SKIN, lupin: GUT_SKIN,
  gluten: ALL,
  sulfites: ALL,
  // Carbohydrates that ferment in the gut: gut only.
  fructose: GUT, polyols: GUT, fructans: GUT, gos_legumes: GUT, garlic: GUT, onion: GUT,
  lactose: GUT,
  // Additives
  carrageenan: GUT, gums: GUT, emulsifiers: GUT, phosphates: GUT,
  msg: ALL,                    // headache and flushing are the usual reports
  nitrites: ['gi', 'neuro'],   // headache
  propionates: ALL,            // reports span gut, skin and mood or sleep
  benzoates: ['skin', 'neuro'], sorbates: ['skin'], azo_dyes: ['skin', 'neuro'], bha_bht: ['skin'],
  artificial_sweeteners: ['gi', 'neuro'],
  // Amines and stimulants
  histamine: ALL, alcohol: ALL,
  caffeine: ['gi', 'neuro'], cocoa: ['gi', 'neuro'],
  // Whole-food sensitivities
  corn: GUT_SKIN, tomato: GUT_SKIN, citrus: GUT_SKIN, capsaicin: GUT_SKIN, coconut: GUT_SKIN,
  oats: GUT_SKIN, yeast: GUT_SKIN, seed_oils: GUT,
  // Meal patterns (lib/inference.ts MEAL_KEYS)
  'meal:fat': GUT, 'meal:fiber': GUT, 'meal:sugars': ['gi', 'neuro'], 'meal:kcal': ['gi', 'neuro'],
  // Daily totals (lib/inference.ts LOAD_KEYS)
  'load:histamine': ALL, 'load:fodmap': GUT,
};

/** Starting chance, as a share of the usual one, for a pair with no known mechanism. */
export const IMPLAUSIBLE_PRIOR = 0.1;

/** Is there a known route from this group to this kind of symptom? */
export function plausible(group: string, cls: SymptomClass): boolean {
  if (cls === 'other') return true;
  const kinds = MECHANISMS[group];
  return !kinds || kinds.includes(cls);
}
