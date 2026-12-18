// Build public/foods/usda-foods-v1.json from USDA FoodData Central JSON files.
//
//   1. Download and unzip the JSON versions of Foundation Foods, SR Legacy and
//      FNDDS (survey foods) from https://fdc.nal.usda.gov/download-datasets
//      (U.S. public domain).
//   2. npx tsx scripts/build-foods.ts path/to/foundation.json path/to/sr_legacy.json path/to/survey.json
//
// It keeps each food's name, about ten nutrients per 100 g, USDA's household
// measures and the trigger groups it maps to, and prints how many survey
// dishes list a gram weight for every ingredient.

import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { buildFoodFile, datasetFromJson } from '../src/lib/foodBuild';
import { FOODS_FILE } from '../src/lib/foods';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? resolve(args[outIdx + 1]) : resolve('public', FOODS_FILE);
const inputs = outIdx >= 0 ? args.filter((_, i) => i !== outIdx && i !== outIdx + 1) : args;
if (!inputs.length) {
  console.error('Usage: npx tsx scripts/build-foods.ts [--out file] foundation.json sr_legacy.json survey.json');
  process.exit(1);
}

// USDA's release name is in the file name, or for some files only in the folder's
const release = (p: string) => (/\d{4}-\d{2}/.test(basename(p)) ? basename(p) : `${basename(dirname(resolve(p)))}/${basename(p)}`);
const datasets = inputs.map(p => datasetFromJson(JSON.parse(readFileSync(p, 'utf8')), release(p)));
const { file, check, groupCounts } = buildFoodFile(datasets, new Date().toISOString().slice(0, 10));
mkdirSync(dirname(out), { recursive: true });
const text = JSON.stringify(file);
writeFileSync(out, text);

const mb = (n: number) => `${(n / 1e6).toFixed(2)} MB`;
console.log(`Wrote ${out}`);
for (const d of datasets) console.log(`  ${d.kind.padEnd(10)} ${String(d.foods.length).padStart(6)} foods  (${d.release})`);
console.log(`  ${file.foods.length} foods, ${mb(statSync(out).size)} raw, ${mb(gzipSync(text).length)} gzipped`);
console.log(`  foods with at least one household measure: ${file.foods.filter(f => f[4].length > 0).length}`);
console.log(`  foods with calories: ${file.foods.filter(f => f[3][0] !== null).length}`);
console.log('Survey dishes (FNDDS) ingredient weights:');
console.log(`  dishes with an ingredient list: ${check.dishes}`);
console.log(`  every ingredient weighed in grams: ${check.allWeighted}`);
console.log(`  some weighed: ${check.someWeighted}, none weighed: ${check.noneWeighted}`);
console.log(`  ingredients: ${check.ingredients}, with grams: ${check.weightedIngredients}`);
for (const ex of check.examples) {
  console.log(`  e.g. ${ex.name}`);
  for (const p of ex.parts) console.log(`       ${p.grams === null ? '   ? g' : `${String(Math.round(p.grams)).padStart(4)} g`}  ${p.name}`);
}
console.log('Foods per trigger group:');
console.log('  ' + Object.entries(groupCounts).sort((a, b) => b[1] - a[1]).map(([g, n]) => `${g} ${n}`).join(', '));
