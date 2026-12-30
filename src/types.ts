// ---------- Core domain types ----------

export interface IngredientInfo {
  id: string;            // OFF taxonomy id (e.g. "en:wheat-flour") or slugified text
  text: string;          // display text
  rank: number;          // 0-based position in ingredient list
  percentEstimate?: number; // percentage on the label, else OFF's own estimate (shown for reference only)
  massFrac: number;      // final estimated mass fraction (0..1)
  groups: string[];      // canonical trigger-group keys
  /** What bounded the amount: the label's percentage, the nutrition panel,
   * Open Food Facts' bounds, or only the order and typical amounts. */
  estimateSource: 'off' | 'rank-model' | 'label' | 'nutrition';
}

export interface Nutriments {
  energyKcal100g?: number;
  fat100g?: number;
  saturatedFat100g?: number;
  carbs100g?: number;
  sugars100g?: number;
  fiber100g?: number;
  protein100g?: number;
  salt100g?: number;
  polyols100g?: number;   // sugar alcohols (about 2.4 kcal/g), when the label gives them
  alcohol100g?: number;   // grams of alcohol (7 kcal/g)
}

export interface Product {
  barcode: string;       // primary key
  name: string;
  brand?: string;
  imageUrl?: string;
  servingGrams?: number; // parsed serving size, if known
  servingText?: string;  // the package's serving in everyday words ("1 cup"), if it gives one
  ingredients: IngredientInfo[];
  ingredientTree?: import('./lib/off').IngNode[]; // OFF's nested list, kept so mapping fixes can re-run
  allergenTags: string[];  // OFF "en:milk" style tags
  traceTags?: string[];    // OFF "may contain" tags (undefined on products cached before they were kept)
  nutriments: Nutriments;
  // vitamins and minerals per 100 g the label lists on Open Food Facts, in the
  // units of lib/micros/nutrients.ts (undefined on products cached before they were kept)
  micros?: Partial<Record<import('./lib/micros/nutrients').FileMicro, number>>;
  ingredientsText?: string; // raw text as printed
  fetchedAt: number;
  source: 'off' | 'manual';
}

export interface EatEvent {
  id?: number;
  barcode: string;
  productName: string;
  timestamp: number;       // when eaten (ms epoch)
  portionGrams: number;    // estimated grams consumed
  exposures: Record<string, number>; // trigger group -> grams
  // A meal the user ate but didn't scan (home cooking, restaurant). Its
  // ingredients are unknown, so it never counts as exposed OR unexposed for
  // any group, but it still takes its share of a reaction's credit, so
  // scanned meals aren't blamed for it.
  unscanned?: boolean;
  // Quick log: a meal the user described by picking ingredients (home
  // cooking, a restaurant dish). exposures holds a nominal 1 g per picked
  // group, because the real amounts are unknown; they never feed a dose.
  quick?: boolean;
  // Quick log only: groups the user said were NOT in it (the rest of the
  // list they picked from, when they ticked "none of the others"). Without
  // it, the meal only counts as containing what was picked, never as free of
  // anything else.
  absent?: string[];
  // Quick log only: how much, as the person judged it (amounts are unknown).
  size?: PortionSize;
  // Quick add: calories and macros the person typed in, for a meal with no
  // product behind it. Stored with unscanned: true, so the trigger engine
  // treats it like any other unscanned meal; it only feeds nutrition totals.
  nutrition?: MealNutrients;
  // A food picked from the bundled USDA list, or one of the person's saved
  // meals, logged by amount. Like a scanned product, exposures holds the
  // grams of each group it contains (the group's share of its mass times
  // portionGrams), and its calories and macros are in nutrition. Meals saved
  // before that (quick: true, a nominal 1 g per group) are brought up to this
  // form by upgradeFoodMeal.
  food?: FoodRef;
  // When the food was cooked, if earlier than it was eaten (leftovers). The
  // engine counts a meal cooked a day or more before as leftovers, and one
  // cooked two days or more before as histamine-rich too (lib/inference.ts).
  cookedAt?: number;
  // Set by the engine on its working copy, never stored: groups whose amount
  // in this meal isn't known (see FoodRef.rough), and whether it holds a food
  // from the food list, whose additives aren't known (see ADDITIVE_GROUPS).
  rough?: string[];
  openAdditives?: boolean;
  // Set by the engine on its working copy: groups this meal may hold that
  // it doesn't list (a food-list meal mapped before a group was added).
  openGroups?: string[];
  // Set by the engine on its working copy, never stored: the meal's (or the
  // sitting's) calories and grams of fat, fiber and sugars, by meal-pattern
  // key (see MEAL_KEYS), when known.
  nut?: Record<string, number>;
}

