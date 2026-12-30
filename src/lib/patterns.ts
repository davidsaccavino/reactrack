// "Patterns worth discussing with your doctor": for each food the engine
// links to symptoms (the suspects list, which has already passed the
// family-wise chance check), what is worth asking the doctor about and any
// safety notes. It names no disease, condition, diagnostic test or diagnostic
// criteria: naming them would move the app from a wellness diary toward a
// medical device (US FDA general wellness guidance). The doctor decides what a
// pattern means and which tests, if any, fit.
import type { ModelState, ReactionEvent, Suspect, SymptomClass } from '../types';
import { classOf, isGutClass } from '../types';
import { dayKey } from './inference';

export interface Pattern {
  suspect: Suspect;
  ask: string[];          // what to ask the doctor about
  cautions: string[];
}

interface Info { ask: string[]; cautions?: string[] }

const TESTS = 'Whether any tests would help explain it, before changing what is eaten';
const ALLERGIST = 'Whether to see an allergist about this food';
const EMERGENCY = 'Swelling of the lips, tongue or throat, trouble breathing, or feeling faint after eating needs emergency care.';
const TRIAL = 'Whether a supervised trial without it, then adding it back, makes sense';
const CUT_BACK = 'Whether eating less of these foods for a while, then adding them back, with a dietitian makes sense';
const KEEP_EATING_GRAINS = 'Keep eating wheat, barley and rye until the doctor has looked at this: some tests need them in the diet, '
  + 'and cutting them out first can make a test come back falsely negative.';
const IGE_ALLERGENS = new Set(['egg', 'soy', 'peanut', 'tree_nut', 'sesame', 'fish', 'shellfish', 'mustard', 'celery', 'lupin']);
const SMALL_CARBS = new Set(['polyols', 'sorbitol', 'mannitol', 'fructans', 'gos_legumes', 'garlic', 'onion']);

function infoFor(group: string, c: SymptomClass): Info {
  const skin = c === 'skin';
  if (group === 'gluten') return {
    ask: [TESTS, ...(skin ? [ALLERGIST] : [])],
    cautions: [KEEP_EATING_GRAINS, ...(skin ? [EMERGENCY] : [])],
  };
  if (group === 'milk') return skin
    ? { ask: [ALLERGIST], cautions: [EMERGENCY] }
    : { ask: [TESTS, 'Whether a supervised trial of lactose-free dairy, then of no dairy, makes sense'] };
  if (IGE_ALLERGENS.has(group)) return skin
    ? { ask: [ALLERGIST], cautions: [EMERGENCY] }
    : { ask: [ALLERGIST] };
  if (group === 'lactose') return { ask: [TESTS, 'Whether a supervised trial of lactose-free dairy makes sense'] };
  if (group === 'fructose') return { ask: [TESTS, TRIAL] };
  if (group === 'leftover') return { ask: ['Whether eating food freshly cooked, or frozen soon after cooking, for a while makes sense'] };
  if (SMALL_CARBS.has(group)) return { ask: [CUT_BACK] };
  if (group === 'artificial_sweeteners') return { ask: [TRIAL] };
  if (group === 'histamine') return {
    ask: skin ? [ALLERGIST, TRIAL] : [TRIAL],
    cautions: skin ? [EMERGENCY] : [],
  };
  if (group === 'sulfites') return { ask: [ALLERGIST], cautions: skin ? [EMERGENCY] : [] };
  if (group === 'msg' && c === 'neuro') return {
    ask: ['Whether cutting back on MSG for a while, then adding it back, makes sense (controlled studies of MSG and headaches have mixed results)'],
  };
  return { ask: [TRIAL], cautions: skin ? [EMERGENCY] : [] };
}

/** One pattern per suspect. Suspects are only there once they beat the chance check. */
export function patternsToDiscuss(model: ModelState): Pattern[] {
  if (!model.ready) return [];
  return model.suspects.map(s => {
    const infos = s.groups.map(g => infoFor(g, s.symptomClass));
    const uniq = (xs: string[]) => [...new Set(xs)];
    return {
      suspect: s,
      ask: uniq(infos.flatMap(i => i.ask)),
      cautions: uniq(infos.flatMap(i => i.cautions ?? [])),
    };
  });
}

// ---------- recurring gut symptoms: day counts from the log ----------
// Plain counts of logged symptom days. The report names no condition or
// criteria set; the clinician decides what the counts mean.

export interface GutInputs {
  days: number;               // days covered, up to 90
  painDays: number;
  diarrheaDays: number;
  constipationDays: number;
  bloatingDays: number;
  gutDays: number;
}

const DAY = 86_400_000;

/** Counts over the last 3 months of the log, or null when gut symptoms don't recur. */
export function gutInputs(reactions: ReactionEvent[], now: number, firstLog: number): GutInputs | null {
  const start = Math.max(firstLog, now - 90 * DAY);
  const days = Math.max(1, Math.round((now - start) / DAY));
  const set = (pred: (r: ReactionEvent) => boolean) =>
    new Set(reactions.filter(r => r.timestamp >= start && r.timestamp <= now && pred(r)).map(r => dayKey(r.timestamp))).size;
  const gutDays = set(r => isGutClass(classOf(r.symptom)));
  // recurring: on at least 6 days, and on average once a fortnight or more
  if (gutDays < 6 || gutDays / days < 1 / 14) return null;
  return {
    days, gutDays,
    painDays: set(r => r.symptom === 'stomach_pain'),
    diarrheaDays: set(r => r.symptom === 'diarrhea'),
    constipationDays: set(r => r.symptom === 'constipation'),
    bloatingDays: set(r => r.symptom === 'bloating'),
  };
}

export const NOT_IN_LOGS = [
  'whether pain eases or worsens with bowel movements',
  'stool form (for example on the Bristol stool scale) and how often bowel movements happen',
  'how long the symptoms had been going on before the log started',
  'warning signs such as weight loss, blood in the stool, or symptoms that wake the patient at night',
];
/** What the clinician should ask about; stool form drops out once the patient logs bowel movements. */
export function notInLogs(stoolsLogged: boolean): string[] {
  return stoolsLogged ? NOT_IN_LOGS.filter((_, i) => i !== 1) : NOT_IN_LOGS;
}
