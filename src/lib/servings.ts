// Amounts of a food in everyday terms: "1 egg", "½ cup of milk", or, for
// foods with no everyday measure (MSG, sweeteners, additives), servings of
// the product the person eats it in most.

import type { DoseSteps, EatEvent } from '../types';

export interface ServingUnit {
  one: string;        // "egg"
  many: string;       // "eggs"
  grams: number;      // grams of the food in one
  fromProduct?: boolean;
}

/** Everyday measures, by food group; checked in order, the first that fits is used. */
const HOUSEHOLD: Record<string, ServingUnit[]> = {
  egg: [{ one: 'egg', many: 'eggs', grams: 50 }],
  milk: [
    { one: 'cup of milk', many: 'cups of milk', grams: 245 },
    { one: 'tablespoon of milk', many: 'tablespoons of milk', grams: 15 },
  ],
  caffeine: [{ one: 'cup of coffee', many: 'cups of coffee', grams: 0.095 }],
  alcohol: [{ one: 'standard drink', many: 'standard drinks', grams: 14 }],
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/** The product the person has scanned most often with these foods in it, as a measure. */
export function productUnit(groups: string[], eats: readonly EatEvent[]): ServingUnit | undefined {
  const by = new Map<string, number[]>();
  for (const e of eats) {
    if (e.quick || e.unscanned) continue;
    const g = groups.reduce((a, k) => a + (e.exposures[k] ?? 0), 0);
    if (!(g > 0)) continue;
    const l = by.get(e.productName) ?? [];
    l.push(g); by.set(e.productName, l);
  }
  let best: [string, number[]] | undefined;
  for (const kv of by) if (!best || kv[1].length > best[1].length) best = kv;
  if (!best) return undefined;
  const name = best[0].length > 40 ? best[0].slice(0, 38).trimEnd() + '…' : best[0];
  return { one: `serving of ${name}`, many: `servings of ${name}`, grams: median(best[1]), fromProduct: true };
}

/** The measure to describe these foods in, for amounts around `grams`. */
export function servingUnit(groups: string[], grams: number, eats: readonly EatEvent[]): ServingUnit | undefined {
  const units = groups.length === 1 ? HOUSEHOLD[groups[0]] : undefined;
  const home = units?.find(u => grams >= u.grams / 4);
  // Under a quarter of the smallest everyday measure ("a little egg"), the
  // product it usually comes in says more.
  return home ?? productUnit(groups, eats) ?? units?.[units.length - 1];
}

const STEPS: [number, string][] = [
  [0.25, '¼'], [0.5, '½'], [0.75, '¾'], [1, '1'], [1.5, '1½'], [2, '2'], [2.5, '2½'],
  [3, '3'], [4, '4'], [5, '5'], [6, '6'], [8, '8'], [10, '10'], [12, '12'], [15, '15'], [20, '20'],
];

/** The easy number nearest to `v` units, or nothing outside ¼ to 25. */
function nearestStep(v: number): [number, string] | undefined {
  if (v < 0.19 || v > 25) return undefined;
  let best = STEPS[0];
  for (const s of STEPS) if (Math.abs(Math.log(s[0] / v)) < Math.abs(Math.log(best[0] / v))) best = s;
  return best;
}

/** "½ egg", "2 cups of milk", "1 serving of Nacho Chips". Rounded to an easy number. */
export function everyday(grams: number, unit: ServingUnit): string {
  const v = grams / unit.grams;
  if (v < 0.19) return `a little (under ¼ ${unit.one})`;
  if (v > 25) return `${Math.round(v)} ${unit.many}`;
  const best = nearestStep(v)!;
  return `${best[1]} ${best[0] > 1 ? unit.many : unit.one}`;
}

/** Just the number part ("½", "Under ¼"), for compact labels. */
export function count(grams: number, unit: ServingUnit): string {
  const v = grams / unit.grams;
  if (v < 0.19) return 'Under ¼';
  return everyday(grams, unit).replace(` ${unit.many}`, '').replace(` ${unit.one}`, '');
}

/** Two amounts (in units, a < b) as decimals, with just enough places to tell them apart. */
function apart(a: number, b: number): [string, string] {
  for (let p = 2; p <= 5; p++) {
    const x = +a.toPrecision(p), y = +b.toPrecision(p);
    if (x !== y) return [String(x), String(y)];
  }
  return [String(a), String(b)];
}

/**
 * Labels for the three amount bars, with what they count. The bars hold meals
 * with at most cuts[0], over cuts[0] up to cuts[1], and over cuts[1] (ties go
 * to the lower bar). The labels are easy numbers ("Up to ½", "½ to 1",
 * "Over 1"), and never read as the same range twice: when both cuts round to
 * the same number, they say which side of it each bar is on ("Less than 1",
 * "About 1", "More than 1") if that is true, and otherwise give the cuts as
 * decimals.
 */
export function thirdsLabels(cuts: [number, number], unit: ServingUnit): { labels: [string, string, string]; caption: string } {
  const caption = `Amount per meal, in ${unit.many}`;
  const v0 = cuts[0] / unit.grams, v1 = cuts[1] / unit.grams;
  const a = count(cuts[0], unit), b = count(cuts[1], unit);
  const lowUnder = a.startsWith('Under');
  const from = lowUnder ? '¼' : a;
  if (from !== b && !b.startsWith('Under')) return { labels: [lowUnder ? a : `Up to ${a}`, `${from} to ${b}`, `Over ${b}`], caption };
  const s = a === b ? nearestStep(v1) : undefined;
  if (s && v0 < s[0] && v1 >= s[0]) return { labels: [`Less than ${b}`, `About ${b}`, `More than ${b}`], caption };
  const [x, y] = apart(v0, v1);
  return { labels: [`Up to ${x}`, `${x} to ${y}`, `Over ${y}`], caption };
}

/**
 * Words for the two sides of the amount where symptoms start: the largest
 * amount without them most of the time (`upTo`) and the smallest with them
 * (`from`). Never the same words for both sides.
 */
export function stepWords(upTo: number, from: number, unit: ServingUnit): { below: string; above: string; head: string } {
  const lo = everyday(upTo, unit), hi = everyday(from, unit);
  if (lo !== hi) return { below: `up to ${lo}`, above: `from ${hi}`, head: `about ${hi}` };
  const v0 = upTo / unit.grams, v1 = from / unit.grams;
  const s = nearestStep(v1);
  if (s && v0 < s[0] && v1 >= s[0]) return { below: `under ${hi}`, above: `from ${hi}`, head: `about ${hi}` };
  const [x, y] = apart(v0, v1);
  const words = (n: string) => `${n} ${n === '1' ? unit.one : unit.many}`;
  return { below: `up to ${words(x)}`, above: `from ${words(y)}`, head: `about ${words(y)}` };
}

/**
 * The line under the amount bars. "More of it, more often" only when the bars
 * climb from each to the next and the trend test passed; when only the top
 * bar stands out, it says just that.
 */
export function doseNote(dose: Pick<DoseSteps, 'rising' | 'topOnly'>, topLabel?: string): string {
  if (dose.rising) return 'More of it, more often: a sign the link is real.';
  if (dose.topOnly) {
    const at = topLabel ? `the largest amounts (${topLabel.charAt(0).toLowerCase()}${topLabel.slice(1)})` : 'the largest amounts';
    return `Symptoms were clearly more common only after ${at}. The two smaller amounts show no clear difference.`;
  }
  return 'How often symptoms followed smaller and larger amounts.';
}

/**
 * The everyday part of a package's serving size: "1 cup (240 ml)" -> "1 cup",
 * "2 cookies (30g)" -> "2 cookies". Nothing when it only gives a weight.
 */
export function servingWords(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const t = text.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || /^[\d.,\s]*(g|gr|grams?|ml|mg|kg|l|oz|fl\.? ?oz)\.?$/i.test(t) || !/[a-z]{3,}/i.test(t)) return undefined;
  return t.length > 30 ? undefined : t;
}
