// A one-page summary for a doctor or allergist, built on the phone.
// Everything in it comes from the user's own logs and list; nothing is sent
// anywhere unless the user shares the file.
import type { BowelEvent, CheckIn, EatEvent, GroupCheck, ModelState, ReactionEvent, SymptomClass } from '../types';
import { patternName } from './mealPatterns';
import { CLASS_LABEL, classOf, isGutClass, symptomDef, type OtherCause } from '../types';

const CAUSE_REPORT_LABEL: Record<OtherCause, string> = {
  poor_sleep: 'Poor sleep', alcohol: 'Alcohol', pain_reliever: 'Pain reliever taken', hard_exercise: 'Hard exercise',
  stress: 'Stressful day', period: 'Menstrual period', new_medicine: 'New medicine or supplement', illness: 'Illness',
};
import { allergyName, type KnownAllergy } from './allergies';
import { dayKey } from './inference';
import { fmtGrams } from './format';
import { fmtTimes, pct, rankLinks, rateRatio, strengthOf, STRENGTH_LABEL, wilson } from './stats';
import { PdfPage, buildPdf, fitText, wrapText } from './pdf';
import { notInLogs, gutInputs, patternsToDiscuss, type GutInputs, type Pattern } from './patterns';
import { STOOL_FORMS, engineReactions, stoolAfter, stoolSummary, type StoolAfter, type StoolSummary } from './stool';

const HOUR = 3600_000, DAY = 24 * HOUR;
const X0 = 48, RIGHT = 564, W = RIGHT - X0;
const BOTTOM = 742;   // keep clear of the footer
const TEAL: [number, number, number] = [0, 0.42, 0.38];
const GRAY = 0.4;

export interface ReportInput {
  model: ModelState;
  eats: EatEvent[];
  reactions: ReactionEvent[];
  checkins: CheckIn[];
  allergies: KnownAllergy[];
  /** Bowel movements: hard and loose ones are counted as gut symptoms, as the engine does, and summed up on page 2. */
  bowels?: BowelEvent[];
  now?: number;
}

const VERDICT_TEXT: Record<GroupCheck['verdict'], string> = {
  supported: 'logs support it',
  unlikely: 'no sign of it in the logs',
  unclear: 'logs not clear yet',
  'too-few': 'too few meals with it to check',
  'not-ready': 'not enough logs yet to check',
};

const fmtDay = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const fmtShort = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const fmtWhen = (t: number) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const hours = (h: number) => (h < 1 ? `${Math.round(h * 60)} min` : `${h} h`);
const SEVERITY = ['', 'mild', 'moderate', 'severe'];

export function suspectTitle(labels: string[], groups: string[], minGrams: Record<string, number>): string {
  return labels.map((l, i) => (minGrams[groups[i]] != null ? `${l} (about ${fmtGrams(minGrams[groups[i]])} or more)` : l)).join(' + ');
}

