// Simulated users for the engine beyond food: check-in causes that bring on
// symptoms (or don't), late dinners followed by heartburn noticed on waking,
// and symptoms the person added themselves. Deterministic per seed.
import type { CheckIn, EatEvent, OtherCause, ReactionEvent, SymptomId } from '../../src/types';
import { dayKey } from '../../src/lib/inference';
import { CATALOG, mulberry } from './simulate';

const HOUR = 3600_000, DAY = 24 * HOUR;

export interface BeyondScenario {
  days: number;
  bgPerDay: number;                 // symptom days unrelated to anything
  bgSym: SymptomId;
  // a food trigger, as in simulate.ts (milk >= thresh -> sym, chance p)
  food?: { group: string; thresh: number; p: number; sym: SymptomId };
  // causes ticked on the check-in, each on its own share of days, whether or not they do anything
  ticks: Partial<Record<OtherCause, number>>;
  // a cause that brings on symptoms: on its days, each meal is followed by `sym` with chance p
  cause?: { name: OtherCause; p: number; sym: SymptomId };
  // on days with `cause`, each meal is one with `group` in it with chance `share` (a food eaten more on those days)
  bias?: { cause: OtherCause; group: string; share: number };
  // dinner is late (21:30 instead of 18:30) on this share of days; bedtime 23:00, up at 07:00
  lateShare?: number;
  // a late dinner is followed by `sym` in the night with chance p, noticed on waking
  late?: { p: number; sym: SymptomId; markOvernight: boolean };
  // an evening drink (logged with the drink logger) on this share of days,
  // one of DRINK_MENU; `tick`: the person also ticks "Had alcohol" those days.
  // A `cause` named alcohol acts on drink days, ticked or not.
  drinks?: { share: number; tick: boolean };
}

/** Drinks as the drink logger logs them: grams per group (share of mass x grams) and grams of alcohol. */
export const DRINK_MENU: { name: string; grams: number; alcoholG: number; groups: Record<string, number> }[] = [
  { name: 'Beer', grams: 356, alcoholG: 13.9, groups: { alcohol: 1, gluten: 1 } },
  { name: 'Red wine', grams: 147, alcoholG: 15.6, groups: { alcohol: 1, histamine: 1, sulfites: 1 } },
  { name: 'Hard cider', grams: 360, alcoholG: 14.4, groups: { alcohol: 1, fructose: 1, polyols: 1, sorbitol: 1, sulfites: 1 } },
  { name: 'Vodka (with tonic)', grams: 42, alcoholG: 14, groups: { alcohol: 1 } },
];

export const BEYOND_BASE: BeyondScenario = { days: 40, bgPerDay: 0.15, bgSym: 'bloating', ticks: {} };
export const SLEEP_2300_0700 = { bed: 23 * 60, wake: 7 * 60 };

export function simulateBeyond(seed: number, s: BeyondScenario) {
  const r = mulberry(seed);
  const t0 = Date.parse('2026-06-01T00:00:00');
  const eats: EatEvent[] = [], reactions: ReactionEvent[] = [], checkins: CheckIn[] = [];
  for (let d = 0; d < s.days; d++) {
    const day0 = t0 + d * DAY;
    const causes = (Object.entries(s.ticks) as [OtherCause, number][]).filter(([, p]) => r() < p).map(([c]) => c);
    const late = r() < (s.lateShare ?? 0);
    const drinkDay = !!s.drinks && r() < s.drinks.share;
    if (drinkDay && s.drinks!.tick && !causes.includes('alcohol')) causes.push('alcohol');
    const causeOn = (c: OtherCause) => causes.includes(c) || (c === 'alcohol' && drinkDay);
    const slots = [8, 12.5, 15.5, late ? 21.5 : 18.5];
    slots.forEach((h, k) => {
      const pool = s.bias && causes.includes(s.bias.cause) && r() < s.bias.share
        ? CATALOG.filter(m => (m[s.bias!.group] ?? 0) > 0) : CATALOG;
      const meal = pool[Math.floor(r() * pool.length)];
      const ts = day0 + (h + (r() - 0.5) * 0.5) * HOUR;
      eats.push({ barcode: `c${k}`, productName: 'item', timestamp: ts, portionGrams: 100, exposures: meal });
      if (s.food && (meal[s.food.group] ?? 0) >= s.food.thresh && r() < s.food.p) {
        reactions.push({ timestamp: ts + (1 + r() * 5) * HOUR, symptom: s.food.sym, severity: 2 });
      }
      if (s.cause && causeOn(s.cause.name) && r() < s.cause.p) {
        reactions.push({ timestamp: ts + (1 + r() * 3) * HOUR, symptom: s.cause.sym, severity: 2 });
      }
      if (s.late && late && k === 3 && r() < s.late.p) {
        // starts in the night; logged at about 7 am
        const wakeT = day0 + DAY + (7 + r() * 0.5) * HOUR;
        reactions.push({ timestamp: wakeT, symptom: s.late.sym, severity: 2, ...(s.late.markOvernight ? { overnight: true } : {}) });
      }
    });
    if (drinkDay) {
      const d = DRINK_MENU[Math.floor(r() * DRINK_MENU.length)];
      const ts = day0 + (20 + r()) * HOUR;
      const exposures = Object.fromEntries(Object.entries(d.groups).map(([g, sh]) => [g, sh * d.grams]));
      const rough = Object.keys(d.groups).length >= 2 ? { rough: Object.keys(d.groups).sort() } : {};
      eats.push({ barcode: `usda:${d.name}`, productName: d.name, timestamp: ts, portionGrams: d.grams, exposures, alcoholG: d.alcoholG,
        food: { source: 'usda', id: d.name, amount: 1, unit: 'glass', groups: d.groups, ...rough, mv: 7 } });
      if (d.name.startsWith('Vodka')) {
        eats.push({ barcode: 'usda:tonic', productName: 'Tonic (mixer)', timestamp: ts, portionGrams: 152, exposures: {},
          food: { source: 'usda', id: 'tonic', amount: 1, unit: 'mixer', groups: {}, mv: 7 } });
      }
      if (s.food && (exposures[s.food.group] ?? 0) >= s.food.thresh && r() < s.food.p) {
        reactions.push({ timestamp: ts + (1 + r() * 5) * HOUR, symptom: s.food.sym, severity: 2 });
      }
      if (s.cause && causeOn(s.cause.name) && r() < s.cause.p) {
        reactions.push({ timestamp: ts + (1 + r() * 3) * HOUR, symptom: s.cause.sym, severity: 2 });
      }
    }
    if (r() < s.bgPerDay) reactions.push({ timestamp: day0 + (9 + r() * 12) * HOUR, symptom: s.bgSym, severity: 1 });
    checkins.push({ day: dayKey(day0 + 12 * HOUR), status: 'some', at: day0 + 22 * HOUR, ...(causes.length ? { causes } : {}) });
  }
  return { eats, reactions, checkins };
}
