// Which links are most worth believing: each food group (and meal pattern,
// and daily total) with the kinds of symptoms a known mechanism ties it to.
//
// Testing every food against every kind of symptom on equal terms invites
// false links: with ~45 groups and 4 kinds of symptom, chance alone will make
// something look guilty sooner or later, and every extra test also raises the
// bar the real link has to clear. So pairs outside the map are still tested,
// with a handicap rather than a ban:
// - the step-down chance check lowers their score by ENGINE.offMapPenalty
//   (in the real logs and in every day shift, so the check stays fair);
// - the all-foods model starts them at IMPLAUSIBLE_PRIOR of the usual
//   chance.
// A strong off-map link still shows; a weak one needs more logs.
// "Other symptoms" stays open to every group, and a group not listed here is
// open to every kind (fail open: a missing entry never hides a link).
// The person's own suspected sensitivities are checked against every kind
// regardless, because they named them in advance.
//
// The lists are broad on purpose (an allergen can show in the gut or the
// skin; fatigue often comes with gut trouble); they leave out pairs with no
// known route, such as a FODMAP and hives.
import type { OtherCause, SymptomClass } from '../types';

type Kinds = SymptomClass[];
const GUT: Kinds = ['gi'];
const GUT_SKIN: Kinds = ['gi', 'skin'];
const ALL: Kinds = ['gi', 'skin', 'neuro'];
const GUT_TIRED: Kinds = ['gi', 'neuro'];   // gut symptoms, and the fatigue that often comes with them

/** Kinds of symptom a known mechanism links each group to ('other' is always open). */
export const MECHANISMS: Record<string, Kinds> = {
  // Allergens: gut and skin. Gluten also fatigue and headache.
  milk: GUT_SKIN, egg: GUT_SKIN, soy: GUT_SKIN, peanut: GUT_SKIN, tree_nut: GUT_SKIN, sesame: GUT_SKIN,
  fish: GUT_SKIN, shellfish: GUT_SKIN, mustard: GUT_SKIN, celery: GUT_SKIN, lupin: GUT_SKIN,
  gluten: ALL,
  sulfites: ALL,
  // Carbohydrates that ferment in the gut: gut, and the fatigue that comes with it.
  // Garlic and onion can also be allergens.
  fructose: GUT_TIRED, polyols: GUT_TIRED, sorbitol: GUT_TIRED, mannitol: GUT_TIRED, fructans: GUT_TIRED, gos_legumes: GUT_TIRED, lactose: GUT_TIRED,
  garlic: ALL, onion: ALL,
  // Additives
  carrageenan: GUT, gums: GUT, emulsifiers: GUT, phosphates: GUT,
  msg: ALL,                    // headache and flushing are the usual reports
  nitrites: ['gi', 'neuro'],   // headache
  propionates: ALL,            // reports span gut, skin and mood or sleep
  benzoates: ['skin', 'neuro'], sorbates: ['skin'], azo_dyes: ['skin', 'neuro'], bha_bht: ['skin'],
  artificial_sweeteners: ALL,  // hives are reported too
  // Amines and stimulants
  histamine: ALL, alcohol: ALL,
  leftover: ALL,              // histamine builds up in cooked food kept for days
  caffeine: GUT_TIRED, cocoa: ALL,  // cocoa: also skin (nickel, allergy)
  // Whole-food sensitivities
  // tomato and citrus also free histamine, and citrus is a common headache report
  corn: GUT_SKIN, tomato: ALL, citrus: ALL, capsaicin: GUT_SKIN, coconut: GUT_SKIN,
  oats: GUT_SKIN, yeast: GUT_SKIN, seed_oils: GUT,
  // Meal patterns (lib/inference.ts MEAL_KEYS)
  'meal:fat': GUT_TIRED, 'meal:fiber': GUT, 'meal:sugars': ['gi', 'neuro'], 'meal:kcal': ['gi', 'neuro'],
  // Eating close to bed (lib/inference.ts LATE): heartburn lying down, and a poorer night after
  late_meal: ['gi', 'neuro'],
  // Daily totals (lib/inference.ts LOAD_KEYS)
  'load:histamine': ALL, 'load:fodmap': GUT,
};

/** Starting chance, as a share of the usual one, for a pair with no known mechanism. */
export const IMPLAUSIBLE_PRIOR = 0.25;

/**
 * Loose and hard stools follow the gut entries above, except that groups whose
 * known route only loosens stools have none to hard ones: osmotic sugars and
 * sugar alcohols draw water into the gut, and caffeine, chili, alcohol and a
 * fatty meal speed it up. Fermenting fibres (fructans, legumes) stay open both
 * ways: the gas they make can slow things down as well as speed them up.
 */
export const LOOSENING_ONLY = new Set(['lactose', 'fructose', 'polyols', 'sorbitol', 'mannitol', 'caffeine', 'capsaicin', 'alcohol', 'meal:fat']);

/** Is there a known route from this group to this kind of symptom? */
export function plausible(group: string, cls: SymptomClass): boolean {
  if (cls === 'other') return true;
  if (cls === 'hard' && LOOSENING_ONLY.has(group)) return false;
  const kinds = MECHANISMS[group];
  return !kinds || kinds.includes(cls === 'loose' || cls === 'hard' ? 'gi' : cls);
}

/**
 * Other things marked on the check-in, with the kinds of symptom they have a
 * known route to. Alcohol, stress and a new medicine or supplement can reach
 * every kind; pain relievers (the stomach, for anti-inflammatories), poor
 * sleep, hard exercise and a period mostly the gut and headache or tiredness.
 */
export const CAUSE_MECHANISMS: Record<Exclude<OtherCause, 'illness'>, Kinds> = {
  poor_sleep: GUT_TIRED, alcohol: ALL, pain_reliever: GUT, hard_exercise: GUT_TIRED,
  stress: ALL, period: GUT_TIRED, new_medicine: ALL,
};
export function causePlausible(cause: OtherCause, cls: SymptomClass): boolean {
  if (cls === 'other' || cause === 'illness') return true;
  return CAUSE_MECHANISMS[cause].includes(cls === 'loose' || cls === 'hard' ? 'gi' : cls);
}
/**
 * Links shown to the person. A pain reliever is often taken because of a
 * headache, so a link from it to headaches would mostly be the headache
 * leading to the pill: it is adjusted for, never shown.
 */
export function causeReported(cause: OtherCause, cls: SymptomClass): boolean {
  return cause !== 'illness' && !(cause === 'pain_reliever' && (cls === 'neuro' || cls === 'other'));
}
