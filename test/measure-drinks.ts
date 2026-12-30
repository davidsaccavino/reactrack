// Measures logged drinks on simulated users, so a branch can be compared with
// main (the script runs on either). Not part of npm test: it fits the
// all-foods model for every user and takes a few minutes.
// Run: npx tsx test/measure-drinks.ts [users] [scenario ...]
import { trainModel } from '../src/lib/inference';
import * as T from '../src/types';
import { BEYOND_BASE, SLEEP_2300_0700, simulateBeyond, type BeyondScenario } from './sim/beyond';

process.env.TZ = 'UTC';
const N = Number(process.argv[2] ?? 100);
const only = process.argv.slice(3);

const TICKS = { stress: 0.25, poor_sleep: 0.2 } as const;
const GLUTEN = { group: 'gluten', thresh: 1, p: 0.6, sym: 'bloating' as const };
const ALCOHOL = { name: 'alcohol' as const, p: 0.3, sym: 'stomach_pain' as const };
// the groups only a drink brings in these users
const DRINK_GROUPS = ['alcohol', 'histamine', 'sulfites', 'fructose', 'sorbitol', 'polyols'];
const SCENARIOS: Record<string, BeyondScenario> = {
  // gluten brings bloating, from bread and from beer; drinks 35% of days, not ticked
  gluten_and_drinks: { ...BEYOND_BASE, food: GLUTEN, ticks: TICKS, drinks: { share: 0.35, tick: false } },
  // the same, with "Had alcohol" ticked on drink days
  gluten_and_drinks_ticked: { ...BEYOND_BASE, food: GLUTEN, ticks: TICKS, drinks: { share: 0.35, tick: true } },
  // alcohol brings stomach pain on drink days; nothing else does
  alcohol: { ...BEYOND_BASE, ticks: TICKS, cause: ALCOHOL, drinks: { share: 0.35, tick: false } },
  alcohol_ticked: { ...BEYOND_BASE, ticks: TICKS, cause: ALCOHOL, drinks: { share: 0.35, tick: true } },
  // drinks that do nothing
  drinks_null: { ...BEYOND_BASE, ticks: TICKS, drinks: { share: 0.35, tick: false } },
};

for (const [name, s] of Object.entries(SCENARIOS)) {
  if (only.length && !only.includes(name)) continue;
  let ready = 0, food = 0, foodFalse = 0, drinkGroupBlamed = 0, alcoholFood = 0, alcoholCause = 0, causeFalse = 0;
  const t = Date.now();
  for (let k = 1; k <= N; k++) {
    const u = simulateBeyond(k * 7919 + 13, s);
    const m = trainModel(u.eats, u.reactions, u.checkins, [], { sleep: SLEEP_2300_0700 } as never);
    if (!m.ready) continue;
    ready++;
    const fs = [...m.suspects, ...(m.patterns ?? [])];
    if (s.food && fs.some(x => x.groups.includes(s.food!.group))) food++;
    if (fs.some(x => !s.food || !x.groups.includes(s.food.group))) foodFalse++;
    if (fs.some(x => x.groups.some(g => DRINK_GROUPS.includes(g) && g !== 'alcohol'))) drinkGroupBlamed++;
    if (fs.some(x => x.groups.includes('alcohol'))) alcoholFood++;
    const cs = (m as { causes?: { cause: string; symptomClass: string }[] }).causes ?? [];
    const want = s.cause && T.CLASS_OF[s.cause.sym as T.SymptomKey];
    if (cs.some(c => c.cause === 'alcohol' && (!want || c.symptomClass === want))) alcoholCause++;
    if (cs.some(c => !s.cause || c.cause !== s.cause.name || c.symptomClass !== want)) causeFalse++;
  }
  const pc = (x: number) => `${Math.round((100 * x) / Math.max(1, ready))}%`;
  console.log(JSON.stringify({
    scenario: name, users: N, ready,
    ...(s.food ? { foodFound: pc(food) } : {}), foodFalse: pc(foodFalse), drinkGroupBlamed: pc(drinkGroupBlamed),
    alcoholAsFood: pc(alcoholFood), alcoholAsCause: pc(alcoholCause), causeFalse: pc(causeFalse),
    secPerUser: ((Date.now() - t) / 1000 / N).toFixed(2),
  }));
}