/** Where a meal logged from the food search came from, and how much was eaten. */
export interface FoodRef {
  source: 'usda' | 'recipe';
  id: string;                 // USDA FoodData Central id, or the saved meal's id
  amount: number;             // how many of `unit`
  unit: string;               // the measure picked: "cup, chopped", "g", "serving"
  // Share of the food's mass in each trigger group (0-1), as mapped when it
  // was logged, so a later change to the bundled file doesn't rewrite old meals.
  groups: Record<string, number>;
  // Groups whose amount is only a rough guess: a mixed food matched by its
  // name ("Garlic bread": garlic and gluten), which the file can only mark as
  // all of each. The meal counts for and against them, but not by amount.
  rough?: string[];
  // triggers.ts MAPPING_VERSION the groups were mapped with (unset before 6).
  // Groups added or widened since aren't known to be absent from an older meal.
  mv?: number;
}

/** A saved meal or recipe: several foods with amounts, logged in one tap. */
export interface Recipe {
  id?: number;
  name: string;
  servings: number;           // the foods below make this many servings
  items: RecipeItem[];
  createdAt: number;
  lastUsedAt?: number;
}

export interface RecipeItem {
  name: string;
  grams: number;
  amount: number;
  unit: string;
  foodId: string;             // USDA FoodData Central id
  nutrition: MealNutrients;   // for these grams
  groups: Record<string, number>;
  mv?: number;                // mapping version of `groups` (see FoodRef.mv)
}

/** One meal's calories (kcal) and macros (grams). Macros are optional. */
export interface MealNutrients {
  kcal: number;
  protein?: number;
  fat?: number;
  carbs?: number;
  fiber?: number;
  sugars?: number;
}

export type PortionSize = 'small' | 'normal' | 'large';

/** Symptom rate after smaller, middle and larger amounts of a suspect. */
export interface DoseSteps {
  steps: { meals: number; followed: number }[];  // smaller, middle, larger
  rising: boolean;            // symptoms clearly more common with more of it, each bar up from the last
  // The trend test passed, but only the larger amounts stand out: the two
  // smaller bars aren't in order, and the larger one is clearly above both.
  topOnly?: boolean;
  // 'amount': scanned meals split into thirds by grams of the food, at cuts[0]
  // and cuts[1]. 'size': quick logs, by the size the person picked.
  basis?: 'amount' | 'size';
  cuts?: [number, number];
}

/** End-of-day check-in: "any symptoms today?". A checked-in day is a day on
 * which the absence of a logged reaction means "no reaction". */
export interface CheckIn {
  day: string;               // local calendar day, YYYY-MM-DD (primary key)
  status: 'none' | 'some';   // 'some' = had symptoms (logged separately)
  at: number;                // when the check-in was recorded
  // Other things that day that can bring on symptoms. A day marked 'illness'
  // is left out; the others are compared like for like.
  causes?: OtherCause[];
  // The person ticked "I logged everything I ate today". Not read by the
  // trigger engine yet; nutrition totals and, later, expenditure use it.
  allFood?: boolean;
}

export type OtherCause = 'poor_sleep' | 'alcohol' | 'pain_reliever' | 'hard_exercise' | 'stress' | 'period'
  | 'new_medicine' | 'illness';
// Stress, a period and a new medicine or supplement are newer: check-ins from
// before them simply never have them. Illness stays last (it's the one that
// leaves the day out rather than comparing it like for like).
export const OTHER_CAUSES: OtherCause[] = ['poor_sleep', 'alcohol', 'pain_reliever', 'hard_exercise', 'stress', 'period',
  'new_medicine', 'illness'];