export function buildDoctorReport(input: ReportInput): Uint8Array<ArrayBuffer> {
  const { model, allergies } = input;
  const now = input.now ?? Date.now();
  const eats = [...input.eats].sort((a, b) => a.timestamp - b.timestamp);
  const bowels = input.bowels ?? [];
  // the symptoms the engine read: logged ones plus hard and loose stools
  const reactions = [...engineReactions(input.reactions, bowels)].sort((a, b) => a.timestamp - b.timestamp);
  const fromStools = reactions.length - input.reactions.length;
  const p = new PdfPage();
  let y = 56;

  const para = (s: string, o: { size?: number; bold?: boolean; color?: number; indent?: number; gap?: number } = {}) => {
    const size = o.size ?? 9.5, lh = size * 1.3, x = X0 + (o.indent ?? 0);
    for (const line of wrapText(s, size, RIGHT - x, o.bold)) {
      if (y > BOTTOM) return;
      p.text(x, y, line, { size, bold: o.bold, color: o.color });
      y += lh;
    }
    y += o.gap ?? 2;
  };
  const heading = (s: string) => {
    y += 8;
    p.text(X0, y, s, { size: 11.5, bold: true, color: TEAL });
    y += 4;
    p.line(X0, y, RIGHT, y, 0.5, 0.75);
    y += 12;
  };

  // ---- header ----
  p.text(X0, y, 'Food and symptom summary', { size: 18, bold: true });
  p.text(RIGHT, y, 'ReacTrack', { size: 10, bold: true, color: TEAL, align: 'right' });
  y += 18;
  const first = Math.min(eats[0]?.timestamp ?? now, reactions[0]?.timestamp ?? now);
  para(`Made ${fmtDay(now)} from a food and symptom log the patient kept on their phone. `
    + `Covers ${fmtDay(first)} to ${fmtDay(Math.min(now, Math.max(eats.at(-1)?.timestamp ?? now, reactions.at(-1)?.timestamp ?? now)))}.`,
  { color: GRAY });
  const nScanned = eats.filter(e => !e.unscanned && !e.quick).length;
  para(`${eats.length} meals logged (${nScanned} scanned from the barcode, ingredients known), `
    + `${input.reactions.length} symptoms${fromStools ? ` (plus ${fromStools} hard or loose stools, counted as gut symptoms)` : ''}, `
    + `${bowels.length ? `${bowels.length} bowel movements, ` : ''}${input.checkins.length} days the patient confirmed every symptom was logged.`);

  // ---- known allergies ----
  heading('Allergies and sensitivities the patient listed');
  const diagnosed = allergies.filter(a => a.kind === 'diagnosed');
  const suspected = allergies.filter(a => a.kind === 'suspected');
  if (!allergies.length) para('None listed.');
  if (diagnosed.length) para(`Diagnosed (as reported): ${diagnosed.map(allergyName).join(', ')}. Not tested against the logs.`);
  if (suspected.length) {
    para(`Suspected by the patient: ${suspected.map(a => {
      const c = a.group ? model.checks.find(x => x.group === a.group) : undefined;
      return `${allergyName(a)} (${c ? VERDICT_TEXT[c.verdict] : 'flagged on labels only'})`;
    }).join('; ')}.`);
  }

  // ---- links ----
  heading('Foods the logs link to symptoms');
  if (!model.ready) {
    const r = model.readiness;
    para(`Not enough logs to test yet: ${r.days} of ${r.daysNeeded} days, ${r.analysedMeals} of ${r.mealsNeeded} `
      + `scanned meals, ${r.reactions} of ${r.reactionsNeeded} symptoms.`);
  } else if (!model.suspects.length) {
    para(`No food stands out beyond chance across ${model.nAnalysed} scanned meals.`);
  } else {
    for (const s of rankLinks(model.suspects)) {
      const ratio = rateRatio(s.nExposedFollowed, s.nExposed, s.nOtherFollowed, s.nOther);
      const a = wilson(s.nExposedFollowed, s.nExposed), b = wilson(s.nOtherFollowed, s.nOther);
      const sym = CLASS_LABEL[s.symptomClass];
      para(`${suspectTitle(s.labels, s.groups, s.minGrams)}: ${STRENGTH_LABEL[strengthOf(ratio, s.pValue, s.probability)].toLowerCase()}, ${sym}`, { bold: true, gap: 0 });
      para(`${s.nExposedFollowed} of ${s.nExposed} meals with it were followed by ${sym} (${pct(a.est)}, 95% range ${pct(a.lo)}–${pct(a.hi)}), `
        + `against ${s.nOtherFollowed} of ${s.nOther} other meals (${pct(b.est)}, ${pct(b.lo)}–${pct(b.hi)}). `
        + `About ${fmtTimes(ratio.est)} times as often (95% range ${fmtTimes(ratio.lo)} to ${fmtTimes(ratio.hi)}). `
        + `Permutation p = ${s.pValue.toFixed(3)}, adjusted across all ingredient groups.`
        + (s.groups.length > 1 ? ' These were almost always eaten together, so the logs cannot separate them.' : ''),
      { indent: 10, gap: 4 });
    }
  }
  // meal patterns: about the meal as a whole, from the calories and macros logged
  if (model.patterns?.length) {
    heading('Meal patterns in the logs');
    for (const s of rankLinks(model.patterns)) {
      const sym = CLASS_LABEL[s.symptomClass];
      para(`${patternName(s)}: followed by ${sym} in ${s.nExposedFollowed} of ${s.nExposed} such meals, against `
        + `${s.nOtherFollowed} of ${s.nOther} other meals (permutation p = ${s.pValue.toFixed(3)}).`, { gap: 4 });
    }
  }

  // other things marked on the check-in, linked by the all-foods model
  if (model.causes?.length) {
    heading('Other things linked in the logs');
    for (const c of model.causes) {
      const sym = CLASS_LABEL[c.symptomClass];
      para(`${CAUSE_REPORT_LABEL[c.cause]} (marked on ${c.nDays} days): followed by ${sym} after ${c.nMealsFollowed} of ${c.nMeals} meals `
        + `on those days, against ${c.nOtherFollowed} of ${c.nOther} on other days. Model chance it plays a part: ${pct(c.probability)}. `
        + 'Association only; it can run either way.', { gap: 4 });
    }
  }

  const patterns = patternsToDiscuss(model);
  const gut = gutInputs(reactions, now, first);
  const stool = stoolSummary(bowels, now, { minStools: 3 });
  const page2 = patterns.length > 0 || !!gut || !!stool;
  if (page2) para(`Page 2: ${patterns.length || gut ? 'patterns worth discussing with a doctor, and questions to ask' : ''}`
    + `${(patterns.length || gut) && stool ? '; ' : ''}${stool ? 'stool form on the 7-type scale' : ''}.`, { color: GRAY, gap: 4 });

  // ---- timeline ----
  const nDays = Math.max(7, Math.min(60, Math.ceil((now - first) / DAY) + 1));
  heading(`Symptom timeline, last ${nDays} days`);
  drawTimeline(p, y, nDays, now, eats, reactions, input.checkins, model);
  y += timelineHeight(nDays, reactions, now, model) + 6;

  // ---- recent symptoms ----
  heading('Most recent symptoms, with the logged meals in the time before each');
  const colW = [84, 112, 66], cx = [X0, X0 + colW[0], X0 + colW[0] + colW[1], X0 + colW[0] + colW[1] + colW[2]];
  p.text(cx[0], y, 'Started', { size: 8.5, bold: true, color: GRAY });
  p.text(cx[1], y, 'Symptom', { size: 8.5, bold: true, color: GRAY });
  p.text(cx[2], y, 'Window before', { size: 8.5, bold: true, color: GRAY });
  p.text(cx[3], y, 'Meals logged in that window, latest first', { size: 8.5, bold: true, color: GRAY });
  y += 12;
  const recent = [...reactions].reverse();
  let shown = 0;
  for (const r of recent) {
    if (y > BOTTOM - 4) break;
    const def = symptomDef(r.symptom);
    const [lo, hi] = def.windowHours;
    const before = eats.filter(e => e.timestamp <= r.timestamp - lo * HOUR && e.timestamp >= r.timestamp - hi * HOUR)
      .reverse().map(e => e.productName);
    const uniq = [...new Set(before)];
    const foods = uniq.length ? uniq.join(', ') : 'nothing logged';
    p.text(cx[0], y, fmtWhen(r.timestamp), { size: 8.5 });
    p.text(cx[1], y, fitText(`${def.label}, ${SEVERITY[r.severity]}`, 8.5, colW[1] - 6), { size: 8.5 });
    p.text(cx[2], y, `${hours(lo)}–${hours(hi)}`, { size: 8.5, color: GRAY });
    p.text(cx[3], y, fitText(foods, 8.5, RIGHT - cx[3]), { size: 8.5, color: uniq.length ? 0 : GRAY });
    y += 11.5;
    shown++;
  }
  if (!recent.length) para('No symptoms logged.');
  else if (shown < recent.length) p.text(X0, Math.min(y, BOTTOM + 8), `${recent.length - shown} earlier symptoms not shown.`, { size: 8, color: GRAY });

  footer(p);
  const pages = [p];
  if (page2) {
    const after = (s: Pattern['suspect']) => isGutClass(s.symptomClass) ? stoolAfter(eats, bowels, s.groups, s.minGrams) : null;
    pages.push(...patternsPages(patterns, gut, stool, after));
  }
  return buildPdf(pages, 'Food and symptom summary');
}

