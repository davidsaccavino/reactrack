// Synthetic users whose symptoms follow a meal pattern (large, high-fat
// meals bring on reflux), not a food. Portions vary, so the same food is
// sometimes a small meal and sometimes a big one, and each meal carries its
// calories and macros as a scanned label would give them.
import type { EatEvent, ReactionEvent, CheckIn, SymptomKey } from '../../src/types';
import { dayKey } from '../../src/lib/inference';
import { CATALOG, mulberry } from './simulate';

const HOUR = 3600_000, DAY = 24 * HOUR;

// per catalog item at its usual portion: kcal, fat, fiber, sugars (grams)
export const CATALOG_NUTRIENTS: [number, number, number, number][] = [
  [260, 8, 3, 14], [150, 4, 3, 3], [180, 6, 0, 18], [300, 26, 3, 1], [250, 22, 1, 14],
  [380, 32, 3, 3], [70, 3, 3, 6], [300, 2, 3, 2], [380, 20, 4, 8], [220, 9, 3, 10],
  [360, 30, 0, 1], [140, 12, 0, 1], [0, 0, 0, 0], [80, 8, 0, 1], [250, 14, 6, 1],
  [230, 15, 0, 1], [220, 12, 2, 1], [260, 22, 4, 1], [180, 6, 0, 0], [280, 14, 1, 24],
];

export interface MealScenario {
  days: number;
  fatThresh: number;          // grams of fat in a meal that bring on symptoms
  pTrig: number;
  sym: SymptomKey;
  bgPerDay: number;           // background symptom days (same kind)
  checkinProb: number;
  portion: [number, number];  // portion size range, as a multiple of the usual
}

export const MEAL_BASE: MealScenario = {
  days: 60, fatThresh: 40, pTrig: 0.8, sym: 'reflux', bgPerDay: 0.15, checkinProb: 0.9, portion: [0.6, 2.2],
};

export function simulateMeals(seed: number, s: MealScenario) {
  const r = mulberry(seed);
  const t0 = Date.parse('2026-06-01T00:00:00');
  const eats: EatEvent[] = []; const reactions: ReactionEvent[] = []; const checkins: CheckIn[] = [];
  let highFat = 0;
  for (let d = 0; d < s.days; d++) {
    const dayStart = t0 + d * DAY;
    let any = false;
    for (const h of [8, 12.5, 15.5, 19]) {
      const ci = Math.floor(r() * CATALOG.length);
      const k = s.portion[0] + r() * (s.portion[1] - s.portion[0]);
      const ts = dayStart + (h + (r() - 0.5)) * HOUR;
      const [kcal, fat, fiber, sugars] = CATALOG_NUTRIENTS[ci].map(v => Math.round(v * k * 10) / 10);
      const exposures = Object.fromEntries(Object.entries(CATALOG[ci]).map(([g, v]) => [g, Math.round(v * k * 1000) / 1000]));
      eats.push({ barcode: `c${ci}`, productName: `item ${ci}`, timestamp: ts, portionGrams: Math.round(100 * k), exposures,
        nutrition: { kcal, fat, fiber, sugars } });
      if (fat >= s.fatThresh) {
        highFat++;
        if (r() < s.pTrig) { reactions.push({ timestamp: ts + (0.5 + r() * 2) * HOUR, symptom: s.sym, severity: 2 }); any = true; }
      }
    }
    if (r() < s.bgPerDay) { reactions.push({ timestamp: dayStart + (9 + r() * 13) * HOUR, symptom: s.sym, severity: 1 }); any = true; }
    if (r() < s.checkinProb) checkins.push({ day: dayKey(dayStart + 12 * HOUR), status: any ? 'some' : 'none', at: dayStart + 22 * HOUR });
  }
  return { eats, reactions, checkins, highFat };
}
