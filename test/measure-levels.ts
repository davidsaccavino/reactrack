// Measures the three logging levels on simulated users (test/sim/levels.ts):
// the same people, logged at each level. The setup screen's accuracy lines
// (src/lib/logLevel.ts, LEVEL_ACCURACY) come from this script's output.
// Not part of npm test: it fits the all-foods model many times per user.
// Run: npx tsx test/measure-levels.ts [users per cause] [days]
// Each true cause runs in its own process, four at a time.
import { spawn } from 'node:child_process';
import { trainModel } from '../src/lib/inference';
import { engineReactions } from '../src/lib/stool';
import type { LogLevel } from '../src/lib/logLevel';
import type { ModelState } from '../src/types';
import { ANSWER, TRUE_CAUSES, firstDays, simulateLevel, type TrueCause } from './sim/levels';

process.env.TZ = 'UTC';
const N = Number(process.argv[2] ?? 40);
const DAYS = Number(process.argv[3] ?? 56);
const CHECKS = [14, 21, 28, 35, 42, 49, 56].filter(d => d <= DAYS);
if (CHECKS[CHECKS.length - 1] !== DAYS) CHECKS.push(DAYS);
const LEVELS: LogLevel[] = ['light', 'standard', 'full'];

/** Whether the model names the right thing, and whether it names anything wrong. */
function judge(m: ModelState, cause: TrueCause) {
  const a = cause === 'none' ? undefined : ANSWER[cause];
  const right = (groups: string[], cls: string) => !!a?.group && groups.includes(a.group) && cls === a.cls;
  const rightCause = (c: string, cls: string) => !!a?.cause && c === a.cause && cls === a.cls;
  const sus = m.suspects ?? [], pats = m.patterns ?? [], causes = m.causes ?? [];
  const found = sus.some(s => right(s.groups, s.symptomClass)) || causes.some(c => rightCause(c.cause, c.symptomClass));
  const wrong = sus.some(s => !right(s.groups, s.symptomClass)) || pats.some(p => !right(p.groups, p.symptomClass))
    || causes.some(c => !rightCause(c.cause, c.symptomClass));
  return { found, wrong };
}

const fit = (u: ReturnType<typeof simulateLevel>) =>
  trainModel(u.eats, engineReactions(u.reactions, u.bowels), u.checkins);

const PART = process.argv[4];
type Row = { cause: TrueCause; level: LogLevel; found: number; wrong: number; when: number[] };

function runCause(cause: TrueCause): Row[] {
  const rows: Row[] = [];
  for (const level of LEVELS) {
    let found = 0, wrong = 0;
    const when: number[] = [];
    for (let k = 1; k <= N; k++) {
      const u = simulateLevel(k * 7919 + 17, cause, level, DAYS);
      let first: number | undefined;
      let last = { found: false, wrong: false };
      for (const d of CHECKS) {
        const m = fit(d === DAYS ? u : firstDays(u, d));
        last = m.ready ? judge(m, cause) : { found: false, wrong: false };
        if (first === undefined && last.found) first = d;
      }
      if (last.found) found++;
      if (last.wrong) wrong++;
      if (cause !== 'none') when.push(first ?? -1);
    }
    rows.push({ cause, level, found, wrong, when });
  }
  return rows;
}

if (PART) {
  process.stdout.write(JSON.stringify(runCause(PART as TrueCause)));
} else {
  void main();
}

async function main() {
const t = Date.now();
const parts: Row[][] = [];
const queue = [...TRUE_CAUSES];
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const cause = c;
    parts.push(await new Promise<Row[]>((res, rej) => {
      const ch = spawn(process.execPath, [...process.execArgv, process.argv[1], String(N), String(DAYS), cause], { stdio: ['ignore', 'pipe', 'inherit'] });
      let buf = '';
      ch.stdout.on('data', d => { buf += d; });
      ch.on('close', code => (code === 0 ? res(JSON.parse(buf) as Row[]) : rej(new Error(`${cause} failed`))));
    }));
  }
}));
const rows = parts.flat().map(r => ({ ...r, when: r.when.map(x => (x < 0 ? Infinity : x)) }))
  .sort((a, b) => TRUE_CAUSES.indexOf(a.cause) - TRUE_CAUSES.indexOf(b.cause) || LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level));
const out: Record<string, unknown>[] = [];
const summary: Record<LogLevel, { found: number; n: number; days: number[]; wrong: number; nAll: number }> = {
  light: { found: 0, n: 0, days: [], wrong: 0, nAll: 0 },
  standard: { found: 0, n: 0, days: [], wrong: 0, nAll: 0 },
  full: { found: 0, n: 0, days: [], wrong: 0, nAll: 0 },
};
for (const r of rows) {
  const s = summary[r.level];
  s.nAll += N; s.wrong += r.wrong;
  if (r.cause !== 'none') { s.n += N; s.found += r.found; s.days.push(...r.when); }
  out.push({ cause: r.cause, level: r.level, users: N, found: pc(r.found, N),
    medianDay: r.cause === 'none' ? '-' : fmtDay(median(r.when)), anyWrongLink: pc(r.wrong, N) });
  console.log(JSON.stringify(out[out.length - 1]));
}
console.log('--- all causes ---');
for (const level of LEVELS) {
  const s = summary[level];
  console.log(JSON.stringify({ level, found: pc(s.found, s.n), medianDay: fmtDay(median(s.days)),
    foundBy: Object.fromEntries(CHECKS.map(d => [d, pc(s.days.filter(x => x <= d).length, s.days.length)])),
    anyWrongLink: pc(s.wrong, s.nAll) }));
}
console.log(`${((Date.now() - t) / 1000).toFixed(0)} s`);
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : Infinity;
}
function fmtDay(d: number) { return Number.isFinite(d) ? `day ${d}` : `after day ${DAYS}`; }
function pc(x: number, n: number) { return `${Math.round((100 * x) / Math.max(1, n))}%`; }
