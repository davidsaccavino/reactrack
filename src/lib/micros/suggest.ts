// Foods that would fill the gaps the coverage view finds. Ordinary foods from
// the USDA list, by everyday portion, never one with an allergy on the
// person's list or a food their logs link to symptoms. No supplements or
// fortified products, and nothing framed as treating anything: it's about
// covering reference intakes with a varied diet.

import type { ModelState } from '../../types';
import { MEAL_KEYS, isMealKey } from '../inference';
import type { KnownAllergy } from '../allergies';
import { OZ, type GenericFood, type Portion } from '../foods';
import type { MicroTable } from './file';
import { PRIORITY, type FileMicro, type MicroKey } from './nutrients';
import type { Coverage, NutrientCoverage } from './coverage';

/** Least share of the reference intake one portion must give to be worth suggesting. */
export const MIN_SHARE = 0.15;

/** Survey dishes that must use an SR food before it's suggested. */
export const MIN_USES = 3;

/** A food's chance of playing a part in symptoms, from the all-foods model, at or above which it's left out. */
export const BLOCK_CHANCE = 0.4;

/** Groups never to suggest: every listed allergy (diagnosed or suspected), every food linked to symptoms, and foods with a fair chance of playing a part. */
export function blockedGroups(allergies: KnownAllergy[], model: ModelState | undefined): Set<string> {
  const out = new Set<string>();
  for (const a of allergies) if (a.group) out.add(a.group);
  for (const s of model?.suspects ?? []) for (const g of s.groups) out.add(g);
  for (const s of model?.patterns ?? []) for (const g of s.groups) if (!isMealKey(g)) out.add(g);
  for (const l of model?.likelihoods ?? []) for (const f of l.foods) if (f.p >= BLOCK_CHANCE) out.add(f.group);
  return out;
}

/** Gaps not to suggest foods for, because the person's logs link meals rich in that nutrient to symptoms. */
export function linkedNutrients(model: ModelState | undefined): Set<MicroKey> {
  const out = new Set<MicroKey>();
  for (const s of model?.patterns ?? []) if (s.groups.includes(MEAL_KEYS.fiber)) out.add('fiber');
  return out;
}

const escape = (w: string) => w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/s$/, '');
/** Free-text allergies ("lupin") as patterns matched against food names. */
export const textBlocks = (allergies: KnownAllergy[]): RegExp[] =>
  allergies.filter(a => a.text).map(a => new RegExp(`\\b${escape(a.text!)}`, 'i'));

// Not ordinary foods, or not good everyday suggestions.
const EXCLUDE = new RegExp([
  'fortified', 'ready-to-eat', 'infant', 'babyfood', 'baby food', 'formula', 'supplement', 'meal replacement',
  'protein powder', 'nutritional', 'shake', 'fast food', 'restaurant', 'candies', 'snack', 'alcoholic', 'liqueur',
  '\\bwine\\b', '\\bbeer\\b', 'spices?,', 'seasoning', 'leavening', '^salt\\b', 'bouillon', 'gelatin', 'yeast extract',
  'dehydrated', 'freeze-dried', 'powder', 'dry mix', 'mix, dry', 'liver', 'giblets', 'kidneys?\\b(?!.*beans)',
  'brain', 'spleen', 'lungs', 'pancreas', 'thymus', 'tongue', '\\bheart\\b', 'tripe', 'chitterlings', 'frozen dinner',
  'entree', 'whale', '\\bseal\\b', 'walrus', 'caribou', '\\bbear\\b', 'moose', 'beaver', 'oil, fish', 'cod liver',
  'cloud ears', 'broth', '\\bstock\\b', 'fat only', 'separable fat', 'game meat', 'squirrel', '\\blard\\b', 'tallow', 'skin only', 'drippings',
  'testes', 'sweetbread', 'mechanically separated', '\\bfeet\\b', '\\bhocks?\\b', 'variety meats', 'by-products', 'snout', '\\bblood\\b',
  'meat extender', 'sun-dried', 'alaska native', 'navajo', 'hopi', 'apache', 'shoshone', 'plains indians', 'uncooked', 'unprepared', 'imitation',
  '\\bcrude\\b', 'flour', '\\bmeal\\b', 'starch', '\\bgerm\\b', 'vital', 'baking', 'concentrate',
  'syrup', '\\bsweetened', 'with salt', '\\bsalted', 'pickled', 'cured', 'smoked', 'bacon', 'sausage', 'frankfurter',
].join('|'), 'i');
// Raw meat, fish, eggs and dry grains and beans aren't eaten as they are.
const RAW_HEAD = /^(beef|pork|chicken|turkey|lamb|veal|fish|crustaceans|mollusks|game meat|egg|duck|goose|bison|goat|emu|ostrich|squab|quail|pheasant|rabbit|venison|elk|deer|rice|pasta|noodles|macaroni|spaghetti|wheat|barley|quinoa|millet|buckwheat|bulgur|couscous|wild rice|amaranth|sorghum|teff|spelt|beans|lentils|chickpeas|peas, split|soybeans|cowpeas)\b/i;
// Branded products in USDA's list are named in capitals ("SILK Light Plain").
const BRAND = /\b[A-Z]{3,}\b/;
const MEAT_HEAD = /^(beef|pork|chicken|turkey|lamb|veal|fish|crustaceans|mollusks|game meat|duck|goose|bison|goat|venison|elk)\b/i;
// Dried foods are concentrated, so a cup of them reads as a huge amount; only dried fruit, nuts and seeds are eaten that way.
const DRIED = /\bdried\b/i;
const DRIED_OK = /^(apricots|plums|prunes|raisins|figs|dates|peaches|pears|cranberries|cherries|apples|bananas|mangos?|blueberries|seeds|nuts)\b/i;
const RAW_WORDS = /\b(raw|dry|mature seeds, raw)\b/i;

