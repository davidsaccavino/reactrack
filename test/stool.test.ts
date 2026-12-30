// Tests for the bowel movement log (src/lib/stool.ts): which stools count as
// gut symptoms, how one episode counts once, and that the engine finds a food
// from stools alone.
// Run: npx tsx test/stool.test.ts
import {
  CLUSTER_HOURS, STOOL_FORMS, engineReactions, isBowelEvent, stoolAfter, stoolCounts, stoolReactions, stoolSeverity, stoolSummary, stoolSymptom,
} from '../src/lib/stool';
import { notInLogs, NOT_IN_LOGS } from '../src/lib/patterns';
import { HARD, trainModel } from '../src/lib/inference';
import { OTHER_CAUSES, type BowelEvent, type CheckIn, type EatEvent, type ReactionEvent, type StoolForm } from '../src/types';
import { mulberry } from './sim/simulate';
import { parseBundle } from '../src/db';
import { STORE_TABLES } from '../src/lib/storeSlots';

process.env.TZ = 'UTC';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

const HOUR = 3600_000, DAY = 24 * HOUR;
const t0 = Date.parse('2026-06-01T00:00:00');
const b = (h: number, form: StoolForm, urgent?: boolean): BowelEvent => ({ timestamp: t0 + h * HOUR, form, ...(urgent ? { urgent } : {}) });

// ---------- forms and severities ----------
{
  check('seven forms, in order', STOOL_FORMS.map(f => f.form).join('') === '1234567');
  check('1 and 2 are hard', stoolSymptom(1) === 'constipation' && stoolSymptom(2) === 'constipation');
  check('3 to 5 are typical', [3, 4, 5].every(f => stoolSymptom(f) === null));
  check('6 and 7 are loose', stoolSymptom(6) === 'diarrhea' && stoolSymptom(7) === 'diarrhea');
  check('type 6 is mild, 7 moderate', stoolSeverity({ form: 6 }) === 1 && stoolSeverity({ form: 7 }) === 2);
  check('a rush adds one, up to severe', stoolSeverity({ form: 6, urgent: true }) === 2 && stoolSeverity({ form: 7, urgent: true }) === 3);
}

// ---------- what the engine adds ----------
{
  check('typical stools add nothing', stoolReactions([b(1, 4), b(30, 3), b(50, 5)], []).length === 0);
  const one = stoolReactions([b(1, 7)], []);
  check('a loose stool adds diarrhea', one.length === 1 && one[0].symptom === 'diarrhea' && one[0].severity === 2);
  const hard = stoolReactions([b(1, 1)], []);
  check('a hard stool adds constipation', hard.length === 1 && hard[0].symptom === 'constipation');

  const cluster = stoolReactions([b(10, 6), b(11, 7, true), b(12, 6)], []);
  check('three loose stools in a few hours count once', cluster.length === 1, `${cluster.length}`);
  check('...at the first one', cluster[0]?.timestamp === t0 + 10 * HOUR);
  check('...with the strongest severity', cluster[0]?.severity === 3);
  const apart = stoolReactions([b(10, 6), b(10 + CLUSTER_HOURS + 1, 6)], []);
  check('loose stools further apart count twice', apart.length === 2);
  const mixed = stoolReactions([b(10, 1), b(11, 7)], []);
  check('a hard then a loose one count as both', mixed.length === 2);

  const logged: ReactionEvent[] = [{ timestamp: t0 + 11 * HOUR, symptom: 'diarrhea', severity: 2 }];
  check('a loose stool beside a logged diarrhea adds nothing', stoolReactions([b(10, 7)], logged).length === 0);
  check('...nor do the rest of that episode', stoolReactions([b(10, 7), b(12, 7)], logged).length === 0);
  check('a logged bloating doesn\'t cover a loose stool', stoolReactions([b(10, 7)],
    [{ timestamp: t0 + 10 * HOUR, symptom: 'bloating', severity: 2 }]).length === 1);
  check('no stools: the logged list as is', engineReactions(logged, []) === logged);
  check('engine list is logged plus stools', engineReactions(logged, [b(40, 7)]).length === 2);
  check('stored order doesn\'t matter', stoolReactions([b(12, 6), b(10, 6)], []).length === 1);
}

