// Tests for the engine beyond food: the person's own symptoms, check-in
// causes judged beside foods, eating close to bed, and symptoms noticed on
// waking. Rates on simulated users (test/sim/beyond.ts) use small samples
// here; test/measure-beyond.ts measures them on more users.
// Run: npx tsx test/beyond.test.ts
import {
  CLASS_OF, classOf, getCustomSymptoms, setCustomSymptoms, symptomDef, type CheckIn, type EatEvent, type ReactionEvent,
} from '../src/types';
import { CAUSE, LATE, isLateMeal, nightHours, trainModel, validSleep } from '../src/lib/inference';
import {
  hhmmToMinutes, makeCustomSymptom, mergeCustomSymptoms, minutesToHHMM, parseCustomSymptoms, parseSleepTimes,
} from '../src/lib/customSymptoms';
import { causePlausible, causeReported, plausible } from '../src/lib/mechanisms';
import { parseBundle } from '../src/db';
import { BEYOND_BASE, SLEEP_2300_0700, simulateBeyond, type BeyondScenario } from './sim/beyond';
import { mulberry } from './sim/simulate';

process.env.TZ = 'UTC';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const pct = (x: number) => `${Math.round(x * 100)}%`;
const HOUR = 3600_000, DAY = 24 * HOUR;

// ---------- the person's own symptoms ----------
{
  const joint = makeCustomSymptom('  Joint   pain ', 'skin', 'day', [], 5)!;
  check('a new symptom gets a key from its name', joint.key === 'custom:joint-pain' && joint.label === 'Joint pain');
  check('a built-in name is refused', makeCustomSymptom('bloating', 'gi', 'hours', []) === null);
  check('an empty name is refused', makeCustomSymptom('   ', 'gi', 'hours', []) === null);
  check('the same name twice is refused', makeCustomSymptom('joint PAIN', 'gi', 'hours', [joint]) === null);
  const other = makeCustomSymptom('Joint-pain!', 'gi', 'fast', [{ ...joint, label: 'Something' }])!;
  check('a clashing key gets a number', other.key === 'custom:joint-pain-2', other?.key);

  setCustomSymptoms([joint]);
  check('its kind decides how it is analysed', classOf(joint.key) === 'skin');
  check('its onset decides its window', symptomDef(joint.key).windowHours.join() === '1,24' && symptomDef(joint.key).label === 'Joint pain');
  check('built-in symptoms are unchanged', classOf('reflux') === 'gi' && CLASS_OF.headache === 'neuro' && symptomDef('hives').label === 'Hives');
  check('a symptom whose entry is gone falls back to "other"', classOf('custom:gone') === 'other'
    && symptomDef('custom:gone').label === 'gone');
  setCustomSymptoms([]);
  check('the list can be cleared', getCustomSymptoms().length === 0 && classOf(joint.key) === 'other');

  check('stored lists keep only good entries', parseCustomSymptoms([joint, { ...joint }, { key: 'x', label: 'x' },
    { ...joint, key: 'custom:a', kind: 'bones' }, { ...joint, key: 'custom:b', onset: 'soon' }]).length === 1);
  check('a merge keeps this device\'s and adds new ones', mergeCustomSymptoms([joint], [{ ...joint, label: 'Theirs' }, other]).length === 2
    && mergeCustomSymptoms([joint], [{ ...joint, label: 'Theirs' }])[0].label === 'Joint pain');
}

