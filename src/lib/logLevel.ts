// How much the person logs each day: three levels, picked at setup and
// changeable later. The level only decides which questions the app puts in
// front of them; the engine reads whatever is logged, at any level.
//
// - light: symptoms, each meal by tapping its main foods (or a recent one
//   again), and one tap at the evening check-in.
// - standard: adds scanning or searching meals (amounts known) and the
//   check-in's "anything else" chips (stress, sleep, alcohol...).
// - full: adds the bowel log with stool type and "none of the other foods
//   were in it" on quick logs. This is how the app worked before levels, so
//   existing installs stay on it.

export type LogLevel = 'light' | 'standard' | 'full';
export const LOG_LEVELS: LogLevel[] = ['light', 'standard', 'full'];
export const LOG_LEVEL_KEY = 'logLevel';

export const isLogLevel = (x: unknown): x is LogLevel => typeof x === 'string' && (LOG_LEVELS as string[]).includes(x);

/**
 * The level in effect: the stored one, or for an install from before levels
 * (one with logs), full, so nothing it had goes away. A new install with no
 * level yet gets undefined: the setup screen asks.
 */
export function effectiveLevel(stored: unknown, hasLogs: boolean): LogLevel | undefined {
  if (isLogLevel(stored)) return stored;
  return hasLogs ? 'full' : undefined;
}

/** What each level puts on screen. */
export interface LevelFeatures {
  causeChips: boolean;      // the check-in's "anything else" chips
  bowelLog: boolean;        // the bowel movement tab on the symptom sheet
  noneOfTheOthers: boolean; // "none of the other foods were in it" on a quick log
  scanFirst: boolean;       // the meal sheet leads with scanning, not the quick log
}

export function levelFeatures(level: LogLevel | undefined): LevelFeatures {
  const l = level ?? 'full';
  return {
    causeChips: l !== 'light',
    bowelLog: l === 'full',
    noneOfTheOthers: l === 'full',
    scanFirst: l !== 'light',
  };
}

/** Name and daily ask, as the setup screen shows them. */
export const LEVEL_INFO: Record<LogLevel, { name: string; asks: string }> = {
  light: { name: 'Light', asks: 'Log symptoms, tap the main foods in each meal, and confirm each evening with one tap.' },
  standard: { name: 'Standard', asks: 'Also scan or look up most meals so amounts are known, and tick stress, poor sleep or alcohol each evening.' },
  full: { name: 'Full', asks: 'Also log every bowel movement with its stool type, and mark when a quick log lists everything in the meal.' },
};

/**
 * Measured with test/measure-levels.ts (see test/sim/levels.ts for how each
 * level logs): simulated people with one planted cause each (milk, larger
 * amounts of milk only, egg with hives, stress, milk with loose stools) or
 * none, logging every day for 8 weeks.
 * - found: share of planted causes named at 8 weeks
 * - medianDay: day by which half of the planted causes were first named
 * - wrong: share of people with any link to something that wasn't the cause
 */
// 60 simulated people per cause and level, Dec 30, 2026 (docs/LOGGING-LEVELS.md).
export const LEVEL_ACCURACY: Record<LogLevel, { found: number; medianDay: number; wrong: number }> = {
  light: { found: 0.58, medianDay: 42, wrong: 0.07 },
  standard: { found: 0.90, medianDay: 21, wrong: 0.07 },
  full: { found: 1.00, medianDay: 21, wrong: 0.06 },
};

const times = (x: number) => {
  const r = Math.round(x * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}×`;
};
const inWords = (share: number) => `${Math.round(share * 10)} in 10`;

/** One line on how much a level finds, next to Light. */
export function levelAccuracyLine(level: LogLevel, acc = LEVEL_ACCURACY): string {
  const base = acc.light, a = acc[level];
  if (level === 'light') return `The baseline: finds about ${inWords(base.found)} of the causes in simulated users within 8 weeks.`;
  const parts: string[] = [];
  const ratio = base.found > 0 ? a.found / base.found : Infinity;
  parts.push(ratio >= 1.05 ? `Finds about ${times(ratio)} as many causes as Light` : 'Finds about as many causes as Light');
  const sooner = Math.round((base.medianDay - a.medianDay) / 7);
  if (sooner >= 1) parts.push(`usually ${sooner === 1 ? 'a week' : `${sooner} weeks`} sooner`);
  return `${parts.join(', ')}.`;
}