// ---------- counts and file checks ----------
{
  const c = stoolCounts([b(1, 1), b(2, 4), b(3, 6, true), b(4, 7), b(500, 7)], t0, t0 + 7 * DAY);
  check('week counts by kind', c.total === 4 && c.hard === 1 && c.typical === 1 && c.loose === 2 && c.urgent === 1, JSON.stringify(c));
  check('a good entry passes', isBowelEvent({ timestamp: 5, form: 4 }) && isBowelEvent({ timestamp: 5, form: 7, urgent: true, notes: 'x' }));
  check('form 0 and 8 fail', !isBowelEvent({ timestamp: 5, form: 0 }) && !isBowelEvent({ timestamp: 5, form: 8 }));
  check('a half form fails', !isBowelEvent({ timestamp: 5, form: 4.5 }));
  check('missing time fails', !isBowelEvent({ form: 4 }));
  check('bad urgency fails', !isBowelEvent({ timestamp: 5, form: 4, urgent: 'yes' }));
}

// ---------- summaries ----------
{
  const now = t0 + 27 * DAY + 20 * HOUR;
  const list = [b(1, 1), b(30, 4), b(54, 4), b(80, 6, true), b(81, 7), b(200, 5), b(400, 2), b(500, 7), b(-1000, 7)];
  const s = stoolSummary(list, now, { maxDays: 28, weeks: 4 })!;
  check('summary: only the last 28 days', s.total === 8, `${s.total}`);
  check('summary: counts by type', s.byType.join(',') === '1,1,0,2,1,1,2', s.byType.join(','));
  check('summary: hard, typical, loose and rush', s.hard === 2 && s.typical === 3 && s.loose === 3 && s.urgent === 1);
  check('summary: two loose stools the same day count as one loose day', s.looseDays === 2 && s.hardDays === 2, `${s.looseDays} ${s.hardDays}`);
  check('summary: four weeks, oldest first, adding up', s.weeks.length === 4 && s.weeks[0].start < s.weeks[3].start
    && s.weeks.reduce((a, w) => a + w.total, 0) === s.total);
  check('summary: days from the first stool logged', s.days === 28 && Math.abs(s.perDay - 8 / 28) < 1e-9, `${s.days}`);
  check('summary: none in range gives nothing', stoolSummary([b(-1000, 4)], now, { maxDays: 28 }) === null);
  check('summary: fewer than the minimum gives nothing', stoolSummary([b(1, 4), b(2, 4)], now, { minStools: 3 }) === null);
  const short = stoolSummary([b(100, 4), b(120, 6)], now)!;
  check('summary: a short log has as many weeks as it covers', short.weeks.length === 4 && short.days === 24, `${short.weeks.length} ${short.days}`);
}
{
  const meal = (h: number, ex: Record<string, number>, o: Partial<EatEvent> = {}): EatEvent =>
    ({ barcode: 'x', productName: 'm', timestamp: t0 + h * HOUR, portionGrams: 100, exposures: ex, ...o });
  const eats = [meal(8, { milk: 20 }), meal(30, { milk: 20 }), meal(56, { gluten: 20 }), meal(80, { corn: 9 }),
    meal(104, {}, { unscanned: true }), meal(128, { milk: 1 }, { quick: true }), meal(150, { soy: 1 }, { quick: true })];
  const bowels = [b(12, 7), b(35, 6), b(130, 6), b(70, 1)];
  const st = stoolAfter(eats, bowels, ['milk'])!;
  check('after a food: loose stools inside the diarrhea window', st.loose.with.k === 3 && st.loose.with.n === 3, JSON.stringify(st.loose));
  check('after a food: other meals counted, unknown ones left out', st.loose.without.n === 2 && st.loose.without.k === 0, JSON.stringify(st.loose));
  check('after a food: hard stools 8 to 48 h later', st.hard.with.k === 1 && st.hard.without.k === 1, JSON.stringify(st.hard));
  check('after a food: nothing without stools', stoolAfter(eats, [], ['milk']) === null);
  const st2 = stoolAfter(eats, bowels, ['milk'], { milk: 10 })!;
  check('after a food: a quick-logged meal counts as having it whatever the amount', st2.loose.with.n === 3);
}
{
  check('doctor questions: stool form drops out once stools are logged', notInLogs(true).length === NOT_IN_LOGS.length - 1
    && !notInLogs(true).some(x => /stool form/.test(x)) && notInLogs(false) === NOT_IN_LOGS);
}

