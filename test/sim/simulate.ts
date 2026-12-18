// Synthetic users for testing the inference engine end to end.
// Deterministic: the same seed always produces the same user.
import type { EatEvent, ReactionEvent, CheckIn, SymptomKey } from '../../src/types';
import { dayKey } from '../../src/lib/inference';

const HOUR = 3600_000, DAY = 24 * HOUR;

export function mulberry(a: number) {
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// grams per serving of each trigger group, for realistic multi-group processed foods
export const CATALOG: Record<string, number>[] = [
  { gluten: 30, milk: 120, fructose: 2, citrus: 0.1 },                          // cereal + milk
  { gluten: 45, soy: 1, seed_oils: 2, yeast: 1, emulsifiers: 0.3, gums: 0.1 },  // sandwich bread
  { milk: 150, gums: 0.5, carrageenan: 0.2, fructose: 8 },                      // flavored yogurt
  { corn: 25, seed_oils: 8, msg: 0.3, milk: 1, onion: 0.3, garlic: 0.2, citrus: 0.1 }, // nacho chips
  { gluten: 20, seed_oils: 6, soy: 0.3, cocoa: 4, milk: 2, emulsifiers: 0.2 },  // chocolate cookie
  { peanut: 20, seed_oils: 3, fructose: 2 },                                    // peanut butter
  { tomato: 80, garlic: 1, onion: 3, citrus: 0.3 },                             // pasta sauce
  { gluten: 80 },                                                               // pasta
  { soy: 3, gluten: 4, histamine: 5, msg: 0.5, garlic: 1, onion: 1, seed_oils: 4, gums: 0.2 }, // stir fry
  { oats: 30, fructose: 6, seed_oils: 3, tree_nut: 5 },                         // granola bar
  { milk: 30, histamine: 30, phosphates: 0.5 },                                 // cheese slices
  { nitrites: 0.05, phosphates: 0.3, msg: 0.2, corn: 1, histamine: 40 },        // deli meat
  { caffeine: 0.1, artificial_sweeteners: 0.1, citrus: 0.3, phosphates: 0.2, benzoates: 0.05 }, // diet soda
  { coconut: 10, gums: 0.3, emulsifiers: 0.2 },                                 // coconut creamer
  { gos_legumes: 60, garlic: 1, citrus: 0.3, sesame: 5 },                       // hummus
  { egg: 50, milk: 10 },                                                        // egg dish
  { corn: 30, seed_oils: 2, citrus: 0.1, azo_dyes: 0.05 },                      // tortilla snack
  { polyols: 8, cocoa: 5, milk: 3, emulsifiers: 0.2 },                          // sugar-free chocolate
  { fish: 80, soy: 1, seed_oils: 3 },                                           // canned tuna
  { milk: 60, fructose: 15, gums: 0.4, carrageenan: 0.1, cocoa: 3 },            // ice cream
];

const ALL_GROUPS = [...new Set(CATALOG.flatMap(m => Object.keys(m)))];

export interface Scenario {
  trigger?: string;          // group that causes reactions
  thresh: number;            // grams of the trigger needed to react
  pTrig: number;             // chance of reacting when over threshold
  reactSym: SymptomKey;
  bgPerDay: number;          // background (non-food) symptom days
  bgSym?: SymptomKey;
  illnessPerDay?: number;    // chance a 2-4 day stretch of daily symptoms starts (stomach bug etc.)
  mealsPerDay: number;
  scanProb: number;          // share of meals scanned; the rest are unscanned (or not logged)
  logUnscanned: boolean;     // unscanned meals logged with the "didn't scan" entry
  // ...or with picked ingredients instead: 'all' lists every group (and says so),
  // 'main' picks only the main ones (>= 5 g) and leaves the list open
  logQuick?: 'all' | 'main';
  reactionLogProb: number;   // share of real reactions the user logs
  checkinProb: number;       // share of days with an end-of-day check-in (0 = never uses it)
  days: number;
  // A second food eaten in the same sitting as another, logged as its own
  // scan (e.g. a granola bar with yogurt): when catalog item `with` is eaten,
  // item `add` is eaten too with chance `p`. `add` is otherwise never eaten.
  companion?: { with: number; add: number; p: number };
  // Reactions from a total built up across meals (histamine intolerance):
  // a meal with the group sets off symptoms once the group's grams over the
  // last `hours`, this meal included, reach `thresh`.
  load?: { group: string; thresh: number; hours: number };
  // Hours from a trigger meal to the symptom, drawn evenly in [lo, hi] (default 1 to 6).
  delayH?: [number, number];
}

export const BASE: Scenario = {
  thresh: 1, pTrig: 0.8, reactSym: 'bloating', bgPerDay: 0.15,
  mealsPerDay: 4, scanProb: 1, logUnscanned: false, reactionLogProb: 1, checkinProb: 0, days: 30,
};

export function simulate(seed: number, s: Scenario) {
  const r = mulberry(seed);
  const t0 = Date.parse('2026-06-01T00:00:00');
  const eats: EatEvent[] = []; const reactions: ReactionEvent[] = []; const checkins: CheckIn[] = [];
  const slots = [8, 12.5, 15.5, 19, 21].slice(0, s.mealsPerDay);
  let illnessLeft = 0;
  const loadLog: { t: number; g: number }[] = [];
  for (let d = 0; d < s.days; d++) {
    const dayStart = t0 + d * DAY;
    const dayReactions: ReactionEvent[] = [];
    for (const h of slots) {
      let mi = Math.floor(r() * CATALOG.length);
      while (s.companion && mi === s.companion.add) mi = Math.floor(r() * CATALOG.length);
      const items = [mi];
      if (s.companion && mi === s.companion.with && r() < s.companion.p) items.push(s.companion.add);
      const ts = dayStart + (h + (r() - 0.5)) * HOUR;
      let triggered = false;
      items.forEach((ci, k) => {
        const meal = CATALOG[ci];
        const t = ts + k * 5 * 60_000;
        if (r() < s.scanProb) {
          eats.push({ barcode: `c${ci}`, productName: `item ${ci}`, timestamp: t, portionGrams: 100, exposures: meal });
        } else if (s.logQuick) {
          const picked = Object.keys(meal).filter(g => s.logQuick === 'all' || meal[g] >= 5);
          eats.push({ barcode: 'quick', productName: 'Home cooking', timestamp: t, portionGrams: 0,
            exposures: Object.fromEntries(picked.map(g => [g, 1])), quick: true,
            ...(s.logQuick === 'all' ? { absent: ALL_GROUPS.filter(g => !picked.includes(g)) } : {}) });
        } else if (s.logUnscanned) {
          eats.push({ barcode: '', productName: 'Unscanned meal', timestamp: t, portionGrams: 0, exposures: {}, unscanned: true });
        }
        if (s.trigger && (meal[s.trigger] ?? 0) >= s.thresh) triggered = true;
        const lg = s.load ? meal[s.load.group] ?? 0 : 0;
        if (s.load && lg > 0) {
          loadLog.push({ t, g: lg });
          const total = loadLog.filter(x => t - x.t < s.load!.hours * HOUR).reduce((a, x) => a + x.g, 0);
          if (total >= s.load.thresh) triggered = true;
        }
      });
      if (triggered && r() < s.pTrig) {
        const [dlo, dhi] = s.delayH ?? [1, 6];
        dayReactions.push({ timestamp: ts + (dlo + r() * (dhi - dlo)) * HOUR, symptom: s.reactSym, severity: 2 });
      }
    }
    if (r() < s.bgPerDay) {
      dayReactions.push({ timestamp: dayStart + (9 + r() * 13) * HOUR, symptom: s.bgSym ?? s.reactSym, severity: 1 });
    }
    if (illnessLeft === 0 && s.illnessPerDay && r() < s.illnessPerDay) illnessLeft = 2 + Math.floor(r() * 3);
    if (illnessLeft > 0) {
      illnessLeft--;
      dayReactions.push({ timestamp: dayStart + (10 + r() * 10) * HOUR, symptom: s.bgSym ?? s.reactSym, severity: 2 });
    }
    for (const x of dayReactions) if (r() < s.reactionLogProb) reactions.push(x);
    if (r() < s.checkinProb) checkins.push({ day: dayKey(dayStart + 12 * HOUR), status: dayReactions.length ? 'some' : 'none', at: dayStart + 22 * HOUR });
  }
  return { eats, reactions, checkins };
}
