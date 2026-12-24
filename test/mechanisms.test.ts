// Tests for the map of known mechanisms (src/lib/mechanisms.ts): which pairs
// of food group and kind of symptom the engine tests.
// Run: npx tsx test/mechanisms.test.ts
import { MECHANISMS, plausible } from '../src/lib/mechanisms';
import { TRIGGER_GROUPS } from '../src/lib/triggers';
import { LOAD_KEYS, MEAL_KEYS, trainModel } from '../src/lib/inference';
import type { EatEvent, ReactionEvent, CheckIn, SymptomKey } from '../src/types';
import { mulberry } from './sim/simulate';

process.env.TZ = 'UTC';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

{
  const missing = [...TRIGGER_GROUPS.map(t => t.key), ...Object.values(MEAL_KEYS), ...Object.values(LOAD_KEYS)]
    .filter(k => !MECHANISMS[k]);
  check('every group, meal pattern and daily total is in the map', missing.length === 0, missing.join(', '));
  check('FODMAPs: gut and fatigue, not skin', ['fructose', 'polyols', 'fructans', 'gos_legumes', 'lactose']
    .every(g => plausible(g, 'gi') && plausible(g, 'neuro') && !plausible(g, 'skin')));
  check('allergens: gut and skin', ['milk', 'egg', 'peanut', 'shellfish'].every(g => plausible(g, 'gi') && plausible(g, 'skin')));
  check('histamine: every kind', plausible('histamine', 'gi') && plausible('histamine', 'skin') && plausible('histamine', 'neuro'));
  check('caffeine: gut and headache, not skin', plausible('caffeine', 'neuro') && plausible('caffeine', 'gi') && !plausible('caffeine', 'skin'));
  check('high-fat meals: gut and fatigue, not skin', plausible('meal:fat', 'gi') && plausible('meal:fat', 'neuro') && !plausible('meal:fat', 'skin'));
  check('high-fiber meals: gut only', plausible('meal:fiber', 'gi') && !plausible('meal:fiber', 'neuro'));
  check('"other symptoms" open to everything', plausible('polyols', 'other') && plausible('meal:fat', 'other'));
  check('an unknown group is open (fail open)', plausible('something_new', 'skin'));
}

// ---------- the engine: a pair on the map is found, and so is a strong one off it ----------
function run(seed: number, symptom: SymptomKey) {
  const r = mulberry(seed);
  const menus = [{ polyols: 6, gluten: 30 }, { gluten: 40 }, { corn: 25 }, { polyols: 8 }, { soy: 8, gluten: 15 }, { corn: 30, milk: 5 }];
  const eats: EatEvent[] = [], reactions: ReactionEvent[] = [], checkins: CheckIn[] = [];
  const t0 = Date.parse('2026-06-01T00:00:00'), H = 3600_000, D = 24 * H;
  for (let d = 0; d < 40; d++) {
    for (const h of [8, 13, 19]) {
      const meal = menus[Math.floor(r() * menus.length)];
      const ts = t0 + d * D + h * H;
      eats.push({ barcode: 'x', productName: 'm', timestamp: ts, portionGrams: 100, exposures: meal });
      if ((meal.polyols ?? 0) > 0 && r() < 0.8) reactions.push({ timestamp: ts + (0.5 + r() * 2) * H, symptom, severity: 2 });
      else if (r() < 0.03) reactions.push({ timestamp: ts + r() * 3 * H, symptom, severity: 1 });
    }
    checkins.push({ day: new Date(t0 + d * D).toISOString().slice(0, 10), status: 'some', at: 0 });
  }
  return trainModel(eats, reactions, checkins);
}
{
  const gut = run(5, 'bloating');
  check('sugar alcohols followed by bloating: found', gut.suspects.some(s => s.groups.includes('polyols') && s.symptomClass === 'gi'),
    gut.suspects.map(s => `${s.labels.join('+')} (${s.symptomClass})`).join(', '));
  const skin = run(5, 'hives');
  check('sugar alcohols followed by hives (off the map): still found', skin.suspects.some(s => s.groups.includes('polyols') && s.symptomClass === 'skin'),
    skin.suspects.map(s => `${s.labels.join('+')} (${s.symptomClass})`).join(', '));
  check('...and no food eaten with them blamed in their place', !skin.suspects.some(s => !s.groups.includes('polyols')),
    skin.suspects.map(s => `${s.labels.join('+')} (${s.symptomClass})`).join(', '));
  const chance = skin.likelihoods?.find(l => l.symptomClass === 'skin')?.foods.find(f => f.group === 'polyols')?.p ?? 0;
  check('...and the all-foods model gives them a high chance', chance > 0.5, `chance ${Math.round(chance * 100)}%`);
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
