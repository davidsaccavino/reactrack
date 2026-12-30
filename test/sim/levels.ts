// Simulated users for the three logging levels (src/lib/logLevel.ts): the
// same person, eating and reacting the same way, logged three ways.
// Deterministic: the same seed and cause give the same days at every level,
// so the levels differ only in what gets written down.
//
// How each level logs (the assumptions behind the setup screen's numbers):
// - light: 25% of meals carry full ingredients and amounts (a scan, or a
//   recent meal tapped again); the rest are quick logs of the main foods in
//   them (5 g or more), list left open. No check-in causes, no bowel log.
// - standard: 75% scanned or searched, 25% quick logs of the main foods.
//   Stress, poor sleep and alcohol ticked on the check-in.
// - full: as standard, but quick logs list every food in the meal and tick
//   "none of the other foods were in it", and every bowel movement is logged
//   with its stool type.
// At every level each symptom the person notices is logged and every day is
// checked in, so the comparison is of the levels done fully, not of how well
// people keep them up. A loose stool on its own (no other symptom) is
// logged as a symptom at light and standard only half the time.
import type { BowelEvent, CheckIn, EatEvent, OtherCause, ReactionEvent, StoolForm, SymptomId } from '../../src/types';
import type { LogLevel } from '../../src/lib/logLevel';
import { dayKey } from '../../src/lib/inference';
import { CATALOG, mulberry } from './simulate';

const HOUR = 3600_000, DAY = 24 * HOUR;
const ALL_GROUPS = [...new Set(CATALOG.flatMap(m => Object.keys(m)))];

export type TrueCause = 'milk' | 'milk_large' | 'egg_skin' | 'stress' | 'milk_loose' | 'none';
export const TRUE_CAUSES: TrueCause[] = ['milk', 'milk_large', 'egg_skin', 'stress', 'milk_loose', 'none'];

/** What a correct answer names: a food group, or a check-in cause, for a kind of symptom. */
export const ANSWER: Record<Exclude<TrueCause, 'none'>, { group?: string; cause?: OtherCause; cls: 'gi' | 'skin' }> = {
  milk: { group: 'milk', cls: 'gi' },
  milk_large: { group: 'milk', cls: 'gi' },
  egg_skin: { group: 'egg', cls: 'skin' },
  stress: { cause: 'stress', cls: 'gi' },
  milk_loose: { group: 'milk', cls: 'gi' },
};

export const LEVEL_SIM: Record<LogLevel, { scanShare: number; quick: 'main' | 'all'; causes: boolean; bowels: boolean }> = {
  light: { scanShare: 0.25, quick: 'main', causes: false, bowels: false },
  standard: { scanShare: 0.75, quick: 'main', causes: true, bowels: false },
  full: { scanShare: 0.75, quick: 'all', causes: true, bowels: true },
};

const TICKS: [OtherCause, number][] = [['stress', 0.25], ['poor_sleep', 0.2], ['alcohol', 0.15]];

export interface LevelUser { eats: EatEvent[]; reactions: ReactionEvent[]; checkins: CheckIn[]; bowels: BowelEvent[] }

export function simulateLevel(seed: number, cause: TrueCause, level: LogLevel, days: number): LevelUser {
  // Two streams: `life` decides what happens (the same at every level),
  // `log` decides how it gets written down.
  const life = mulberry(seed), log = mulberry(seed ^ 0x5bd1e995);
  const how = LEVEL_SIM[level];
  const t0 = Date.parse('2026-06-01T00:00:00');
  const eats: EatEvent[] = [], reactions: ReactionEvent[] = [], checkins: CheckIn[] = [], bowels: BowelEvent[] = [];
  const slots = [8, 12.5, 15.5, 19];
  for (let d = 0; d < days; d++) {
    const day0 = t0 + d * DAY;
    const on = TICKS.filter(([, p]) => life() < p).map(([c]) => c);
    const noticed: ReactionEvent[] = [];
    const loose: number[] = [];
    for (const h of slots) {
      const ci = Math.floor(life() * CATALOG.length);
      const meal = CATALOG[ci];
      const ts = day0 + (h + (life() - 0.5)) * HOUR;
      const scanned = log() < how.scanShare;
      if (scanned) {
        eats.push({ barcode: `c${ci}`, productName: `item ${ci}`, timestamp: ts, portionGrams: 100, exposures: meal });
      } else {
        const picked = Object.keys(meal).filter(g => how.quick === 'all' || meal[g] >= 5);
        eats.push({ barcode: 'quick', productName: 'Home cooking', timestamp: ts, portionGrams: 0, quick: true,
          exposures: Object.fromEntries(picked.map(g => [g, 1])),
          ...(how.quick === 'all' ? { absent: ALL_GROUPS.filter(g => !picked.includes(g)) } : {}) });
      }
      const later = (lo: number, span: number) => ts + (lo + life() * span) * HOUR;
      const milk = meal.milk ?? 0;
      if (cause === 'milk' && milk >= 1 && life() < 0.6) noticed.push({ timestamp: later(1, 5), symptom: 'bloating', severity: 2 });
      if (cause === 'milk_large' && milk >= 20 && life() < 0.8) noticed.push({ timestamp: later(1, 5), symptom: 'bloating', severity: 2 });
      if (cause === 'egg_skin' && (meal.egg ?? 0) >= 1 && life() < 0.7) noticed.push({ timestamp: later(0.3, 2), symptom: 'hives', severity: 2 });
      if (cause === 'stress' && on.includes('stress') && life() < 0.3) noticed.push({ timestamp: later(1, 3), symptom: 'stomach_pain', severity: 2 });
      if (cause === 'milk_loose' && milk >= 1 && life() < 0.6) loose.push(later(2, 6));
    }
    if (life() < 0.15) noticed.push({ timestamp: day0 + (9 + life() * 12) * HOUR, symptom: 'bloating' as SymptomId, severity: 1 });
    reactions.push(...noticed);
    // every bowel movement of the day: one or two typical ones, plus any loose ones
    const typical = 1 + (life() < 0.4 ? 1 : 0);
    const stools: { t: number; form: StoolForm }[] = [];
    for (let k = 0; k < typical; k++) stools.push({ t: day0 + (7 + life() * 14) * HOUR, form: (3 + Math.floor(life() * 3)) as StoolForm });
    for (const t of loose) stools.push({ t, form: (life() < 0.5 ? 6 : 7) as StoolForm });
    if (how.bowels) for (const s of stools) bowels.push({ timestamp: s.t, form: s.form });
    else for (const t of loose) if (log() < 0.5) reactions.push({ timestamp: t, symptom: 'diarrhea', severity: 1 });
    checkins.push({ day: dayKey(day0 + 12 * HOUR), status: noticed.length || loose.length ? 'some' : 'none', at: day0 + 22 * HOUR,
      ...(how.causes && on.length ? { causes: on } : {}) });
  }
  return { eats, reactions, checkins, bowels };
}

/** The user's logs up to the end of day `n` (1-based). */
export function firstDays(u: LevelUser, n: number): LevelUser {
  const end = Date.parse('2026-06-01T00:00:00') + n * DAY;
  return {
    eats: u.eats.filter(e => e.timestamp < end), reactions: u.reactions.filter(r => r.timestamp < end),
    bowels: u.bowels.filter(b => b.timestamp < end), checkins: u.checkins.filter(c => Date.parse(`${c.day}T12:00:00`) < end),
  };
}
