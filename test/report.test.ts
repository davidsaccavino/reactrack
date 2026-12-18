// Unit tests for the doctor report PDF and label-photo text extraction.
// Run: npx tsx test/report.test.ts
import { trainModel } from '../src/lib/inference';
import { buildDoctorReport } from '../src/lib/doctorReport';
import { textWidth, wrapText } from '../src/lib/pdf';
import { BASE, simulate } from './sim/simulate';
import type { KnownAllergy } from '../src/lib/allergies';
import { extractIngredients } from '../src/lib/labelText';
import { parseIngredientText } from '../src/lib/off';
import { gutInputs, patternsToDiscuss } from '../src/lib/patterns';
import type { ReactionEvent } from '../src/types';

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
  check('report with a link has a second page for patterns', (s.match(/\/Type \/Page\b/g) ?? []).length >= 2);
  check('page 1 points to the patterns page', /Page 2: patterns worth discussing/.test(s));
  check('patterns page: heading and "does not diagnose" line', /Patterns worth discussing with your doctor/.test(s) && /ReacTrack does not diagnose/.test(s));
  check('milk pattern: lactose intolerance and milk allergy, breath test', /Lactose intolerance/.test(s) && /milk protein allergy/.test(s) && /breath test for lactose/.test(s));
  check('patterns page never states a diagnosis', !/(you have|diagnosed with|likely has|probable)/i.test(s));
  check('report names the suspect', /Milk/.test(s), model.suspects.map(x => x.labels.join('+')).join(', '));
  check('report lists the diagnosed allergy', /Peanut/i.test(s));
  check('report under 100 KB', bytes.length < 100_000, `${bytes.length} bytes`);
}
{
  // patterns come only from suspects, which passed the chance check
  let shown = 0, noSuspect = 0;
  for (let k = 1; k <= 30; k++) {
    const { eats, reactions, checkins } = simulate(k * 104729, { ...BASE, bgPerDay: 0.3 });
    const model = trainModel(eats, reactions, checkins, ['milk']);
    if (model.suspects.length) continue;
    noSuspect++;
    if (patternsToDiscuss(model).length) shown++;
    if (noSuspect === 1) {
      const bytes = buildDoctorReport({ model, eats, reactions, checkins, allergies: [], now: eats[eats.length - 1].timestamp });
      const txt = latin1(bytes), recurring = !!gutInputs(reactions, eats[eats.length - 1].timestamp, eats[0].timestamp);
      check('no link: no food pattern, gut summary only when gut symptoms recur',
        !/Consistent with/.test(txt) && /Rome IV/.test(txt) === recurring
        && (txt.match(/\/Type \/Page\b/g) ?? []).length === (recurring ? 2 : 1), `recurring ${recurring}`);
    }
  }
  check('no trigger, no suspect: no patterns, even with a named milk check', noSuspect > 20 && shown === 0, `${shown} of ${noSuspect}`);
}
{
  const { eats, reactions, checkins } = simulate(7919, { ...BASE, trigger: 'gluten', days: 45 });
  const model = trainModel(eats, reactions, checkins);
  const pt = patternsToDiscuss(model).find(x => x.suspect.groups.includes('gluten'));
  check('gluten pattern: celiac blood test to ask about', !!pt && pt.tests.some(t => /Celiac blood test/.test(t)), JSON.stringify(pt?.tests));
  check('gluten pattern: keep eating gluten until tested', !!pt && pt.cautions.some(c => /falsely negative/.test(c)));
  check('gluten pattern: conditions listed alphabetically, celiac among them', !!pt && pt.conditions.includes('Celiac disease')
    && pt.conditions.every((c, i, a) => i === 0 || a[i - 1].localeCompare(c) <= 0), JSON.stringify(pt?.conditions));
  const bytes = buildDoctorReport({ model, eats, reactions, checkins, allergies: [], now: eats[eats.length - 1].timestamp });
  check('gluten report is a valid PDF', pdfOk(bytes) === null);
}
{
  const t0 = Date.UTC(2026, 5, 1, 12);
  const day = 86_400_000;
  const r = (d: number, symptom: ReactionEvent['symptom']) => ({ id: `${d}${symptom}`, timestamp: t0 + d * day, symptom, severity: 2 } as ReactionEvent);
  const often = [...Array.from({ length: 40 }, (_, i) => r(i * 2, 'stomach_pain')), ...Array.from({ length: 10 }, (_, i) => r(i * 7 + 1, 'diarrhea'))];
  const g = gutInputs(often, t0 + 80 * day, t0);
  check('gut inputs: counts pain days and diarrhea days', !!g && g.painDays === 40 && g.diarrheaDays === 10 && g.days === 80, JSON.stringify(g));
  check('gut inputs: rare gut symptoms give no section', gutInputs([r(3, 'gas'), r(40, 'bloating')], t0 + 80 * day, t0) === null);
  check('gut inputs: only the last 3 months', gutInputs(often, t0 + 400 * day, t0) === null);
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