// ---------- sleep times ----------
{
  check('times of day parse', hhmmToMinutes('23:30') === 1410 && hhmmToMinutes('7:05') === 425 && hhmmToMinutes('24:00') === undefined);
  check('and print', minutesToHHMM(425) === '07:05');
  check('stored times are checked', !!parseSleepTimes({ bed: 1380, wake: 420 }) && !parseSleepTimes({ bed: 1380, wake: 1380 })
    && !parseSleepTimes({ bed: 1500, wake: 420 }) && !parseSleepTimes(null));
  check('the engine checks them too', !validSleep({ bed: 61.5, wake: 420 }) && !!validSleep(SLEEP_2300_0700));
  check('a night is bedtime to waking', nightHours(SLEEP_2300_0700) === 8 && nightHours({ bed: 60, wake: 600 }) === 9);
  check('...and 8 hours when not set', nightHours(undefined) === 8);
  const at = (h: number) => Date.parse('2026-06-01T00:00:00Z') + h * HOUR;
  check('late meals: from 3 hours before bed', isLateMeal(at(20), SLEEP_2300_0700) && !isLateMeal(at(19.9), SLEEP_2300_0700));
  check('...to 2 hours after, across midnight', isLateMeal(at(24.9), SLEEP_2300_0700) && !isLateMeal(at(25.5), SLEEP_2300_0700));
  check('breakfast and lunch are not late', !isLateMeal(at(8), SLEEP_2300_0700) && !isLateMeal(at(13), SLEEP_2300_0700));
}

// ---------- mechanisms for causes ----------
{
  check('stress can reach every kind', ['gi', 'skin', 'neuro'].every(c => causePlausible('stress', c as never)));
  check('a pain reliever has a route to the stomach, not the skin', causePlausible('pain_reliever', 'gi') && !causePlausible('pain_reliever', 'skin'));
  check('a pain reliever is never shown against headaches', !causeReported('pain_reliever', 'neuro') && causeReported('pain_reliever', 'gi'));
  check('illness is never shown', !causeReported('illness', 'gi'));
  check('late meals have a route to the gut, not the skin', plausible(LATE.key, 'gi') && !plausible(LATE.key, 'skin'));
}

// ---------- backups ----------
{
  const base = { version: 2, exportedAt: 1, mappingVersion: 5, products: [], eats: [], reactions: [], checkins: [] };
  const b = parseBundle(base);
  check('older backups have neither', b.customSymptoms === undefined && b.sleep === undefined);
  const joint = makeCustomSymptom('Joint pain', 'skin', 'day', [], 5)!;
  const w = parseBundle({ ...base, customSymptoms: [joint, { key: 'bad' }], sleep: { bed: 1380, wake: 420 },
    reactions: [{ timestamp: 9, symptom: joint.key, severity: 2, overnight: true }] });
  check('own symptoms come back from a backup', w.customSymptoms?.length === 1 && w.customSymptoms[0].key === joint.key);
  check('sleep times come back', w.sleep?.bed === 1380 && w.sleep.wake === 420);
  check('a symptom of one\'s own and "woke up with it" load', w.reactions[0].symptom === joint.key && w.reactions[0].overnight === true);
}

// ---------- simulated users ----------
const runs = (s: BeyondScenario, n: number, sleep = true) => Array.from({ length: n }, (_, k) => {
  const u = simulateBeyond(k * 7919 + 13, s);
  return trainModel(u.eats, u.reactions, u.checkins, [], sleep ? { sleep: SLEEP_2300_0700 } : {});
});
const share = (ms: ReturnType<typeof runs>, f: (m: ReturnType<typeof runs>[number]) => boolean) => ms.filter(f).length / ms.length;
const TICKS = { stress: 0.25, poor_sleep: 0.2, alcohol: 0.15 } as const;
const MILK = { group: 'milk', thresh: 1, p: 0.6, sym: 'bloating' as const };
const lateLink = (m: ReturnType<typeof runs>[number]) => !!m.patterns?.some(p => p.groups.includes(LATE.key) && p.symptomClass === 'gi');