function footer(p: PdfPage) {
  p.line(X0, 756, RIGHT, 756, 0.5, 0.75);
  for (const [i, line] of wrapText('Self-logged data. A "link" means symptoms followed meals with that food more often than chance would explain '
    + 'in this person\'s logs; it is a lead to test, not a diagnosis or an allergy test result. Ingredient amounts are estimates from product labels.', 7.5, W).entries()) {
    p.text(X0, 767 + i * 9.5, line, { size: 7.5, color: GRAY });
  }
}

// ---------- page 2: patterns worth discussing ----------

function patternsPages(patterns: Pattern[], gut: GutInputs | null, stool: StoolSummary | null,
  after: (s: Pattern['suspect']) => StoolAfter | null): PdfPage[] {
  const pages: PdfPage[] = [];
  let p = new PdfPage(), y = 56;
  const newPage = () => {
    footer(p); pages.push(p);
    p = new PdfPage(); y = 56;
    p.text(X0, y, 'Patterns worth discussing with your doctor (continued)', { size: 12, bold: true });
    y += 20;
  };
  // keep a block on one page
  const need = (h: number) => { if (y + h > BOTTOM) newPage(); };
  const para = (s: string, o: { size?: number; bold?: boolean; color?: number | [number, number, number]; indent?: number; gap?: number } = {}) => {
    const size = o.size ?? 9.5, lh = size * 1.3, x = X0 + (o.indent ?? 0);
    for (const line of wrapText(s, size, RIGHT - x, o.bold)) {
      need(lh);
      p.text(x, y, line, { size, bold: o.bold, color: o.color });
      y += lh;
    }
    y += o.gap ?? 2;
  };
  const list = (title: string, items: string[]) => {
    para(title, { size: 9, bold: true, indent: 10, gap: 0 });
    for (const it of items) para(`- ${it}`, { size: 9, indent: 18, gap: 0 });
    y += 3;
  };

  p.text(X0, y, patterns.length || gut ? 'Patterns worth discussing with your doctor' : 'Bowel movements', { size: 16, bold: true });
  p.text(RIGHT, y, 'ReacTrack', { size: 10, bold: true, color: TEAL, align: 'right' });
  y += 18;
  if (patterns.length || gut) para('ReacTrack is not a medical device and does not diagnose. Each pattern below is a food that symptoms followed more often '
    + 'than chance would explain in these logs, after allowing for the other foods listed and for time of day. A pattern like this '
    + 'can have more than one explanation, and only a clinician can say what it means.', { color: GRAY, gap: 2 });
  if (patterns.length || gut) para('Before cutting out a whole food group, such as wheat or dairy, talk it over with the doctor.', { color: GRAY, gap: 8 });

  for (const pt of patterns) {
    const s = pt.suspect, sym = CLASS_LABEL[s.symptomClass];
    const title = suspectTitle(s.labels, s.groups, s.minGrams);
    need(58 + 12 * pt.ask.length + 24 * pt.cautions.length + (s.groups.length > 1 ? 12 : 0));
    para(`${cap(sym)} after ${title}`, { bold: true, size: 10.5, gap: 1 });
    y = rateChart(p, y, `With ${title}`, s.nExposedFollowed, s.nExposed, s.nOtherFollowed, s.nOther, sym);
    if (s.groups.length > 1) para('These were almost always eaten together, so the logs cannot say which one it is.', { size: 9, indent: 10, color: GRAY });
    const st = after(s);
    if (st) for (const line of stoolAfterLines(st)) para(line, { size: 9, indent: 10 });
    list('Worth asking the doctor about:', pt.ask);
    for (const c of pt.cautions) para(c, { size: 9, bold: true, indent: 10, color: [0.6, 0.1, 0.05] });
    y += 8;
  }

  if (gut) {
    need(150);
    y += 4;
    p.text(X0, y, 'Recurring gut symptoms: what the log shows', { size: 11.5, bold: true, color: TEAL });
    y += 4; p.line(X0, y, RIGHT, y, 0.5, 0.75); y += 12;
    const perWeek = (d: number) => (d * 7 / gut.days).toFixed(1);
    para(`Over the last ${gut.days} days, gut symptoms were logged on ${gut.gutDays} days: stomach pain on ${gut.painDays} `
      + `(about ${perWeek(gut.painDays)} days a week), diarrhea on ${gut.diarrheaDays}, constipation on ${gut.constipationDays}, `
      + `bloating on ${gut.bloatingDays}.`, { gap: 3 });
    if (gut.days < 90) para(`The log covers ${gut.days} days, less than 3 months.`, { color: GRAY, gap: 3 });
    if (stool) para('Diarrhea and constipation here include the loose (types 6 and 7) and hard (types 1 and 2) stools the patient logged.', { color: GRAY, gap: 3 });
    list('Not recorded by the app, for the clinician to ask:', notInLogs(!!stool));
  }

  if (stool) stoolSection(stool);

  function stoolSection(st: StoolSummary) {
    need(118 + 7 * 13);
    y += 4;
    p.text(X0, y, 'Stool form on the 7-type scale (Bristol stool scale)', { size: 11.5, bold: true, color: TEAL });
    y += 4; p.line(X0, y, RIGHT, y, 0.5, 0.75); y += 12;
    const share = (k: number) => pct(st.total ? k / st.total : 0);
    para(`${st.total} bowel movements logged over ${st.days} days (${fmtShort(st.from)} to ${fmtShort(st.to - DAY)}), `
      + `about ${st.perDay.toFixed(1)} a day. Hard (types 1 and 2): ${st.hard} (${share(st.hard)}), on ${st.hardDays} days. `
      + `Typical (types 3 to 5): ${st.typical} (${share(st.typical)}). Loose (types 6 and 7): ${st.loose} (${share(st.loose)}), on ${st.looseDays} days. `
      + `Had to rush: ${st.urgent}.`, { gap: 6 });
    // one bar per type, with the count written beside it (no shade carries meaning on its own)
    const labW = 170, barW = 200, bx = X0 + 10 + labW, h = 8, most = Math.max(1, ...st.byType);
    for (const f of STOOL_FORMS) {
      const n = st.byType[f.form - 1];
      p.text(X0 + 10, y + 7, fitText(`Type ${f.form}: ${f.label}`, 8.5, labW - 6), { size: 8.5 });
      p.rect(bx, y, barW, h, { fill: 0.93 });
      if (n) p.rect(bx, y, barW * n / most, h, { fill: f.hint === 'typical' ? 0.62 : TEAL });
      p.text(bx + barW + 6, y + 7, `${n} (${share(n)}), ${f.hint}`, { size: 8, color: GRAY });
      y += h + 5;
    }
    y += 6;
    if (st.weeks.length >= 2) {
      need(16 + 11.5 * (st.weeks.length + 1));
      para('By week:', { size: 9, bold: true, gap: 1 });
      const cols = [X0 + 10, X0 + 110, X0 + 180, X0 + 270, X0 + 360, X0 + 440];
      ['Week starting', 'Logged', 'Hard (1-2)', 'Typical (3-5)', 'Loose (6-7)', 'Had to rush'].forEach((t, i) =>
        p.text(cols[i], y, t, { size: 8.5, bold: true, color: GRAY }));
      y += 11.5;
      for (const w of st.weeks) {
        [fmtShort(w.start), w.total, w.hard, w.typical, w.loose, w.urgent].forEach((v, i) => p.text(cols[i], y, String(v), { size: 8.5 }));
        y += 11.5;
      }
      y += 4;
    }
    para('Counts as the patient logged them; days with no entry may simply not have been logged.', { size: 8.5, color: GRAY });
  }

  footer(p); pages.push(p);
  return pages;
}

