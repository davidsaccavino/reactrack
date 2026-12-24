// Tests for the bowel movement log (src/lib/stool.ts): which stools count as
// gut symptoms, how one episode counts once, and that the engine finds a food
// from stools alone.
// Run: npx tsx test/stool.test.ts
import {
  CLUSTER_HOURS, STOOL_FORMS, engineReactions, isBowelEvent, stoolCounts, stoolReactions, stoolSeverity, stoolSymptom,
} from '../src/lib/stool';
import { trainModel } from '../src/lib/inference';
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
