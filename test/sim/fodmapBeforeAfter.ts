// Before and after: the same whole-food users run through two checkouts of
// the app (engine and food-name mapping), to measure what the FODMAP
// subgroups and leftovers change.
// Run: TZ=UTC npx tsx test/sim/fodmapBeforeAfter.ts /path/to/older/checkout [users per case]
// With no path, both sides are this checkout.
import { resolve } from 'node:path';
import { simulateWholeFoods, WHOLE_BASE, type WholeScenario } from './wholeFoods';

process.env.TZ = 'UTC';
const here = resolve(import.meta.dirname, '../..');
const before = resolve(process.argv[2] ?? here);
const N = Number(process.argv[3] ?? 150);
// HARD=1: symptoms after the trigger only half the time, 40 days, check-ins on half the days, more background symptoms
const HARD = process.env.HARD === '1' ? { pTrig: 0.5, days: 40, checkinProb: 0.5, bgPerDay: 0.2 } : {};

type Engine = { trainModel: Function; groupsOf: (n: string) => string[] };
async function load(root: string): Promise<Engine> {
  const inf = await import(`${root}/src/lib/inference.ts`);
  const fg = await import(`${root}/src/lib/foodGroups.ts`);
  return { trainModel: inf.trainModel, groupsOf: fg.usdaNameGroups };
}

// The group that names each cause, and the wider group an older mapping
// could only blame it on ("found the parent" means the logs pointed at the
// right foods but couldn't say which part of them).
const NAME: Record<string, string[]> = {
  lactose: ['lactose'], milk_protein: ['milk'], gluten: ['gluten'], fructans: ['fructans'],
  fructose: ['fructose'], sorbitol: ['sorbitol'], mannitol: ['mannitol'], leftover: ['leftover', 'histamine', 'load:histamine'],
};
const PARENT: Record<string, string[]> = {
  lactose: ['milk'], fructans: ['gluten', 'onion', 'garlic', 'load:fodmap'], sorbitol: ['polyols', 'fructose', 'load:fodmap'],
  mannitol: ['polyols', 'load:fodmap'], fructose: ['load:fodmap'], milk_protein: [], gluten: [], leftover: [],
};
// A suspect that is part of the cause's foods is not a false blame either
// (fructose and sorbitol share apples and pears; lactose foods are dairy).
const OVERLAP: Record<string, string[]> = {
  lactose: ['lactose', 'milk', 'load:fodmap'], milk_protein: ['milk', 'lactose', 'histamine'], gluten: ['gluten', 'fructans', 'load:fodmap'],
  fructans: ['fructans', 'gluten', 'onion', 'garlic', 'load:fodmap'], fructose: ['fructose', 'sorbitol', 'polyols', 'load:fodmap'],
  sorbitol: ['sorbitol', 'polyols', 'fructose', 'load:fodmap'], mannitol: ['mannitol', 'polyols', 'load:fodmap'],
  leftover: ['leftover', 'histamine', 'load:histamine'],
};

const CASES: [string, Partial<WholeScenario>][] = [
  ['no trigger', {}],
  ['lactose (gut)', { trigger: 'lactose', thresh: 100 }],
  ['milk protein (hives)', { trigger: 'milk_protein', thresh: 1, sym: 'hives' }],
  ['gluten (gut)', { trigger: 'gluten', thresh: 1 }],
  ['fructans: wheat, onion, garlic (gut)', { trigger: 'fructans', thresh: 1 }],
  ['excess fructose (gut)', { trigger: 'fructose', thresh: 100 }],
  ['sorbitol (gut)', { trigger: 'sorbitol', thresh: 40 }],
  ['mannitol (gut)', { trigger: 'mannitol', thresh: 50 }],
  ['leftovers 2+ days (headache)', { trigger: 'leftover', thresh: 2, sym: 'headache' }],
];

const pct = (x: number, n: number) => (n ? `${Math.round((100 * x) / n)}%` : 'n/a');

async function main() {
  const sides: [string, Engine][] = [['before', await load(before)], ['after', await load(here)]];
  console.log(`users per case: ${N}${process.env.HARD === '1' ? ' (hard: half-time reactions, 40 days, half check-ins)' : ''}; before = ${before}; after = ${here}`);
  for (const [label, sc] of CASES) {
    const s = { ...WHOLE_BASE, ...HARD, ...sc } as WholeScenario;
    const row: string[] = [];
    for (const [side, eng] of sides) {
      let ready = 0, named = 0, parent = 0, wrong = 0;
      for (let k = 1; k <= N; k++) {
        const { eats, reactions, checkins } = simulateWholeFoods(k * 7919, s, eng.groupsOf);
        const m = eng.trainModel(eats, reactions, checkins, [], { likelihoods: false });
        if (!m.ready) continue;
        ready++;
        const sus: { groups: string[] }[] = m.suspects;
        if (!s.trigger) { if (sus.length) wrong++; continue; }
        const t = s.trigger;
        if (sus.some(x => x.groups.some(g => NAME[t].includes(g)))) named++;
        else if (sus.some(x => x.groups.some(g => PARENT[t].includes(g)))) parent++;
        if (sus.some(x => !x.groups.some(g => OVERLAP[t].includes(g)))) wrong++;
      }
      row.push(s.trigger
        ? `${side}: named ${pct(named, ready)}, only a wider group ${pct(parent, ready)}, something unrelated blamed ${pct(wrong, ready)}`
        : `${side}: users with any suspect ${pct(wrong, ready)}`);
    }
    console.log(`${label}\n  ${row.join('\n  ')}`);
  }
}
void main();
