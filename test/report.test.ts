// Unit tests for the doctor report PDF and label-photo text extraction.
// Run: npx tsx test/report.test.ts
import { trainModel } from '../src/lib/inference';
import { buildDoctorReport } from '../src/lib/doctorReport';
import { textWidth, wrapText } from '../src/lib/pdf';
import { BASE, simulate } from './sim/simulate';
import type { KnownAllergy } from '../src/lib/allergies';
import { extractIngredients } from '../src/lib/labelText';
import { parseIngredientText } from '../src/lib/off';

process.env.TZ = 'UTC';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const latin1 = (b: Uint8Array) => Array.from(b, c => String.fromCharCode(c)).join('');

/** Check the parts of a PDF a viewer relies on: header, objects, xref offsets, trailer. */
function pdfOk(bytes: Uint8Array): string | null {
  const s = latin1(bytes);
  if (!s.startsWith('%PDF-1.')) return 'no header';
  if (!s.trimEnd().endsWith('%%EOF')) return 'no %%EOF';
  const sx = /startxref\s+(\d+)/.exec(s);
  if (!sx) return 'no startxref';
  const xref = Number(sx[1]);
  if (s.slice(xref, xref + 4) !== 'xref') return `startxref ${xref} doesn't point at xref`;
  const m = /xref\s+0 (\d+)\s+/.exec(s.slice(xref));
  if (!m) return 'bad xref header';
  const n = Number(m[1]);
  const entries = s.slice(xref + m[0].length).split('\n').slice(0, n).map(l => l.trim());
  for (let i = 1; i < n; i++) {
    const off = Number(entries[i].slice(0, 10));
    if (!s.startsWith(`${i} 0 obj`, off)) return `object ${i} not at its xref offset ${off}`;
  }
  for (const m2 of s.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const start = m2.index! + m2[0].length;
    if (s.slice(start + Number(m2[1]), start + Number(m2[1]) + 10) !== '\nendstream') return 'stream length wrong';
  }
  return null;
}

// ---------- doctor report ----------
{
  const empty = trainModel([], [], []);
  const bytes = buildDoctorReport({ model: empty, eats: [], reactions: [], checkins: [], allergies: [] });
  const err = pdfOk(bytes);
  check('report with no logs is a valid PDF', err === null, err ?? `${bytes.length} bytes`);
  check('report with no logs says it is still learning', /Still learning|not enough|needs/i.test(latin1(bytes)));
}
{
  const { eats, reactions, checkins } = simulate(7919, { ...BASE, trigger: 'milk', days: 60 });
  const allergies: KnownAllergy[] = [
    { id: 'peanut', group: 'peanut', kind: 'diagnosed' } as KnownAllergy,
    { id: 'milk', group: 'milk', kind: 'suspected' } as KnownAllergy,
  ];
  const model = trainModel(eats, reactions, checkins, ['milk']);
  const bytes = buildDoctorReport({ model, eats, reactions, checkins, allergies, now: eats[eats.length - 1].timestamp });
  const s = latin1(bytes);
  const err = pdfOk(bytes);
  check('report with a milk link is a valid PDF', err === null, err ?? `${bytes.length} bytes`);
  check('report is one page', (s.match(/\/Type \/Page\b/g) ?? []).length === 1);
  check('report names the suspect', /Milk/.test(s), model.suspects.map(x => x.labels.join('+')).join(', '));
  check('report lists the diagnosed allergy', /Peanut/i.test(s));
  check('report under 100 KB', bytes.length < 100_000, `${bytes.length} bytes`);
}
{
  const w = textWidth('Hello', 10, false);
  check('Helvetica width of "Hello" at 10 pt', Math.abs(w - 22.78) < 0.01, w.toFixed(2));
  const lines = wrapText('one two three four five six seven eight nine ten', 10, 60, false);
  check('wrapping keeps every line inside the width', lines.every(l => textWidth(l, 10, false) <= 60) && lines.join(' ') === 'one two three four five six seven eight nine ten', lines.join(' | '));
}

// ---------- label photo text ----------
{
  const raw = `Nutrition Facts
Serving size 2/3 cup (55g)
Calories 230
INGREDIENTS: WHOLE GRAIN OATS, SUGAR, CANOLA OIL, WHEAT
FLOUR, HONEY, ALMONDS, SALT, SOY LECI-
THIN, NATURAL FLAVOR.
CONTAINS: WHEAT, ALMONDS, SOY.
MAY CONTAIN PEANUTS.
Store in a cool, dry place.
Distributed by Example Foods, Springfield`;
  const r = extractIngredients(raw);
  check('label: heading found', r.found);
  check('label: starts at the list', r.text.startsWith('WHOLE GRAIN OATS, SUGAR'), r.text.slice(0, 40));
  check('label: hyphenated word mended', r.text.includes('SOY LECITHIN'), r.text);
  check('label: allergen statements kept', /CONTAINS: WHEAT, ALMONDS, SOY\./.test(r.text) && /MAY CONTAIN PEANUTS/.test(r.text), r.text);
  check('label: nutrition panel and storage left out', !/Calories|Store in|Distributed/i.test(r.text), r.text);
  const parsed = parseIngredientText(r.text);
  check('label: list parses with traces apart', parsed.nodes.length === 9 && parsed.declared.includes('SOY') && !!parsed.mayContain && /peanut/i.test(parsed.mayContain), JSON.stringify(parsed));
}
{
  const r = extractIngredients('Ingredients: milk, cream, sugar, egg yolks, vanilla extract\nNutrition Information\nPer 100 g');
  check('label: list ends at the nutrition panel', r.found && r.text === 'milk, cream, sugar, egg yolks, vanilla extract', r.text);
  const r2 = extractIngredients('Organic peanuts, salt\nNet Wt 16 oz');
  check('label: no heading keeps all text for review', !r2.found && r2.text.includes('peanuts'), r2.text);
  const r3 = extractIngredients('Ingredients: oats, sugar.\nBest before: see lid');
  check('label: list ends at its full stop', r3.text === 'oats, sugar.', r3.text);
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
