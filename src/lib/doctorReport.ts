// A one-page summary for a doctor or allergist, built on the phone.
// Everything in it comes from the user's own logs and list; nothing is sent
// anywhere unless the user shares the file.
import type { CheckIn, EatEvent, GroupCheck, ModelState, ReactionEvent, SymptomClass } from '../types';
import { CLASS_LABEL, CLASS_OF, symptomDef } from '../types';
import { allergyName, type KnownAllergy } from './allergies';
import { dayKey } from './inference';
import { fmtGrams } from './format';
import { fmtTimes, pct, rateRatio, strengthOf, STRENGTH_LABEL, wilson } from './stats';
import { PdfPage, buildPdf, fitText, wrapText } from './pdf';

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
  const reactions = [...input.reactions].sort((a, b) => a.timestamp - b.timestamp);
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
    + `${reactions.length} symptoms, ${input.checkins.length} days the patient confirmed every symptom was logged.`);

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
    for (const s of model.suspects) {
      const ratio = rateRatio(s.nExposedFollowed, s.nExposed, s.nOtherFollowed, s.nOther);
      const a = wilson(s.nExposedFollowed, s.nExposed), b = wilson(s.nOtherFollowed, s.nOther);
      const sym = CLASS_LABEL[s.symptomClass];
      para(`${suspectTitle(s.labels, s.groups, s.minGrams)}: ${STRENGTH_LABEL[strengthOf(ratio, s.pValue)].toLowerCase()}, ${sym}`, { bold: true, gap: 0 });
      para(`${s.nExposedFollowed} of ${s.nExposed} meals with it were followed by ${sym} (${pct(a.est)}, 95% range ${pct(a.lo)}–${pct(a.hi)}), `
        + `against ${s.nOtherFollowed} of ${s.nOther} other meals (${pct(b.est)}, ${pct(b.lo)}–${pct(b.hi)}). `
        + `About ${fmtTimes(ratio.est)} times as often (95% range ${fmtTimes(ratio.lo)} to ${fmtTimes(ratio.hi)}). `
        + `Permutation p = ${s.pValue.toFixed(3)}, adjusted across all ingredient groups.`
        + (s.groups.length > 1 ? ' These were almost always eaten together, so the logs cannot separate them.' : ''),
      { indent: 10, gap: 4 });
    }
  }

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

  // ---- footer ----
  p.line(X0, 756, RIGHT, 756, 0.5, 0.75);
  for (const [i, line] of wrapText('Self-logged data. A "link" means symptoms followed meals with that food more often than chance would explain '
    + 'in this person\'s logs; it is a lead to test, not a diagnosis or an allergy test result. Ingredient amounts are estimates from product labels.', 7.5, W).entries()) {
    p.text(X0, 767 + i * 9.5, line, { size: 7.5, color: GRAY });
  }
  return buildPdf([p], 'Food and symptom summary');
}

// ---------- timeline ----------

const LABEL_W = 116;

function timelineRows(nDays: number, reactions: ReactionEvent[], now: number, model: ModelState) {
  const start = startOfDay(now) - (nDays - 1) * DAY;
  const classes = (['gi', 'skin', 'neuro', 'other'] as SymptomClass[])
    .filter(c => reactions.some(r => r.timestamp >= start && CLASS_OF[r.symptom] === c));
  return { start, classes, suspects: model.suspects.slice(0, 2) };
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
      if (CLASS_OF[r.symptom] !== c || r.timestamp < start) continue;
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