{
  const ov = runs({ ...BEYOND_BASE, lateShare: 0.4, late: { p: 0.6, sym: 'reflux', markOvernight: true } }, 40);
  const r = share(ov, lateLink);
  check('late dinners, heartburn on waking marked: late meals found in ≥ 65%', r >= 0.65, pct(r));
  const strong = share(ov, m => !!m.patterns?.some(p => p.groups.includes(LATE.key) && (p.probability ?? 0) >= 0.8));
  check('...and the all-foods model agrees (≥ 80% chance) in ≥ 55%', strong >= 0.55, pct(strong));
  const un = runs({ ...BEYOND_BASE, lateShare: 0.4, late: { p: 0.6, sym: 'reflux', markOvernight: false } }, 40);
  check('unmarked, the morning symptom is outside every meal\'s window', share(un, lateLink) <= 0.05, pct(share(un, lateLink)));
  const noSleep = runs({ ...BEYOND_BASE, lateShare: 0.4, late: { p: 0.6, sym: 'reflux', markOvernight: true } }, 15, false);
  check('without sleep times, late meals aren\'t tested', share(noSleep, m => !!m.patterns?.some(p => p.groups.includes(LATE.key))) === 0);
  const nul = runs({ ...BEYOND_BASE, lateShare: 0.4 }, 40);
  check('late dinners that do nothing: late meals named in ≤ 5%', share(nul, m => !!m.patterns?.some(p => p.groups.includes(LATE.key))) <= 0.05);
  check('...and never listed as a food', [...ov, ...nul].every(m => !m.suspects.some(s => s.groups.includes(LATE.key))
    && !m.groups.some(g => g.group === LATE.key)));
}
{
  const st = runs({ ...BEYOND_BASE, ticks: TICKS, cause: { name: 'stress', p: 0.3, sym: 'stomach_pain' } }, 40);
  const r = share(st, m => !!m.causes?.some(c => c.cause === 'stress' && c.symptomClass === 'gi'));
  check('stress brings on stomach pain: stress shown in ≥ 85%', r >= 0.85, pct(r));
  check('...and no other cause shown in ≥ 95%', share(st, m => !m.causes?.some(c => c.cause !== 'stress')) >= 0.95);
  const nul = runs({ ...BEYOND_BASE, ticks: TICKS }, 40);
  check('causes ticked that do nothing: any cause shown ≤ 5%', share(nul, m => !!m.causes?.length) <= 0.05, pct(share(nul, m => !!m.causes?.length)));
  const conf = runs({ ...BEYOND_BASE, food: MILK, ticks: TICKS, bias: { cause: 'alcohol', group: 'milk', share: 0.8 } }, 40);
  check('more milk on alcohol days: alcohol not shown in ≥ 95%', share(conf, m => !m.causes?.some(c => c.cause === 'alcohol')) >= 0.95);
  check('...and milk still found in ≥ 95%', share(conf, m => m.suspects.some(s => s.groups.includes('milk'))) >= 0.95);
  check('the bar to be shown is a 50% chance', CAUSE.show === 0.5);
}
{
  // a pain reliever taken on most headache days: adjusted for, never shown
  const r = mulberry(5);
  const eats: EatEvent[] = [], reactions: ReactionEvent[] = [], checkins: CheckIn[] = [];
  const t0 = Date.parse('2026-06-01T00:00:00Z');
  for (let d = 0; d < 40; d++) {
    const ache = r() < 0.3;
    for (const h of [8, 13, 19]) eats.push({ barcode: 'x', productName: 'm', timestamp: t0 + d * DAY + h * HOUR, portionGrams: 100,
      exposures: [{ gluten: 30 }, { milk: 15 }, { corn: 20 }][Math.floor(r() * 3)] });
    if (ache) reactions.push({ timestamp: t0 + d * DAY + 15 * HOUR, symptom: 'headache', severity: 2 });
    checkins.push({ day: new Date(t0 + d * DAY).toISOString().slice(0, 10), status: 'some', at: 0,
      ...(ache && r() < 0.9 ? { causes: ['pain_reliever'] } : {}) });
  }
  const m = trainModel(eats, reactions, checkins);
  check('pain reliever on headache days: not shown as a cause', !m.causes?.some(c => c.cause === 'pain_reliever'));
}
{
  setCustomSymptoms([{ key: 'custom:joint-pain', label: 'Joint pain', kind: 'skin', onset: 'day', createdAt: 0 }]);
  const ms = runs({ ...BEYOND_BASE, food: { group: 'egg', thresh: 1, p: 0.7, sym: 'custom:joint-pain' }, ticks: {} }, 30);
  const r = share(ms, m => m.suspects.some(s => s.groups.includes('egg') && s.symptomClass === 'skin'));
  check('a symptom of one\'s own (skin, same day): egg found for it in ≥ 85%', r >= 0.85, pct(r));
  setCustomSymptoms([]);
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
