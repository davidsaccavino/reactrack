// Measures stool-linked triggers on simulated users, so a branch can be
// compared with main (the script runs on either). Not part of npm test: it
// fits the all-foods model for every user and takes a few minutes.
// Run: npx tsx test/measure-stool.ts [users] [scenario ...]
//
// Each user eats 4 catalog meals a day, logs 1-2 typical stools a day, ticks
// the evening check-in on most days, and logs a little bloating unrelated to
// food. On top of that:
// - loose_*: milk (20 g or more) is followed 2-8 h later by a loose stool
//   (type 6 or 7) 60% of the time; hard stools come at random at the given rate;
// - hard_*: gluten (30 g or more) is followed 12-36 h later by a hard stool
//   (type 1 or 2) 50% of the time; loose stools come at random;
// - null_*: random hard and loose stools, no food behind them.
// Counted: users with enough logs, the trigger found (as a gut link), and any
// other food linked (false links).
import { trainModel } from '../src/lib/inference';
import { engineReactions } from '../src/lib/stool';
import { dayKey } from '../src/lib/inference';
import type { BowelEvent, CheckIn, EatEvent, ReactionEvent, StoolForm } from '../src/types';
import { CATALOG, mulberry } from './sim/simulate';

process.env.TZ = 'UTC';
const N = Number(process.argv[2] ?? 100);
const only = process.argv.slice(3);
const HOUR = 3600_000, DAY = 24 * HOUR;

interface S {
  days: number; trig?: { group: string; thresh: number; p: number; kind: 'loose' | 'hard' | 'logged' | 'both' | 'bothHard' };
  hardPerDay: number; loosePerDay: number;
}
const SCENARIOS: Record<string, S> = {
  loose_clean: { days: 42, trig: { group: 'milk', thresh: 20, p: 0.6, kind: 'loose' }, hardPerDay: 0, loosePerDay: 0.03 },
  loose_some_hard: { days: 42, trig: { group: 'milk', thresh: 20, p: 0.6, kind: 'loose' }, hardPerDay: 0.25, loosePerDay: 0.03 },
  loose_many_hard: { days: 42, trig: { group: 'milk', thresh: 20, p: 0.6, kind: 'loose' }, hardPerDay: 0.5, loosePerDay: 0.03 },
  hard_clean: { days: 42, trig: { group: 'gluten', thresh: 30, p: 0.5, kind: 'hard' }, hardPerDay: 0.03, loosePerDay: 0 },
  hard_some_loose: { days: 42, trig: { group: 'gluten', thresh: 30, p: 0.5, kind: 'hard' }, hardPerDay: 0.03, loosePerDay: 0.25 },
  hard_many_loose: { days: 42, trig: { group: 'gluten', thresh: 30, p: 0.5, kind: 'hard' }, hardPerDay: 0.03, loosePerDay: 0.5 },
  null_mixed: { days: 42, hardPerDay: 0.25, loosePerDay: 0.25 },
  // no stools behind it: milk brings bloating or diarrhea, logged as symptoms
  logged_bloat_or_diarrhea: { days: 42, trig: { group: 'milk', thresh: 20, p: 0.6, kind: 'logged' }, hardPerDay: 0, loosePerDay: 0 },
  // milk brings bloating (logged) and, on its own, a loose stool
  bloat_and_loose: { days: 42, trig: { group: 'milk', thresh: 20, p: 0.6, kind: 'both' }, hardPerDay: 0.1, loosePerDay: 0.03 },
  // gluten brings bloating (logged) and, on its own, a hard stool a day or so later
  bloat_and_hard: { days: 42, trig: { group: 'gluten', thresh: 30, p: 0.6, kind: 'bothHard' }, hardPerDay: 0.03, loosePerDay: 0.1 },
};

