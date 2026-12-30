// Tests for the three logging levels: who gets which level, what each one
// shows, the setup screen's accuracy lines, and the simulated users the lines
// were measured on (test/measure-levels.ts measures them on more users).
// Run: npx tsx test/levels.test.ts
import {
  LEVEL_ACCURACY, LOG_LEVELS, effectiveLevel, isLogLevel, levelAccuracyLine, levelFeatures,
} from '../src/lib/logLevel';
import { trainModel } from '../src/lib/inference';
import { engineReactions } from '../src/lib/stool';
import { firstDays, simulateLevel } from './sim/levels';

process.env.TZ = 'UTC';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

// ---------- who gets which level ----------
check('a picked level is kept', effectiveLevel('light', true) === 'light' && effectiveLevel('standard', false) === 'standard');
check('an install from before levels stays on Full', effectiveLevel(undefined, true) === 'full');
check('a new install is asked', effectiveLevel(undefined, false) === undefined);
check('a bad stored value is ignored', effectiveLevel('everything', true) === 'full' && !isLogLevel(3));

// ---------- what each level shows ----------
{
  const [l, s, f] = LOG_LEVELS.map(levelFeatures);
  check('Light: no cause chips, no bowel log, quick log first', !l.causeChips && !l.bowelLog && !l.noneOfTheOthers && !l.scanFirst);
  check('Standard: cause chips and scanning first, no bowel log', s.causeChips && s.scanFirst && !s.bowelLog && !s.noneOfTheOthers);
  check('Full: everything', f.causeChips && f.bowelLog && f.noneOfTheOthers && f.scanFirst);
  const none = levelFeatures(undefined);
  check('no level (still loading) shows everything, as before levels', none.causeChips && none.bowelLog && none.noneOfTheOthers);
}

// ---------- accuracy lines ----------
{
  const acc = { light: { found: 0.5, medianDay: 42, wrong: 0.02 }, standard: { found: 0.8, medianDay: 28, wrong: 0.02 },
    full: { found: 0.9, medianDay: 21, wrong: 0.02 } };
  check('Light is the baseline', levelAccuracyLine('light', acc).startsWith('The baseline: finds about 5 in 10 of the causes'), levelAccuracyLine('light', acc));
  check('others say how many times as many, and how much sooner', levelAccuracyLine('standard', acc) === 'Finds about 1.6× as many causes as Light, usually 2 weeks sooner.',
    levelAccuracyLine('standard', acc));
  check('a week sooner reads as a week', levelAccuracyLine('full', { ...acc, full: { found: 0.9, medianDay: 35, wrong: 0 } }).endsWith('usually a week sooner.'));
  check('no gain reads as about as many', levelAccuracyLine('full', { ...acc, full: { found: 0.51, medianDay: 42, wrong: 0 } }) === 'Finds about as many causes as Light.');
  check('the shipped figures are filled in', LOG_LEVELS.every(l => LEVEL_ACCURACY[l].found > 0 && LEVEL_ACCURACY[l].medianDay > 0));
  check('more detail never shows as finding less', LEVEL_ACCURACY.light.found <= LEVEL_ACCURACY.standard.found
    && LEVEL_ACCURACY.standard.found <= LEVEL_ACCURACY.full.found);
  check('the lines name no condition', LOG_LEVELS.every(l => !/diagnos|intoleran|allerg|IBS|disease/i.test(levelAccuracyLine(l))));
}

// ---------- simulated users ----------
{
  const a = simulateLevel(101, 'milk', 'light', 28), b = simulateLevel(101, 'milk', 'full', 28);
  check('the same person eats the same at every level', a.eats.length === b.eats.length
    && a.eats.every((e, i) => e.timestamp === b.eats[i].timestamp));
  check('...and has the same symptoms', a.reactions.length === b.reactions.length
    && a.reactions.every((r, i) => r.timestamp === b.reactions[i].timestamp));
  check('Light quick logs leave the list open; Full ones close it', a.eats.filter(e => e.quick).every(e => !e.absent)
    && b.eats.filter(e => e.quick).every(e => !!e.absent));
  check('Light marks no causes; Full logs bowel movements', a.checkins.every(c => !c.causes) && !a.bowels.length && b.bowels.length > 28);
  const cut = firstDays(b, 14);
  check('the first days are cut cleanly', cut.checkins.length === 14 && cut.eats.length === 56);

  // stress shows up only where the check-in asks about it
  let light = 0, std = 0;
  for (let k = 1; k <= 6; k++) {
    const fit = (lvl: 'light' | 'standard') => {
      const u = simulateLevel(k * 7919 + 17, 'stress', lvl, 42);
      return trainModel(u.eats, engineReactions(u.reactions, u.bowels), u.checkins);
    };
    if ((fit('light').causes ?? []).some(c => c.cause === 'stress')) light++;
    if ((fit('standard').causes ?? []).some(c => c.cause === 'stress')) std++;
  }
  check('stress is found at Standard, not at Light', light === 0 && std >= 4, `${light} vs ${std} of 6`);
}

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nAll level tests passed');