// ---------- backups ----------
{
  const base = { version: 2, exportedAt: 1, mappingVersion: 5, products: [], eats: [], reactions: [], checkins: [] };
  check('older backups without bowel movements still load', parseBundle(base).bowels === undefined);
  const withB = parseBundle({ ...base, bowels: [{ id: 3, timestamp: 9, form: 6, urgent: true }] });
  check('bowel movements come back from a backup', withB.bowels?.length === 1 && withB.bowels[0].form === 6);
  let threw = false;
  try { parseBundle({ ...base, bowels: [{ timestamp: 9, form: 9 }] }); } catch { threw = true; }
  check('a bad bowel entry is refused', threw);
  check('the app keeps a durable copy of them', (STORE_TABLES as readonly string[]).includes('bowels'));
}

// ---------- other causes ----------
{
  check('stress, period and new medicine are causes', ['stress', 'period', 'new_medicine'].every(c => OTHER_CAUSES.includes(c as never)));
  check('illness stays last', OTHER_CAUSES.at(-1) === 'illness');
}

// ---------- the engine finds a food from stools alone ----------
// Milk is followed by a loose stool 2 to 8 hours later; nobody logs a symptom.
{
  const r = mulberry(7);
  const menus = [
    { milk: 15, gluten: 30 }, { gluten: 40 }, { corn: 25 }, { milk: 20 }, { soy: 8, gluten: 15 }, { corn: 30, soy: 3 },
  ];
  const eats: EatEvent[] = [], bowels: BowelEvent[] = [], checkins: CheckIn[] = [];
  for (let d = 0; d < 35; d++) {
    for (const h of [8, 13, 19]) {
      const meal = menus[Math.floor(r() * menus.length)];
      const ts = t0 + d * DAY + h * HOUR;
      eats.push({ barcode: 'x', productName: 'm', timestamp: ts, portionGrams: 100, exposures: meal });
      if ((meal.milk ?? 0) > 0 && r() < 0.8) bowels.push({ timestamp: ts + (2 + r() * 6) * HOUR, form: r() < 0.5 ? 6 : 7 });
    }
    bowels.push({ timestamp: t0 + d * DAY + 7 * HOUR, form: 4 });
    checkins.push({ day: new Date(t0 + d * DAY).toISOString().slice(0, 10), status: 'none', at: 0 });
  }
  const without = trainModel(eats, [], checkins);
  check('stools ignored: nothing to go on', without.suspects.length === 0);
  const m = trainModel(eats, engineReactions([], bowels), checkins);
  const milk = m.suspects.find(s => s.groups.includes('milk'));
  check('stools read: milk found for gut symptoms', milk?.symptomClass === 'gi', m.suspects.map(s => s.labels.join('+')).join(', '));
  check('gluten, corn and soy not suspects', !m.suspects.some(s => s.groups.some(g => ['gluten', 'corn', 'soy'].includes(g))));
}