/** Two bars: share of meals followed by the symptom with the food and without, with 95% ranges. */
function rateChart(p: PdfPage, top: number, label: string, k1: number, n1: number, k2: number, n2: number, sym: string): number {
  const x0 = X0 + 10, labW = 150, barW = 220, bx = x0 + labW, h = 8;
  const rows: [string, number, number, [number, number, number] | number][] = [[label, k1, n1, TEAL], ['Other meals', k2, n2, 0.62]];
  let y = top;
  for (const [name, k, n, color] of rows) {
    const r = wilson(k, n);
    p.text(x0, y + 7, fitText(name, 8.5, labW - 6), { size: 8.5 });
    p.rect(bx, y, barW, h, { fill: 0.93 });
    p.rect(bx, y, barW * r.est, h, { fill: color });
    const lo = bx + barW * r.lo, hi = bx + barW * r.hi, mid = y + h / 2;
    p.line(lo, mid, hi, mid, 0.8, 0.15);
    p.line(lo, mid - 3, lo, mid + 3, 0.8, 0.15);
    p.line(hi, mid - 3, hi, mid + 3, 0.8, 0.15);
    p.text(bx + barW + 6, y + 7, `${pct(r.est)} of ${n} meals (95% range ${pct(r.lo)}-${pct(r.hi)})`, { size: 8, color: GRAY });
    y += h + 6;
  }
  p.text(bx, y + 6, `Share of meals followed by ${sym}`, { size: 7.5, color: GRAY });
  return y + 16;
}