/** A portion to suggest: `amount` of `unit`, weighing `grams` in all. */
export interface IdeaPortion { amount: number; unit: string; grams: number }

/**
 * The portion to suggest: 3 oz of meat or fish, else USDA's first household
 * measure of a usual size (40 to 250 g), else a smaller measure of at least
 * 20 g (an ounce of nuts).
 */
export function suggestPortion(food: GenericFood): IdeaPortion | null {
  const ok = (p: Portion) => !/^racc$|quantity not specified|^nlea/i.test(p.unit);
  if (MEAT_HEAD.test(food.name)) return { amount: 3, unit: 'oz', grams: 3 * OZ };
  const usual = food.portions.find(p => ok(p) && p.grams >= 40 && p.grams <= 250);
  if (usual) return { amount: 1, unit: usual.unit, grams: usual.grams };
  const small = food.portions.find(p => ok(p) && p.grams >= 20 && p.grams < 40);
  return small ? { amount: 1, unit: small.unit, grams: small.grams } : null;
}

/** A short everyday name: the first two parts of USDA's ("Beans, black, mature seeds, cooked" -> "Beans, black"). */
export const shortName = (name: string) => name.split(',').slice(0, 2).map(s => s.trim()).join(', ');

/** The kind of food, for showing one of each: "Mushrooms, portabella" and "Mushroom, white" are both mushrooms. */
const head = (name: string) => name.split(',')[0].replace(/\(.*?\)/g, '').trim().toLowerCase().replace(/(?:es|s)$/, '');

export interface FoodIdea {
  food: GenericFood;
  name: string;
  portion: IdeaPortion;
  share: number;             // share of the reference intake one portion gives
  kcal: number;              // calories in one portion
  alsoHelps: MicroKey[];     // other gaps it gives at least 15% of
  eatsAlready: boolean;
}

export interface GapIdeas { gap: NutrientCoverage; ideas: FoodIdea[] }

/** Nutrients that get no food suggestions: salt, whatever's worked out from salt, and ones without a reference intake. */
const NO_SUGGEST: ReadonlySet<MicroKey> = new Set<MicroKey>(['sodium', 'chloride', 'retinol', 'k2', 'phosphorus']);

/** The gaps worth suggesting foods for, most important first: priority nutrients, then the biggest shortfall. */
export function gapsToFill(c: Coverage, max = 4): NutrientCoverage[] {
  return Object.values(c.nutrients)
    .filter((n): n is NutrientCoverage => !!n && (n.status === 'low' || (n.status === 'close' && (n.share ?? 1) < 0.9)) && !NO_SUGGEST.has(n.key))
    .sort((a, b) => Number(PRIORITY.has(b.key)) - Number(PRIORITY.has(a.key)) || (a.share ?? 1) - (b.share ?? 1))
    .slice(0, max);
}

/** Amount of a nutrient per 100 g of a food, measured values only (fiber from the main list). */
function per100(food: GenericFood, table: MicroTable, k: MicroKey, measuredOnly: boolean): number | undefined {
  if (k === 'fiber') return food.per100.fiber;
  const fm = table.get(food.id);
  const key = k as FileMicro;
  if (!fm || fm.per100[key] === undefined) return undefined;
  if (measuredOnly && fm.estimated.has(key)) return undefined;
  return fm.per100[key];
}