/** Stool form on the 7-type scale clinicians use (1 hardest, 7 watery). */
export type StoolForm = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** A bowel movement. Not a symptom in itself: hard (1-2) and loose (6-7)
 * ones are read by the engine as constipation and diarrhea (lib/stool.ts). */
export interface BowelEvent {
  id?: number;
  timestamp: number;   // ms epoch
  form: StoolForm;
  urgent?: boolean;    // had to rush
  notes?: string;
}

export type SymptomKey =
  | 'bloating' | 'gas' | 'stomach_pain' | 'nausea' | 'reflux'
  | 'diarrhea' | 'constipation'
  | 'hives' | 'rash' | 'itching' | 'swelling'
  | 'headache' | 'fatigue' | 'other';

/** A symptom the person added themselves: "custom:" and a short slug. */
export type CustomSymptomKey = `custom:${string}`;
/** Any symptom a log can hold: one of the built-in ones, or one the person added. */
export type SymptomId = SymptomKey | CustomSymptomKey;

export interface ReactionEvent {
  id?: number;
  timestamp: number;   // symptom onset (ms epoch)
  symptom: SymptomId;
  severity: 1 | 2 | 3; // mild / moderate / severe
  notes?: string;
  // The person woke up with it: it may have started any time overnight, so
  // the engine looks back over the night as well as its usual window.
  overnight?: boolean;
}

export interface SymptomDef {
  key: SymptomId;
  label: string;
  // plausible time from ingestion to onset, hours [min, max]
  windowHours: [number, number];
}

/**
 * How soon after eating a symptom the person added tends to start. They pick
 * one of these in plain words; each is an onset window like the built-in ones.
 */
export type OnsetPreset = 'fast' | 'hours' | 'day' | 'later';
export const ONSET_PRESETS: Record<OnsetPreset, { label: string; windowHours: [number, number] }> = {
  fast:  { label: 'Within minutes to 3 hours', windowHours: [0.15, 3] },
  hours: { label: 'Within a few hours',        windowHours: [0.25, 8] },
  day:   { label: 'Later the same day',        windowHours: [1, 24] },
  later: { label: 'A day or two later',        windowHours: [8, 48] },
};
export const ONSET_ORDER: OnsetPreset[] = ['fast', 'hours', 'day', 'later'];

/** A symptom the person added (kept in the meta table under CUSTOM_SYMPTOMS_KEY). */
export interface CustomSymptom {
  key: CustomSymptomKey;
  label: string;
  kind: SymptomClass;        // compared with the other symptoms of this kind
  onset: OnsetPreset;
  hidden?: boolean;          // taken off the picker; old logs keep its name
  createdAt: number;
}

// Onset windows are the attribution lookback: a reaction at time T is
// linked to eat events in [T - maxH, T - minH].
export const SYMPTOMS: SymptomDef[] = [
  { key: 'hives',        label: 'Hives',          windowHours: [0.15, 3] },
  { key: 'swelling',     label: 'Swelling',       windowHours: [0.15, 3] },
  { key: 'itching',      label: 'Itching',        windowHours: [0.15, 6] },
  { key: 'rash',         label: 'Rash',           windowHours: [0.5, 24] },
  { key: 'nausea',       label: 'Nausea',         windowHours: [0.15, 6] },
  { key: 'reflux',       label: 'Reflux / heartburn', windowHours: [0.15, 4] },
  { key: 'stomach_pain', label: 'Stomach pain',   windowHours: [0.25, 8] },
  { key: 'bloating',     label: 'Bloating',       windowHours: [0.5, 10] },
  { key: 'gas',          label: 'Gas',            windowHours: [0.5, 12] },
  { key: 'diarrhea',     label: 'Diarrhea',       windowHours: [0.5, 12] },
  { key: 'constipation', label: 'Constipation',   windowHours: [8, 48] },
  { key: 'headache',     label: 'Headache',       windowHours: [0.5, 12] },
  { key: 'fatigue',      label: 'Fatigue / brain fog', windowHours: [0.5, 12] },
  { key: 'other',        label: 'Other',          windowHours: [0.25, 24] },
];