/** Loose and hard stools after meals with a linked food, against other scanned meals. */
export function stoolAfterLines(st: StoolAfter): string[] {
  const out: string[] = [];
  const line = (kind: string, types: string, r: StoolAfter['loose']) => {
    if (!r.with.n || !(r.with.k + r.without.k)) return;
    out.push(`${cap(kind)} stools (types ${types}) followed ${r.with.k} of ${r.with.n} meals with it (${pct(r.with.k / r.with.n)}), `
      + `against ${r.without.k} of ${r.without.n} other meals (${pct(r.without.n ? r.without.k / r.without.n : 0)}).`);
  };
  line('loose', '6 and 7', st.loose);
  line('hard', '1 and 2', st.hard);
  return out;
}

// ---------- timeline ----------

const LABEL_W = 116;

function timelineRows(nDays: number, reactions: ReactionEvent[], now: number, model: ModelState) {
  const start = startOfDay(now) - (nDays - 1) * DAY;
  const classes = (['gi', 'loose', 'hard', 'skin', 'neuro', 'other'] as SymptomClass[])
    .filter(c => reactions.some(r => r.timestamp >= start && classOf(r.symptom) === c));
  return { start, classes, suspects: rankLinks(model.suspects).slice(0, 2) };
}
function timelineHeight(nDays: number, reactions: ReactionEvent[], now: number, model: ModelState) {
  const { classes, suspects } = timelineRows(nDays, reactions, now, model);
  return (Math.max(1, classes.length) + suspects.length) * 15 + 40;
}
function startOfDay(t: number) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }

function drawTimeline(p: PdfPage, top: number, nDays: number, now: number, eats: EatEvent[],
  reactions: ReactionEvent[], checkins: CheckIn[], model: ModelState) {
  const { start, classes, suspects } = timelineRows(nDays, reactions, now, model);
  const x1 = X0 + LABEL_W, colW = (RIGHT - x1) / nDays;
  const box = Math.min(colW - 1.2, 9);
  const dayIdx = (t: number) => Math.floor((startOfDay(t) - start) / DAY + 0.5);
  let y = top;
  const rowLine = (label: string) => {
    p.text(X0, y + 3, fitText(label, 8.5, LABEL_W - 6), { size: 8.5 });
    p.line(x1, y + 5.5, RIGHT, y + 5.5, 0.3, 0.85);
  };
  if (!classes.length) { rowLine('No symptoms'); y += 15; }
  for (const c of classes) {
    rowLine(cap(CLASS_LABEL[c]));
    const worst = new Map<number, number>();
    for (const r of reactions) {
      if (classOf(r.symptom) !== c || r.timestamp < start) continue;
      const d = dayIdx(r.timestamp);
      worst.set(d, Math.max(worst.get(d) ?? 0, r.severity));
    }
    for (const [d, sev] of worst) {
      if (d < 0 || d >= nDays) continue;
      p.rect(x1 + d * colW + (colW - box) / 2, y - 3.5 + (9 - box) / 2, box, box, { fill: sev === 3 ? 0.1 : sev === 2 ? 0.42 : 0.72 });
    }
    y += 15;
  }
  for (const s of suspects) {
    rowLine(`Ate ${s.labels.join(' + ').replace(/\s*\(.*?\)/g, '').toLowerCase()}`);
    const days = new Set<number>();
    for (const e of eats) {
      if (e.timestamp < start) continue;
      const hit = s.groups.some(g => (e.exposures[g] ?? 0) > 0 && (e.quick || (e.exposures[g] ?? 0) >= (s.minGrams[g] ?? 0)));
      if (hit) days.add(dayIdx(e.timestamp));
    }
    for (const d of days) if (d >= 0 && d < nDays) p.circle(x1 + d * colW + colW / 2, y + 1, Math.min(3, box / 2), TEAL);
    y += 15;
  }
  // axis: confirmed days and dates
  const confirmed = new Set(checkins.map(c => c.day));
  p.line(x1, y, RIGHT, y, 0.5, 0.5);
  for (let d = 0; d < nDays; d++) {
    const t = start + d * DAY + 12 * HOUR;
    if (confirmed.has(dayKey(t))) p.line(x1 + d * colW + colW / 2, y, x1 + d * colW + colW / 2, y + 4, 1, 0.3);
  }
  const step = nDays <= 14 ? 2 : 7;
  for (let d = nDays - 1; d >= 0; d -= step) p.text(x1 + d * colW + colW / 2, y + 12, fmtShort(start + d * DAY + 12 * HOUR), { size: 7.5, color: GRAY, align: 'center' });
  // legend
  const ly = y + 24;
  let lx = X0;
  p.text(lx, ly, 'Symptoms:', { size: 7.5, color: GRAY }); lx += 40;
  for (const [sev, g] of [[1, 0.72], [2, 0.42], [3, 0.1]] as const) {
    p.rect(lx, ly - 6.5, 7, 7, { fill: g }); p.text(lx + 10, ly, SEVERITY[sev], { size: 7.5, color: GRAY }); lx += 52;
  }
  if (suspects.length) { p.circle(lx + 3, ly - 3, 3, TEAL); p.text(lx + 10, ly, 'ate a linked food', { size: 7.5, color: GRAY }); lx += 78; }
  p.line(lx + 3, ly - 6, lx + 3, ly - 1, 0.8, 0.35);
  p.text(lx + 9, ly, 'day confirmed fully logged', { size: 7.5, color: GRAY });
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
