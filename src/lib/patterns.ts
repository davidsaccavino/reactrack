// "Patterns worth discussing with your doctor": for each food the engine
// links to symptoms (the suspects list, which has already passed the
// family-wise chance check), the conditions a clinician may consider and the
// tests worth asking about. Never a diagnosis, never ranked: the same food
// pattern fits several conditions that only testing can tell apart.
import type { ModelState, ReactionEvent, Suspect, SymptomClass } from '../types';
import { CLASS_OF } from '../types';
import { dayKey } from './inference';

export interface Pattern {
  suspect: Suspect;
  conditions: string[];   // alphabetical: listing order is not a ranking
  tests: string[];        // what to ask about
  cautions: string[];
}

interface Info { conditions: string[]; tests: string[]; cautions?: string[] }

const ALLERGIST = 'Allergist testing (skin prick or specific IgE blood test)';
const EMERGENCY = 'Swelling of the lips, tongue or throat, trouble breathing, or feeling faint after eating needs emergency care.';
const TRIAL = 'Whether a supervised trial without it, then adding it back, makes sense';
const FODMAP = 'Whether a low-FODMAP elimination and reintroduction with a dietitian makes sense';
const IGE_ALLERGENS = new Set(['egg', 'soy', 'peanut', 'tree_nut', 'sesame', 'fish', 'shellfish', 'mustard', 'celery', 'lupin']);
const FODMAPS = new Set(['fructans', 'gos_legumes', 'garlic', 'onion']);

function infoFor(group: string, c: SymptomClass): Info {
  const skin = c === 'skin';
  if (group === 'gluten') return {
    conditions: ['Celiac disease', 'Non-celiac gluten or wheat sensitivity', 'Fructan intolerance (wheat is high in fructans)',
      ...(skin ? ['Wheat allergy'] : [])],
    tests: ['Celiac blood test (tTG-IgA with total IgA)', ...(skin ? [ALLERGIST] : [])],
    cautions: ['Keep eating gluten until any celiac testing is done: cutting it out first can make the test come back falsely negative.'],
  };
  if (group === 'milk') return skin
    ? { conditions: ["Cow's milk allergy"], tests: [ALLERGIST], cautions: [EMERGENCY] }
    : { conditions: ['Lactose intolerance', "Cow's milk protein allergy"],
      tests: ['Hydrogen breath test for lactose', `${ALLERGIST}, if an allergy is a concern`] };
  if (IGE_ALLERGENS.has(group)) return skin
    ? { conditions: ['Food allergy (IgE-mediated)'], tests: [ALLERGIST], cautions: [EMERGENCY] }
    : { conditions: ['Food allergy', 'Food intolerance'], tests: [ALLERGIST] };
  if (group === 'fructose') return { conditions: ['Fructose malabsorption'], tests: ['Fructose breath test'] };
  if (group === 'polyols') return { conditions: ['Sugar alcohol (polyol) intolerance'], tests: [FODMAP] };
  if (FODMAPS.has(group)) return { conditions: ['FODMAP sensitivity'], tests: [FODMAP] };
  if (group === 'artificial_sweeteners') return { conditions: ['Sensitivity to artificial sweeteners'], tests: [TRIAL] };
  if (group === 'histamine') return {
    conditions: ['Histamine intolerance (debated, with no validated test)', ...(skin ? ['Food allergy'] : [])],
    tests: skin ? [ALLERGIST, TRIAL] : [TRIAL],
    cautions: skin ? [EMERGENCY] : [],
  };
  if (group === 'sulfites') return { conditions: ['Sulfite sensitivity'], tests: [ALLERGIST] };
  if (group === 'msg' && c === 'neuro') return {
    conditions: ['Food-triggered headache (controlled studies of MSG sensitivity are mixed)'],
    tests: ['Whether a headache or migraine assessment makes sense'],
  };
  return { conditions: ['Food intolerance or sensitivity'], tests: [TRIAL], cautions: skin ? [EMERGENCY] : [] };
}

/** One pattern per suspect. Suspects are only there once they beat the chance check. */
export function patternsToDiscuss(model: ModelState): Pattern[] {
  if (!model.ready) return [];
  return model.suspects.map(s => {
    const infos = s.groups.map(g => infoFor(g, s.symptomClass));
    const uniq = (xs: string[]) => [...new Set(xs)];
    return {
      suspect: s,
      conditions: uniq(infos.flatMap(i => i.conditions)).sort((a, b) => a.localeCompare(b)),
      tests: uniq(infos.flatMap(i => i.tests)),
      cautions: uniq(infos.flatMap(i => i.cautions ?? [])),
    };
  });
}

// ---------- recurring gut symptoms: the inputs a clinician uses for IBS (Rome IV) ----------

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
  const gutDays = set(r => CLASS_OF[r.symptom] === 'gi');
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