export function suggestFoods(
  c: Coverage, foods: GenericFood[], table: MicroTable,
  opts: { blocked: Set<string>; blockText: RegExp[]; eaten: Set<string>; skip?: Set<MicroKey>; perGap?: number },
): GapIdeas[] {
  const gaps = gapsToFill(c).filter(g => !opts.skip?.has(g.key));
  if (!gaps.length) return [];
  const high = Object.values(c.nutrients).filter((n): n is NutrientCoverage => !!n && n.status === 'high' && n.ref.limit !== undefined);
  const sodiumHigh = c.nutrients.sodium?.status === 'high';
  const retinolLimit = c.nutrients.retinol?.ref.limit;
  const eatenHeads = new Set([...opts.eaten].map(head));

  // ordinary foods that are safe for this person to be offered
  const pool: { food: GenericFood; portion: IdeaPortion; kcal: number }[] = [];
  for (const food of foods) {
    // Foundation Foods are USDA's common foods; an SR food counts as everyday when several survey dishes use it
    if (food.source === 'survey') continue;
    if (food.source === 'sr' && (table.get(food.id)?.uses ?? 0) < MIN_USES) continue;
    if (EXCLUDE.test(food.name) || BRAND.test(food.name)) continue;
    if (RAW_HEAD.test(food.name) && RAW_WORDS.test(food.name)) continue;
    if (DRIED.test(food.name) && !DRIED_OK.test(food.name)) continue;
    if (Object.keys(food.groups).some(g => opts.blocked.has(g))) continue;
    if (opts.blockText.some(re => re.test(food.name))) continue;
    if ((food.per100.alcohol ?? 0) > 0) continue;
    const kcal100 = food.per100.kcal;
    if (!(kcal100 !== undefined && kcal100 > 0)) continue;
    const portion = suggestPortion(food);
    if (!portion) continue;
    const g = portion.grams / 100;
    const kcal = kcal100 * g;
    if (kcal > 450) continue;
    const na = (food.per100.sodium ?? 0) * g;
    if (na > (sodiumHigh ? 300 : 600)) continue;
    const ret = per100(food, table, 'retinol', false);
    if (retinolLimit && ret !== undefined && ret * g > 0.4 * retinolLimit) continue;
    if (high.some(h => { const v = per100(food, table, h.key, false); return v !== undefined && v * g > 0.15 * h.ref.limit!; })) continue;
    pool.push({ food, portion, kcal });
  }

  const perGap = opts.perGap ?? 3;
  return gaps.map(gap => {
    const target = gap.ref.target!;
    const scored: (FoodIdea & { score: number })[] = [];
    for (const { food, portion, kcal } of pool) {
      const v = per100(food, table, gap.key, true);
      if (v === undefined) continue;
      const share = v * portion.grams / 100 / target;
      if (share < MIN_SHARE) continue;
      const eatsAlready = opts.eaten.has(food.name) || eatenHeads.has(head(food.name));
      const alsoHelps = gaps.filter(o => o.key !== gap.key).filter(o => {
        const x = per100(food, table, o.key, true);
        return x !== undefined && x * portion.grams / 100 / o.ref.target! >= 0.15;
      }).map(o => o.key);
      // a good amount in a usual portion, and a lot of it for the calories
      const perKcal = share / Math.max(kcal, 20) * 100;
      // Foundation Foods are USDA's set of common, everyday foods; others gain as more dishes use them
      const common = food.source === 'foundation' ? 0.15 : Math.min(0.15, 0.03 * Math.log2(table.get(food.id)?.uses ?? 1));
      const score = (Math.min(share, 0.6) + 0.2 * Math.min(perKcal, 1.5)) * (eatsAlready ? 1.25 : 1) + 0.08 * alsoHelps.length + common;
      scored.push({ food, name: shortName(food.name), portion, share, kcal, alsoHelps, eatsAlready, score });
    }
    scored.sort((a, b) => b.score - a.score);
    const ideas: FoodIdea[] = [];
    const heads = new Set<string>();
    for (const s of scored) {
      const h = head(s.food.name);
      if (heads.has(h)) continue;
      heads.add(h);
      const { score: _s, ...idea } = s;
      void _s;
      ideas.push(idea);
      if (ideas.length >= perGap) break;
    }
    return { gap, ideas };
  });
}
