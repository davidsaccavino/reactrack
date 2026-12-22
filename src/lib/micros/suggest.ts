// Foods that would fill the gaps the coverage view finds. Ordinary foods from
// the USDA list, by everyday portion, never one with an allergy on the
// person's list or a food their logs link to symptoms. No supplements or
// fortified products, and nothing framed as treating anything: it's about
// covering reference intakes with a varied diet.

import type { ModelState } from '../../types';
import { MEAL_KEYS, isMealKey } from '../inference';
import type { KnownAllergy } from '../allergies';
import type { GenericFood, Portion } from '../foods';
import type { MicroTable } from './file';
import { PRIORITY, type FileMicro, type MicroKey } from './nutrients';
import type { Coverage, NutrientCoverage } from './coverage';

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
  'alaska native', 'navajo', 'hopi', 'apache', 'shoshone', 'plains indians', 'uncooked', 'unprepared', 'imitation',
  'syrup', '\\bsweetened', 'with salt', '\\bsalted', 'pickled', 'cured', 'smoked', 'bacon', 'sausage', 'frankfurter',
].join('|'), 'i');
// Raw meat, fish, eggs and dry grains and beans aren't eaten as they are.
const RAW_HEAD = /^(beef|pork|chicken|turkey|lamb|veal|fish|crustaceans|mollusks|game meat|egg|duck|goose|bison|goat|emu|ostrich|squab|quail|pheasant|rabbit|venison|elk|deer|rice|pasta|noodles|macaroni|spaghetti|wheat|barley|quinoa|millet|buckwheat|bulgur|couscous|wild rice|amaranth|sorghum|teff|spelt|beans|lentils|chickpeas|peas, split|soybeans|cowpeas)\b/i;
const RAW_WORDS = /\b(raw|dry|mature seeds, raw)\b/i;

/** The portion to suggest: USDA's first household measure of a usual size. */
export function suggestPortion(food: GenericFood): Portion | null {
  const usual = (p: Portion) => p.grams >= 20 && p.grams <= 350 && !/^racc$|quantity not specified|^nlea/i.test(p.unit);
  return food.portions.find(usual) ?? null;
}

/** A short everyday name: the first two parts of USDA's ("Beans, black, mature seeds, cooked" -> "Beans, black"). */
export const shortName = (name: string) => name.split(',').slice(0, 2).map(s => s.trim()).join(', ');

const head = (name: string) => name.split(',')[0].trim().toLowerCase();

export interface FoodIdea {
  food: GenericFood;
  name: string;
  portion: Portion;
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
  const pool: { food: GenericFood; portion: Portion; kcal: number }[] = [];
  for (const food of foods) {
    if (food.source === 'survey') continue;
    if (EXCLUDE.test(food.name)) continue;
    if (RAW_HEAD.test(food.name) && RAW_WORDS.test(food.name)) continue;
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
      if (share < 0.1) continue;
      const eatsAlready = opts.eaten.has(food.name) || eatenHeads.has(head(food.name));
      const alsoHelps = gaps.filter(o => o.key !== gap.key).filter(o => {
        const x = per100(food, table, o.key, true);
        return x !== undefined && x * portion.grams / 100 / o.ref.target! >= 0.15;
      }).map(o => o.key);
      const score = Math.min(share, 1) * (eatsAlready ? 1.25 : 1) + 0.08 * alsoHelps.length - kcal / 4000;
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
