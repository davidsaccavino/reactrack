// Bowel movements: stool form in plain words, and how the engine reads them.
//
// For gut trouble the stool itself is often the main thing that changes, so a
// hard or loose stool counts as a gut symptom (constipation or diarrhea) at
// the time it was logged. A typical one (types 3 to 5) counts as nothing:
// it is neither a symptom nor proof of a symptom-free day, which the evening
// check-in already says.
//
// Two things keep one episode from counting several times:
// - loose (or hard) stools within CLUSTER_HOURS of each other count once,
//   at the first, with the strongest severity among them;
// - a stool already covered by a symptom the person logged themselves (the
//   same symptom within CLUSTER_HOURS) adds nothing.
import type { BowelEvent, ReactionEvent, StoolForm, SymptomKey } from '../types';

export const CLUSTER_HOURS = 3;
const HOUR = 3_600_000;

export const STOOL_FORMS: { form: StoolForm; label: string; hint: string }[] = [
  { form: 1, label: 'Separate hard lumps', hint: 'hard' },
  { form: 2, label: 'Lumpy, sausage-shaped', hint: 'hard' },
  { form: 3, label: 'Sausage with cracks', hint: 'typical' },
  { form: 4, label: 'Smooth and soft', hint: 'typical' },
  { form: 5, label: 'Soft blobs, clear edges', hint: 'typical' },
  { form: 6, label: 'Mushy, ragged edges', hint: 'loose' },
  { form: 7, label: 'Watery, no solid pieces', hint: 'loose' },
];

export const stoolLabel = (f: StoolForm) => STOOL_FORMS[f - 1]?.label ?? `Type ${f}`;

/** The symptom a stool form stands for, if any. */
export function stoolSymptom(form: number): SymptomKey | null {
  if (form <= 2) return 'constipation';
  if (form >= 6) return 'diarrhea';
  return null;
}

/** How strong: the extreme types and a rush count for more. */
export function stoolSeverity(b: Pick<BowelEvent, 'form' | 'urgent'>): 1 | 2 | 3 {
  const base = b.form === 1 || b.form === 7 ? 2 : 1;
  return Math.min(3, base + (b.urgent ? 1 : 0)) as 1 | 2 | 3;
}

/**
 * The symptoms the engine adds for hard and loose stools, beside the ones the
 * person logged. Never stored.
 */
export function stoolReactions(bowels: BowelEvent[], logged: ReactionEvent[]): ReactionEvent[] {
  const out: ReactionEvent[] = [];
  const sorted = [...bowels].filter(b => Number.isFinite(b.timestamp)).sort((a, b) => a.timestamp - b.timestamp);
  const covered = (symptom: SymptomKey, t: number) =>
    logged.some(r => r.symptom === symptom && Math.abs(r.timestamp - t) <= CLUSTER_HOURS * HOUR);
  let last: ReactionEvent | undefined;
  let lastStool = -Infinity;
  for (const b of sorted) {
    const symptom = stoolSymptom(b.form);
    if (!symptom) continue;
    const severity = stoolSeverity(b);
    if (last && last.symptom === symptom && b.timestamp - lastStool <= CLUSTER_HOURS * HOUR) {
      // same episode: keep the first time, the strongest severity
      if (severity > last.severity) last.severity = severity;
      lastStool = b.timestamp;
      continue;
    }
    lastStool = b.timestamp;
    if (covered(symptom, b.timestamp)) { last = { timestamp: b.timestamp, symptom, severity }; continue; }
    last = { timestamp: b.timestamp, symptom, severity, notes: 'from a bowel movement' };
    out.push(last);
  }
  return out;
}

/** Everything the engine reads as a symptom: logged ones plus hard and loose stools. */
export function engineReactions(logged: ReactionEvent[], bowels: BowelEvent[]): ReactionEvent[] {
  const extra = stoolReactions(bowels, logged);
  return extra.length ? [...logged, ...extra] : logged;
}

/** A week's stools by kind, for a summary line. */
export function stoolCounts(bowels: BowelEvent[], from: number, to: number) {
  const inRange = bowels.filter(b => b.timestamp >= from && b.timestamp < to);
  return {
    total: inRange.length,
    hard: inRange.filter(b => b.form <= 2).length,
    typical: inRange.filter(b => b.form >= 3 && b.form <= 5).length,
    loose: inRange.filter(b => b.form >= 6).length,
    urgent: inRange.filter(b => b.urgent).length,
  };
}

export const isStoolForm = (x: unknown): x is StoolForm =>
  typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 7;

export function isBowelEvent(x: unknown): x is BowelEvent {
  if (typeof x !== 'object' || x === null) return false;
  const b = x as Record<string, unknown>;
  return typeof b.timestamp === 'number' && Number.isFinite(b.timestamp) && isStoolForm(b.form)
    && (b.urgent === undefined || typeof b.urgent === 'boolean')
    && (b.notes === undefined || typeof b.notes === 'string');
}