// The person's own symptoms, set by the app (and in the model's worker)
// before anything reads a log. Kept here so every lookup goes through one place.
let customSymptoms: CustomSymptom[] = [];
export function setCustomSymptoms(list: CustomSymptom[] | undefined) { customSymptoms = list ?? []; }
export function getCustomSymptoms(): CustomSymptom[] { return customSymptoms; }
export const isCustomKey = (k: string): k is CustomSymptomKey => k.startsWith('custom:');

const customDef = (c: CustomSymptom): SymptomDef => ({ key: c.key, label: c.label, windowHours: ONSET_PRESETS[c.onset].windowHours });

export const symptomDef = (k: SymptomId): SymptomDef => {
  if (isCustomKey(k)) {
    const c = customSymptoms.find(x => x.key === k);
    // a symptom whose entry is gone (an old backup): its name from the key, the general window
    if (!c) return { key: k, label: k.slice('custom:'.length).replace(/-/g, ' '), windowHours: SYMPTOMS[SYMPTOMS.length - 1].windowHours };
    return customDef(c);
  }
  return SYMPTOMS.find(s => s.key === k) ?? SYMPTOMS[SYMPTOMS.length - 1];
};

// Symptom classes. Each class gets its own analysis: a food that causes
// bloating shouldn't get credit for headaches, and vice versa.
// Loose and hard stools (diarrhea and constipation, logged or read from the
// bowel log) also count in two kinds of their own, beside gut symptoms: they
// point in opposite directions (lactose and other fermenting carbohydrates
// loosen, some foods firm), and with hard and loose ones pooled a food that
// firms is drowned out by loose stools from anything else. They stay in gut
// symptoms too, because a food that brings bloating one day and diarrhea the
// next is best found with the two together. Newer kinds go last so stored
// indexes of the first four keep their meaning.
export type SymptomClass = 'gi' | 'skin' | 'neuro' | 'other' | 'loose' | 'hard';
export const SYMPTOM_CLASSES: SymptomClass[] = ['gi', 'skin', 'neuro', 'other', 'loose', 'hard'];
/** Kinds a symptom the person adds can be given (stool kinds are for diarrhea and constipation only). */
export const CUSTOM_KINDS: SymptomClass[] = ['gi', 'skin', 'neuro', 'other'];
/** The gut kinds: general gut symptoms and the two stool directions. */
export const GUT_CLASSES: SymptomClass[] = ['gi', 'loose', 'hard'];
export const isGutClass = (c: SymptomClass) => c === 'gi' || c === 'loose' || c === 'hard';
export const CLASS_OF: Record<SymptomKey, SymptomClass> = {
  bloating: 'gi', gas: 'gi', stomach_pain: 'gi', nausea: 'gi', reflux: 'gi',
  diarrhea: 'gi', constipation: 'gi',
  hives: 'skin', rash: 'skin', itching: 'skin', swelling: 'skin',
  headache: 'neuro', fatigue: 'neuro',
  other: 'other',
};
/** The stool kind a symptom also counts in. */
export const STOOL_CLASS_OF: Partial<Record<SymptomKey, SymptomClass>> = { diarrhea: 'loose', constipation: 'hard' };
/** Every kind a symptom is analysed with: its main kind, and loose or hard stools for diarrhea and constipation. */
export function classesOf(k: SymptomId): SymptomClass[] {
  const extra = isCustomKey(k) ? undefined : STOOL_CLASS_OF[k];
  return extra ? [classOf(k), extra] : [classOf(k)];
}
/** The kind a symptom is analysed with: its built-in kind, or the one the person picked. */
export function classOf(k: SymptomId): SymptomClass {
  if (isCustomKey(k)) return customSymptoms.find(x => x.key === k)?.kind ?? 'other';
  return CLASS_OF[k] ?? 'other';
}
export const CLASS_LABEL: Record<SymptomClass, string> = {
  gi: 'gut symptoms', skin: 'skin symptoms', neuro: 'headache or fatigue', other: 'other symptoms',
  loose: 'loose stools or diarrhea', hard: 'hard stools or constipation',
};

