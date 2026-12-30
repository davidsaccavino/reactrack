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
import { groupName } from '../src/lib/allergies';
import { GROUP_LABEL } from '../src/lib/triggers';
import type { BowelEvent, ModelState, ReactionEvent, Suspect, SymptomClass } from '../src/types';
import { engineReactions } from '../src/lib/stool';
import { mulberry } from './sim/simulate';

process.env.TZ = 'UTC';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};
const latin1 = (b: Uint8Array) => Array.from(b, c => String.fromCharCode(c)).join('');
/** The words drawn on the pages, in order, joined by spaces (lines run together, escapes undone). */
const pageText = (b: Uint8Array) => [...latin1(b).matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(m => m[1].replace(/\\(.)/g, '$1')).join(' ');
// Names of diseases, conditions, diagnostic tests or criteria the app must not show
// (FDA general wellness: naming them would move the app toward a medical device).
const CONDITION_WORDS = /celiac|coeliac|\brome\b|\bibs\b|irritable bowel|intoleran|malabsorption|syndrome|disease|disorder|migraine|\bige\b|\bttg\b|breath test|skin prick|consistent with/i;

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
  check('patterns page: heading and "does not diagnose" line', /Patterns worth discussing with your doctor/.test(s) && /does not diagnose/.test(s));
  check('patterns page: not a medical device, talk first before cutting out a food group', /ReacTrack is not a medical device/.test(s) && /Before cutting out a whole food group/.test(s));
  check('milk pattern: questions for the doctor, no condition or test named', /Worth asking the doctor about/.test(s) && /lactose-free dairy/.test(s)
    && !CONDITION_WORDS.test(s), (CONDITION_WORDS.exec(s) ?? [''])[0]);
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
        !/Worth asking the doctor/.test(txt) && /Recurring gut symptoms/.test(txt) === recurring && !CONDITION_WORDS.test(txt)
        && (txt.match(/\/Type \/Page\b/g) ?? []).length === (recurring ? 2 : 1), `recurring ${recurring}`);
    }
  }
  check('no trigger, no suspect: no patterns, even with a named milk check', noSuspect > 20 && shown === 0, `${shown} of ${noSuspect}`);
}
{
  const { eats, reactions, checkins } = simulate(7919, { ...BASE, trigger: 'gluten', days: 45 });
  const model = trainModel(eats, reactions, checkins);
  const pt = patternsToDiscuss(model).find(x => x.suspect.groups.includes('gluten'));
  check('gluten pattern: ask whether tests would help before changing what is eaten', !!pt && pt.ask.some(t => /tests would help/.test(t)), JSON.stringify(pt?.ask));
  check('gluten pattern: keep eating wheat, barley and rye until the doctor has looked', !!pt && pt.cautions.some(c => /Keep eating wheat/.test(c) && /falsely negative/.test(c)));
  const bytes = buildDoctorReport({ model, eats, reactions, checkins, allergies: [], now: eats[eats.length - 1].timestamp });
  check('gluten report is a valid PDF', pdfOk(bytes) === null);
  check('gluten report names no condition or test', !CONDITION_WORDS.test(latin1(bytes)), (CONDITION_WORDS.exec(latin1(bytes)) ?? [''])[0]);
}
{
  // every food group and symptom kind: the words for the doctor name no condition or test
  const classes: SymptomClass[] = ['gi', 'skin', 'neuro', 'other'];
  const suspects = Object.keys(GROUP_LABEL).flatMap(g => classes.map(c =>
    ({ groups: [g], labels: [GROUP_LABEL[g]], symptomClass: c, minGrams: {} }) as unknown as Suspect));
  const pts = patternsToDiscuss({ ready: true, suspects } as unknown as ModelState);
  const words = pts.flatMap(x => [...x.ask, ...x.cautions]);
  const bad = words.filter(w => CONDITION_WORDS.test(w));
  check('every pattern: something to ask, and no condition or test named', pts.length === suspects.length && pts.every(x => x.ask.length > 0) && bad.length === 0, bad.join(' | '));
  const egg = pts.find(x => x.suspect.groups[0] === 'egg' && x.suspect.symptomClass === 'skin');
  check('skin symptoms after egg: allergist and emergency care', !!egg && egg.ask.some(a => /allergist/.test(a)) && egg.cautions.some(c => /emergency care/.test(c)));
  check('allergy setup: gluten preset names no condition', !CONDITION_WORDS.test(groupName('gluten')), groupName('gluten'));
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
  // stool form: page 2 sums up the 7 types, and loose stools after the linked food
  const { eats, reactions, checkins } = simulate(7919, { ...BASE, trigger: 'milk', days: 60 });
  const rnd = mulberry(3);
  const bowels: BowelEvent[] = [];
  const DAYMS = 86_400_000;
  for (let d = 0; d < 60; d++) bowels.push({ timestamp: eats[0].timestamp + d * DAYMS + 6 * 3_600_000, form: rnd() < 0.15 ? 2 : 4 });
  for (const e of eats) if ((e.exposures.milk ?? 0) > 0 && rnd() < 0.6) bowels.push({ timestamp: e.timestamp + (2 + rnd() * 6) * 3_600_000, form: rnd() < 0.5 ? 6 : 7, urgent: rnd() < 0.3 });
  const model = trainModel(eats, engineReactions(reactions, bowels), checkins);
  const now = eats[eats.length - 1].timestamp;
  const bytes = buildDoctorReport({ model, eats, reactions, checkins, allergies: [], bowels, now });
  const txt = pageText(bytes);
  check('report with stools is a valid PDF', pdfOk(bytes) === null, pdfOk(bytes) ?? '');
  check('page 1 counts bowel movements and the stools read as symptoms', /bowel movements, /.test(txt) && /hard or loose stools, counted as gut symptoms/.test(txt));
  check('page 2 has the 7-type summary', /Stool form on the 7-type scale/.test(txt) && /Type 1: Separate hard lumps/.test(txt) && /Type 7: Watery/.test(txt));
  check('...with a week-by-week table', /Week starting/.test(txt) && /Had to rush/.test(txt));
  check('the milk link says how often loose stools followed it', /Loose stools \(types 6 and 7\) followed \d+ of \d+ meals with it/.test(txt),
    model.suspects.map(x => `${x.labels.join('+')}/${x.symptomClass}`).join(', '));
  check('stool form is no longer listed as missing from the log', !/stool form \(for example/.test(txt));
  check('stool report names no condition or test', !CONDITION_WORDS.test(txt), (CONDITION_WORDS.exec(txt) ?? [''])[0]);
  check('stool report never states a diagnosis', !/(you have|diagnosed with|likely has|probable)/i.test(txt));
  const plain = pageText(buildDoctorReport({ model, eats, reactions, checkins, allergies: [], now }));
  check('without stools passed: no stool section', !/7-type scale/.test(plain));
}
{
  // only bowel movements, no link and no recurring gut symptoms: page 2 is the stool summary alone
  const empty = trainModel([], [], []);
  const t = Date.UTC(2026, 5, 1, 8);
  const bowels: BowelEvent[] = [0, 1, 2, 3].map(d => ({ timestamp: t + d * 86_400_000, form: 4 }));
  const bytes = buildDoctorReport({ model: empty, eats: [], reactions: [], checkins: [], allergies: [], bowels, now: t + 4 * 86_400_000 });
  const txt = pageText(bytes);
  check('stools only: valid two-page PDF', pdfOk(bytes) === null && (latin1(bytes).match(/\/Type \/Page\b/g) ?? []).length === 2);
  check('stools only: page 2 is titled for bowel movements, no patterns heading', /Bowel movements ReacTrack/.test(txt) && !/Patterns worth discussing with your doctor/.test(txt));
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