// ---------- the hard-stool look ----------
// Bread is followed a day or so later by a hard stool; loose stools come at
// random. Pooled, the loose ones drown the hard ones out; the second look
// finds bread for hard stools, and adds nothing where there are none.
{
  const hardUser = (seed: number, withHard: boolean) => {
    const r = mulberry(seed);
    const eats: EatEvent[] = [], bowels: BowelEvent[] = [], checkins: CheckIn[] = [];
    const menus = [{ gluten: 45 }, { milk: 20 }, { corn: 25 }, { soy: 8 }, { gluten: 40, soy: 2 }, { corn: 20, milk: 5 }, { egg: 50 }, { rice: 60 }];
    for (let d = 0; d < 42; d++) {
      for (const h of [8, 13, 19]) {
        const meal = menus[Math.floor(r() * menus.length)];
        const ts = t0 + d * DAY + h * HOUR;
        eats.push({ barcode: 'x', productName: 'm', timestamp: ts, portionGrams: 100, exposures: meal });
        if (withHard && (meal.gluten ?? 0) > 0 && r() < 0.6) bowels.push({ timestamp: ts + (12 + r() * 24) * HOUR, form: r() < 0.5 ? 1 : 2 });
      }
      bowels.push({ timestamp: t0 + d * DAY + 7 * HOUR, form: 4 });
      if (r() < 0.4) bowels.push({ timestamp: t0 + d * DAY + (9 + r() * 12) * HOUR, form: r() < 0.5 ? 6 : 7 });
      checkins.push({ day: new Date(t0 + d * DAY).toISOString().slice(0, 10), status: 'some', at: 0 });
    }
    return { eats, bowels, checkins };
  };
  let withLook = 0, without = 0, hardLabel = 0, nullAdded = 0;
  const saved = HARD.minReactions;
  for (let k = 1; k <= 20; k++) {
    const u = hardUser(k * 131, true);
    const rx = engineReactions([], u.bowels);
    const m = trainModel(u.eats, rx, u.checkins);
    const hit = m.suspects.find(s => s.groups.includes('gluten'));
    if (hit) withLook++;
    if (hit?.symptomClass === 'hard') hardLabel++;
    HARD.minReactions = Infinity;
    if (trainModel(u.eats, rx, u.checkins).suspects.some(s => s.groups.includes('gluten'))) without++;
    HARD.minReactions = saved;
    const n = hardUser(k * 131, false);
    const nrx = engineReactions([], n.bowels);
    if (trainModel(n.eats, nrx, n.checkins).suspects.some(s => s.symptomClass === 'hard')) nullAdded++;
  }
  check('hard-stool look finds a food that firms stools more often', withLook > without, `${withLook} vs ${without} of 20`);
  check('...and names it for hard stools', hardLabel > 0, `${hardLabel}`);
  check('no hard stools logged: the look adds nothing', nullAdded === 0, `${nullAdded}`);
}
{
  // the main analysis is untouched by the look: without hard stools, results are the same with it off
  const r = mulberry(5);
  const eats: EatEvent[] = [], reactions: ReactionEvent[] = [];
  for (let d = 0; d < 30; d++) for (const h of [8, 13, 19]) {
    const meal = [{ milk: 20 }, { gluten: 30 }, { corn: 20 }][Math.floor(r() * 3)];
    const ts = t0 + d * DAY + h * HOUR;
    eats.push({ barcode: 'x', productName: 'm', timestamp: ts, portionGrams: 100, exposures: meal });
    if (meal.milk && r() < 0.7) reactions.push({ timestamp: ts + 3 * HOUR, symptom: 'bloating', severity: 2 });
  }
  const a = trainModel(eats, reactions, []);
  const saved = HARD.minReactions;
  HARD.minReactions = Infinity;
  const b = trainModel(eats, reactions, []);
  HARD.minReactions = saved;
  check('no constipation: the same links with the look on or off', JSON.stringify(a.suspects) === JSON.stringify(b.suspects));
}

// ---------- a new cause is compared like for like ----------
// Stress days bring gut symptoms whatever was eaten; corn is eaten more on stress days.
{
  const r = mulberry(11);
  const eats: EatEvent[] = [], reactions: ReactionEvent[] = [], checkins: CheckIn[] = [];
  for (let d = 0; d < 40; d++) {
    const stress = r() < 0.3;
    for (const h of [8, 13, 19]) {
      const meal = stress && r() < 0.7 ? { corn: 30 } : [{ gluten: 30 }, { milk: 15 }, { soy: 10 }][Math.floor(r() * 3)];
      const ts = t0 + d * DAY + h * HOUR;
      eats.push({ barcode: 'x', productName: 'm', timestamp: ts, portionGrams: 100, exposures: meal });
      if (stress && r() < 0.6) reactions.push({ timestamp: ts + 2 * HOUR, symptom: 'stomach_pain', severity: 2 });
      else if (r() < 0.04) reactions.push({ timestamp: ts + 2 * HOUR, symptom: 'stomach_pain', severity: 1 });
    }
    checkins.push({ day: new Date(t0 + d * DAY).toISOString().slice(0, 10), status: 'some', at: 0, ...(stress ? { causes: ['stress'] } : {}) });
  }
  const noCause = trainModel(eats, reactions, checkins.map(({ causes: _c, ...c }) => c));
  const withCause = trainModel(eats, reactions, checkins);
  const cornNo = noCause.suspects.some(s => s.groups.includes('corn'));
  const cornWith = withCause.suspects.some(s => s.groups.includes('corn'));
  check('without the stress tick, corn takes the blame', cornNo);
  check('with it, corn is cleared', !cornWith, withCause.suspects.map(s => s.labels.join('+')).join(', '));
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