// ---------- Inference output types ----------

/** Per-group exposure summary (descriptive only; no verdict). */
export interface GroupSummary {
  group: string;
  label: string;
  nExposed: number;         // analysed meals containing this group
  nExposedFollowed: number; // ...of which a reaction (any class) followed within its window
}

/** A suspected trigger that passed the family-wise chance check. */
export interface Suspect {
  symptomClass: SymptomClass;
  groups: string[];          // >1 when the groups are aliased (almost never eaten apart)
  labels: string[];
  pValue: number;            // family-wise adjusted permutation p-value
  nExposed: number;          // meals containing the suspect (in the round it was found)
  nExposedFollowed: number;  // ...followed by a reaction of this class
  rateOther: number;         // share of other analysed meals followed by one
  nOther: number;            // other analysed meals (in the same round)
  nOtherFollowed: number;    // ...followed by a reaction of this class
  refDoseGrams: Record<string, number>; // low end of the doses that were followed by a reaction
  minGrams: Record<string, number>;     // set when the suspect is "this group in larger amounts" (>= grams)
  probability?: number;      // chance it is involved, from the all-foods model (0-1)
  dose?: DoseSteps;          // set when there are enough meals at each amount to compare
  threshold?: import('./lib/threshold').Threshold; // amount from which symptoms start to follow it
}

export interface ModelState {
  trainedAt: number;
  ready: boolean;            // enough data to run the chance check at all
  readiness: {
    days: number; daysNeeded: number;
    analysedMeals: number; mealsNeeded: number;
    reactions: number; reactionsNeeded: number;
  };
  nEats: number;             // all logged meals
  nAnalysed: number;         // scanned meals on observed days (the analysis set)
  nReactions: number;
  nCheckinDays: number;
  // "I logged everything" days the engine read (0 until the box is used often enough)
  nFullDays?: number;
  legacyDays: number;        // days before the first check-in, assumed fully logged
  nPermutations: number;
  suspects: Suspect[];
  // Meal patterns ("large, high-fat meals"), found the same way as foods but
  // from a meal's calories and macros. Only when nutrition tracking is on.
  patterns?: Suspect[];
  groups: GroupSummary[];
  checks: GroupCheck[];      // the user's own suspected sensitivities, checked against their logs
  tests: TestSuggestion[];   // ways to separate a suspect from what it's usually eaten with
  timing?: Timing[];         // onset times learned from this person's own logs (used in place of the general ones)
  likelihoods?: ClassLikelihoods[]; // per kind of symptom: each food's chance of being involved, all foods at once
  // Other things the person marked on the check-in (poor sleep, stress...)
  // that the all-foods model links to a kind of symptom in their own logs.
  causes?: CauseLink[];
}

/**
 * Days with something the person marked on the check-in, linked to a kind of
 * symptom by the all-foods model (which judges them beside every food, with
 * the same small starting chance). A pattern in the person's logs, not a cause
 * proven: it can also run the other way (a bad night after symptoms).
 */
export interface CauseLink {
  cause: OtherCause;
  symptomClass: SymptomClass;
  probability: number;        // chance it plays a part (0-1)
  riskWithout: number;        // chance of a symptom of this kind after a meal on a day without it
  riskWith: number;           // ...and on a day with it, if it plays a part
  nDays: number;              // days marked with it
  nMeals: number;             // analysed meals on those days
  nMealsFollowed: number;     // ...followed by a symptom of this kind
  nOther: number;             // analysed meals on other days
  nOtherFollowed: number;
}

/** The person's usual sleep times, minutes after midnight (local time). */
export interface SleepTimes { bed: number; wake: number }

/** One food's chance of being involved in one kind of symptom, from the all-foods model. */
export interface FoodChance {
  group: string;
  label: string;
  p: number;                 // chance the food is involved (0-1)
  riskWithout: number;       // chance of a symptom of this kind after one of its meals, leaving the food out
  riskWith: number;          // ...and with it, if it is involved
  mealsPerDay: number;       // how often the person eats it
}

