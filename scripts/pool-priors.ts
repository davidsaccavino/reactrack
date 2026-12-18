// Builds a pooled priors file from received summaries.
//
//   npx tsx scripts/pool-priors.ts summaries.json [more.json ...] > src/lib/pooled/pooledPriors.json
//
// Each input is a JSON array of summaries (or one summary per line, JSON
// Lines), in the order they arrived; a later summary with the same id
// replaces an earlier one. Ids that asked to be deleted must be removed
// before this runs. Pass --simulated for summaries from simulated users: the
// app never uses a file marked simulated.
import { readFileSync } from 'node:fs';
import { poolPriors } from '../src/lib/pooled/pool';

const args = process.argv.slice(2);
const simulated = args.includes('--simulated');
const files = args.filter(a => !a.startsWith('--'));
if (!files.length) { console.error('usage: pool-priors.ts [--simulated] summaries.json ...'); process.exit(2); }
const raw: unknown[] = [];
for (const f of files) {
  const text = readFileSync(f, 'utf8').trim();
  if (text.startsWith('[')) raw.push(...(JSON.parse(text) as unknown[]));
  else for (const line of text.split('\n')) if (line.trim()) raw.push(JSON.parse(line));
}
const priors = poolPriors(raw, { simulated });
if (!priors) { console.error(`Not enough summaries (${raw.length}); need at least 50 people.`); process.exit(1); }
process.stdout.write(JSON.stringify(priors, null, 1) + '\n');