function user(seed: number, s: S) {
  const r = mulberry(seed);
  const t0 = Date.parse('2026-06-01T00:00:00');
  const eats: EatEvent[] = [], bowels: BowelEvent[] = [], reactions: ReactionEvent[] = [], checkins: CheckIn[] = [];
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  for (let d = 0; d < s.days; d++) {
    const day = t0 + d * DAY;
    for (const h of [8, 12.5, 15.5, 19]) {
      const ci = Math.floor(r() * CATALOG.length);
      const ts = day + (h + (r() - 0.5)) * HOUR;
      eats.push({ barcode: `c${ci}`, productName: `item ${ci}`, timestamp: ts, portionGrams: 100, exposures: CATALOG[ci] });
      const tr = s.trig;
      if (tr && (CATALOG[ci][tr.group] ?? 0) >= tr.thresh && r() < tr.p) {
        const loose = () => bowels.push({ timestamp: ts + (2 + r() * 6) * HOUR, form: pick<StoolForm>([6, 7]) });
        const bloat = () => reactions.push({ timestamp: ts + (1 + r() * 5) * HOUR, symptom: 'bloating', severity: 2 });
        if (tr.kind === 'loose') loose();
        else if (tr.kind === 'hard') bowels.push({ timestamp: ts + (12 + r() * 24) * HOUR, form: pick<StoolForm>([1, 2]) });
        else if (tr.kind === 'logged') reactions.push({ timestamp: ts + (1 + r() * 7) * HOUR, symptom: r() < 0.5 ? 'bloating' : 'diarrhea', severity: 2 });
        else if (tr.kind === 'both') { if (r() < 0.6) bloat(); if (r() < 0.6) loose(); }
        else { if (r() < 0.6) bloat(); if (r() < 0.6) bowels.push({ timestamp: ts + (12 + r() * 24) * HOUR, form: pick<StoolForm>([1, 2]) }); }
      }
    }
    bowels.push({ timestamp: day + (6.5 + r() * 2) * HOUR, form: pick<StoolForm>([3, 4, 4, 5]) });
    if (r() < 0.4) bowels.push({ timestamp: day + (14 + r() * 6) * HOUR, form: pick<StoolForm>([3, 4, 5]) });
    if (r() < s.hardPerDay) bowels.push({ timestamp: day + (7 + r() * 14) * HOUR, form: pick<StoolForm>([1, 2]) });
    if (r() < s.loosePerDay) bowels.push({ timestamp: day + (7 + r() * 14) * HOUR, form: pick<StoolForm>([6, 7]) });
    if (r() < 0.1) reactions.push({ timestamp: day + (10 + r() * 10) * HOUR, symptom: 'bloating', severity: 1 });
    if (r() < 0.8) checkins.push({ day: dayKey(day + 12 * HOUR), status: 'some', at: day + 22 * HOUR });
  }
  return { eats, bowels, reactions, checkins };
}

console.log(`users per scenario: ${N}`);
for (const [name, s] of Object.entries(SCENARIOS)) {
  if (only.length && !only.includes(name)) continue;
  let ready = 0, found = 0, foundLikely = 0, falseAny = 0;
  const start = Date.now();
  for (let k = 1; k <= N; k++) {
    const u = user(k * 7919 + 31, s);
    const m = trainModel(u.eats, engineReactions(u.reactions, u.bowels), u.checkins);
    if (!m.ready) continue;
    ready++;
    const hit = s.trig && m.suspects.find(x => x.groups.includes(s.trig!.group));
    if (hit) { found++; if ((hit.probability ?? 0) >= 0.8) foundLikely++; }
    if (m.suspects.some(x => !s.trig || !x.groups.includes(s.trig.group))) falseAny++;
  }
  const pc = (k: number) => `${(100 * k / Math.max(1, ready)).toFixed(0)}%`;
  console.log(`${name.padEnd(17)} ready ${ready}/${N}  found ${pc(found)} (likely ${pc(foundLikely)})  false ${pc(falseAny)}  ${((Date.now() - start) / 1000).toFixed(0)} s`);
}