export interface ClassLikelihoods {
  symptomClass: SymptomClass;
  meals: number;             // meals the model was fitted on
  foods: FoodChance[];       // foods with a chance of at least 2%, highest first
  // The fitted model, for predicting a meal: features (a group in any amount,
  // or in at least minGrams) and posterior samples [base log-odds, effect per feature...].
  posterior?: {
    features: { group: string; minGrams: number }[];
    samples: number[][];
    // share of meals without any food it links that were followed by a symptom
    // of this kind in its usual window (symptoms from other meals and other causes included)
    usual?: number;
  };
}

/** How long after eating this person's symptoms of one kind start, learned
 * from the meals of a food found for that kind. Hours. */
export interface Timing {
  symptomClass: SymptomClass;
  symptoms: SymptomId[];     // the symptoms it applies to
  lo: number; hi: number;    // the window used in place of the general one
  median: number;            // typical onset
  basis: number;             // about how many symptoms it was learned from
}

/**
 * A simple test that would help the logs tell foods apart.
 * - apart: a food the user nearly always eats in the same sitting as a
 *   suspect (granola bar with yogurt). Eating it on its own tests it without
 *   eating the suspect. The food itself has none of the suspects' groups.
 * - aliased: the suspect is a set of groups that always come together in the
 *   foods the user eats. Only a food with one and not the other can split
 *   them, which means eating a suspect, so the app shows it only when no
 *   symptom of that kind was logged as severe.
 * The app never shows a test that involves a diagnosed allergy.
 */
export interface TestSuggestion {
  kind: 'apart' | 'aliased';
  symptomClass: SymptomClass;
  suspectGroups: string[];
  suspectLabels: string[];
  barcode?: string;        // apart: the co-eaten food
  foodName?: string;
  withFoods?: string[];    // apart: the suspect foods it was eaten with, most often first
  nTogether?: number;      // apart: sittings with both
  nApart?: number;         // apart: times eaten without the suspect nearby
  severe?: boolean;        // a symptom of this kind was logged as severe
}

/** Counts for one symptom class in a pre-named group's check. */
export interface ClassCounts {
  symptomClass: SymptomClass;
  nExposed: number; nExposedFollowed: number;
  nOther: number; nOtherFollowed: number;
  adjustedFor?: string[];  // labels of already-found suspects: meals with and without them were compared apart
}

/**
 * A sensitivity the user named before the analysis ("I think dairy bothers
 * me"), checked against their logs on its own. Because it was named in
 * advance it doesn't have to beat every other ingredient group, only chance
 * (adjusted across the user's own list).
 */
export interface GroupCheck {
  group: string;
  label: string;
  nExposed: number;          // analysed meals containing it (before leaving out other suspects' meals)
  verdict: 'not-ready' | 'too-few' | 'supported' | 'unlikely' | 'unclear';
  pValue?: number;           // permutation p (max over symptom classes), step-down adjusted across the user's list
  best?: ClassCounts;        // the symptom class where the link looks strongest
  classes: ClassCounts[];    // every class with enough logged symptoms to test
}

export interface RiskAssessment {
  status: 'insufficient-data' | 'ok';
  verdict?: 'low' | 'caution' | 'high';
  headline?: string;
  detail?: string;
  // groups in this product that belong to a suspect, with the grams in this portion
  matches: { group: string; label: string; grams: number; refGrams?: number; suspect: Suspect; partOfTotal?: boolean }[];
  readiness: ModelState['readiness'];
  // From the all-foods model: the chance of each kind of symptom after this
  // portion, with a likely range, beside the chance after a meal without any
  // of the foods it links (on an ordinary day). Only kinds this product moves.
  predictions?: RiskPrediction[];
}

export interface RiskPrediction {
  symptomClass: SymptomClass;
  mid: number; lo: number; hi: number;   // chance after this portion (middle, likely range)
  usual: number;                         // chance after a meal with none of the linked foods
}
