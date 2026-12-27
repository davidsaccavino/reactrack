// Measures the engine beyond food on simulated users, so a branch can be
// compared with main (the script runs on either). Not part of npm test: it
// fits the all-foods model for every user and takes a few minutes.
// Run: npx tsx test/measure-beyond.ts [users] [scenario ...]
import { trainModel } from '../src/lib/inference';
import * as T from '../src/types';
import { BEYOND_BASE, SLEEP_2300_0700, simulateBeyond, type BeyondScenario } from './sim/beyond';

process.env.TZ = 'UTC';
const N = Number(process.argv[2] ?? 100);
const only = process.argv.slice(3);

// a symptom the person added: joint pain, compared with skin symptoms, later the same day
(T as unknown as { setCustomSymptoms?: (l: unknown[]) => void }).setCustomSymptoms?.([
  { key: 'custom:joint-pain', label: 'Joint pain', kind: 'skin', onset: 'day', createdAt: 0 },
  // the same, with the onset picked to match when it really starts (1 to 6 hours)
  { key: 'custom:flushing', label: 'Flushing', kind: 'skin', onset: 'hours', createdAt: 0 },
]);

const TICKS = { stress: 0.25, poor_sleep: 0.2, alcohol: 0.15 } as const;
const MILK = { group: 'milk', thresh: 1, p: 0.6, sym: 'bloating' as const };
const SCENARIOS: Record<string, BeyondScenario> = {
  // food trigger, with causes ticked that do nothing: no loss on the food, no false causes
  milk_ticks: { ...BEYOND_BASE, food: MILK, ticks: TICKS },
  // nothing at all, causes ticked: false causes
  null_ticks: { ...BEYOND_BASE, ticks: TICKS },
  // milk brings bloating, and more milk is eaten on alcohol days: alcohol must not take the blame
  milk_on_alcohol_days: { ...BEYOND_BASE, food: MILK, ticks: TICKS, bias: { cause: 'alcohol', group: 'milk', share: 0.8 } },
  // stress brings on stomach pain, milk brings bloating
  stress_and_milk: { ...BEYOND_BASE, food: MILK, ticks: TICKS, cause: { name: 'stress', p: 0.3, sym: 'stomach_pain' } },
  // stress alone
  stress_only: { ...BEYOND_BASE, ticks: TICKS, cause: { name: 'stress', p: 0.3, sym: 'stomach_pain' } },
  // late dinners (40% of days) followed by heartburn noticed on waking
  late_overnight: { ...BEYOND_BASE, ticks: {}, lateShare: 0.4, late: { p: 0.6, sym: 'reflux', markOvernight: true } },
  late_unmarked: { ...BEYOND_BASE, ticks: {}, lateShare: 0.4, late: { p: 0.6, sym: 'reflux', markOvernight: false } },
  // late dinners that do nothing: false late-meal links
  late_null: { ...BEYOND_BASE, ticks: {}, lateShare: 0.4 },
  // milk with a late-dinner habit and the bedtime set: no loss on milk
  milk_late_null: { ...BEYOND_BASE, food: MILK, ticks: {}, lateShare: 0.4 },
  // a symptom the person added (skin kind, later the same day) after egg
  custom_egg: { ...BEYOND_BASE, food: { group: 'egg', thresh: 1, p: 0.7, sym: 'custom:joint-pain' as T.SymptomId }, ticks: {} },
  custom_egg_hours: { ...BEYOND_BASE, food: { group: 'egg', thresh: 1, p: 0.7, sym: 'custom:flushing' as T.SymptomId }, ticks: {} },
};

for (const [name, s] of Object.entries(SCENARIOS)) {
  if (only.length && !only.includes(name)) continue;
  let ready = 0, food = 0, foodLikely = 0, foodFalse = 0, cause = 0, causeFalse = 0, late = 0, lateFalse = 0;
  const t = Date.now();
  for (let k = 1; k <= N; k++) {
    const u = simulateBeyond(k * 7919 + 13, s);
    const m = trainModel(u.eats, u.reactions, u.checkins, [], { sleep: SLEEP_2300_0700 } as never);
    if (!m.ready) continue;
    ready++;
    const fs = m.suspects;
    const hit = s.food && fs.find(x => x.groups.includes(s.food!.group));
    if (hit) { food++; if ((hit.probability ?? 0) >= 0.8) foodLikely++; }
    if (fs.some(x => !s.food || !x.groups.includes(s.food.group))) foodFalse++;
    const cs = (m as { causes?: { cause: string; symptomClass: string }[] }).causes ?? [];
    const want = s.cause && T.CLASS_OF[s.cause.sym as T.SymptomKey];
    if (s.cause && cs.some(c => c.cause === s.cause!.name && c.symptomClass === want)) cause++;
    if (cs.some(c => !s.cause || c.cause !== s.cause.name || c.symptomClass !== want)) causeFalse++;
    const lateLinks = (m.patterns ?? []).filter(p => p.groups.includes('late_meal'));
    if (s.late && lateLinks.some(p => p.symptomClass === 'gi')) late++;
    if (lateLinks.some(p => !s.late || p.symptomClass !== 'gi')) lateFalse++;
  }
  const pc = (x: number) => `${Math.round((100 * x) / Math.max(1, ready))}%`;
  console.log(JSON.stringify({
    scenario: name, users: N, ready,
    ...(s.food ? { foodFound: pc(food), foodAt80: pc(foodLikely) } : {}), foodFalse: pc(foodFalse),
    ...(s.cause ? { causeFound: pc(cause) } : {}), causeFalse: pc(causeFalse),
    ...(s.late ? { lateFound: pc(late) } : {}), lateFalse: pc(lateFalse),
    secPerUser: ((Date.now() - t) / 1000 / N).toFixed(2),
  }));
}
