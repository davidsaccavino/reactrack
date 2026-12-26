// Allergies and sensitivities the user already knows about (or suspects),
// and the scan-time check of a product against them.
//
// Two kinds, handled very differently:
// - diagnosed: a fixed warning. Never tested against logs, and the app never
//   suggests eating it to see what happens.
// - suspected ("I think so"): also flagged at scan time, and checked against
//   the user's logs, which can support it, find no sign of it, or point
//   somewhere else.
import type { Product } from '../types';
import { GROUP_LABEL, groupsForIngredient } from './triggers';
import { TRACE_STATEMENT, exposuresForPortion, parseIngredientText, traceGroups } from './off';

export type AllergyKind = 'diagnosed' | 'suspected';

export interface KnownAllergy {
  id: string;          // the group key, or "text:<words>" for a free-text entry
  group?: string;      // trigger group, when the entry maps to one
  text?: string;       // free-text entry that maps to no group (matched against label text)
  kind: AllergyKind;
}

export const ALLERGIES_KEY = 'knownAllergies';
export const ALLERGY_SETUP_KEY = 'allergySetupDone';

/** Friendlier names for the setup checklist than the analysis labels. */
const FRIENDLY: Record<string, string> = {
  milk: 'Milk / dairy (incl. lactose)',
  gluten: 'Gluten / wheat',
  tree_nut: 'Tree nuts',
  shellfish: 'Shellfish',
  fructose: 'Fructose',
  polyols: 'Sugar alcohols (sorbitol etc.)',
  fructans: 'Fructans (wheat, onion, garlic)',
  lactose: 'Lactose (milk sugar)',
  sorbitol: 'Sorbitol',
  mannitol: 'Mannitol',
  gos_legumes: 'Beans & legumes',
  histamine: 'Histamine (aged & fermented foods)',
  msg: 'MSG',
  artificial_sweeteners: 'Artificial sweeteners',
  azo_dyes: 'Artificial colors',
  capsaicin: 'Spicy food (chili)',
};

export const COMMON_ALLERGIES = [
  'peanut', 'tree_nut', 'milk', 'egg', 'gluten', 'soy', 'sesame', 'fish', 'shellfish', 'mustard', 'celery', 'sulfites',
];
export const COMMON_SENSITIVITIES = [
  'lactose', 'fructose', 'polyols', 'sorbitol', 'mannitol', 'fructans', 'gos_legumes', 'garlic', 'onion', 'histamine', 'caffeine', 'msg',
  'artificial_sweeteners', 'azo_dyes', 'corn', 'tomato', 'citrus', 'capsaicin', 'alcohol',
];

export const groupName = (g: string) => FRIENDLY[g] ?? GROUP_LABEL[g] ?? g;
export const allergyName = (a: KnownAllergy) => a.group ? groupName(a.group) : (a.text ?? '');
/** Short name for sentences ("dairy", "peanut"). */
export const allergyShort = (a: KnownAllergy) =>
  a.group ? (GROUP_LABEL[a.group] ?? a.group).replace(/\s*\(.*\)$/, '') : (a.text ?? '');

export function parseAllergies(v: unknown): KnownAllergy[] {
  if (!Array.isArray(v)) return [];
  const out: KnownAllergy[] = [];
  for (const x of v) {
    if (typeof x !== 'object' || x === null) continue;
    const r = x as Record<string, unknown>;
    const kind = r.kind === 'diagnosed' ? 'diagnosed' : r.kind === 'suspected' ? 'suspected' : null;
    if (!kind || typeof r.id !== 'string') continue;
    const group = typeof r.group === 'string' && GROUP_LABEL[r.group] ? r.group : undefined;
    const text = typeof r.text === 'string' && r.text.trim() ? r.text.trim().slice(0, 60) : undefined;
    if (!group && !text) continue;
    if (out.some(o => o.id === r.id)) continue;
    out.push({ id: r.id, kind, ...(group ? { group } : { text }) });
  }
  return out;
}

/**
 * Turn a typed entry into allergies: "lactose" -> Milk / dairy, "pistachios"
 * -> Tree nuts. Words that map to no group are kept as text and matched
 * against the label.
 */
/**
 * A typed word names one thing: "garlic" is garlic, not every fructan, and
 * "lactose" is lactose, not all dairy, even though the label patterns tag
 * the wider group too.
 */
function narrowTyped(text: string, groups: string[]): string[] {
  let out = groups;
  if (out.includes('garlic') || out.includes('onion')) out = out.filter(g => g !== 'fructans');
  if (out.includes('lactose') && /lactose|milk sugar/.test(text)) out = out.filter(g => g !== 'milk');
  if ((out.includes('sorbitol') || out.includes('mannitol')) && /sorbitol|mannitol|e42[01]/.test(text)) out = out.filter(g => g !== 'polyols');
  return out;
}

export function fromFreeText(input: string, kind: AllergyKind): KnownAllergy[] {
  const t = input.trim().replace(/\s+/g, ' ');
  if (!t) return [];
  const groups = narrowTyped(t.toLowerCase(), groupsForIngredient('', t.toLowerCase()));
  if (groups.length) return groups.map(g => ({ id: g, group: g, kind }));
  return [{ id: `text:${t.toLowerCase()}`, text: t, kind }];
}

/** Groups to check against the logs: the suspected ones only. */
export const suspectedGroups = (list: KnownAllergy[]) =>
  list.filter(a => a.kind === 'suspected' && a.group).map(a => a.group!);

// ---------- scan time ----------

export interface AllergyHit {
  allergy: KnownAllergy;
  how: 'contains' | 'may-contain';
  grams?: number;
}

export interface AllergyCheckResult {
  /** red: contains a diagnosed allergy; amber: may contain one, or contains/may contain a suspected one;
   * green: none of the listed ones found; gray: no ingredient list to check. */
  level: 'red' | 'amber' | 'green' | 'gray';
  hits: AllergyHit[];
  hasIngredientList: boolean;
}

const wordRe = (w: string) =>
  new RegExp(`\\b${w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/s$/, '')}`, 'i');

export function checkProductAllergies(product: Product, portionGrams: number, list: KnownAllergy[]): AllergyCheckResult {
  const hasIngredientList = product.ingredients.some(i => !i.id.startsWith('allergen:')) || !!product.ingredientsText;
  const exposures = exposuresForPortion(product, portionGrams);
  const traces = new Set(traceGroups(product));
  const label = product.ingredientsText ? parseIngredientText(product.ingredientsText) : null;
  // the label text without its "may contain" part, plus the parsed ingredients
  const ingText = [
    ...product.ingredients.map(i => i.text),
    ...(label ? label.declared : []),
    (product.ingredientsText ?? '').split(TRACE_STATEMENT)[0],
  ].join(', ');
  const hits: AllergyHit[] = [];
  for (const a of list) {
    if (a.group) {
      const inProduct = product.ingredients.some(i => i.groups.includes(a.group!));
      if (inProduct) hits.push({ allergy: a, how: 'contains', grams: exposures[a.group] });
      else if (traces.has(a.group)) hits.push({ allergy: a, how: 'may-contain' });
    } else if (a.text) {
      const re = wordRe(a.text);
      if (re.test(ingText)) hits.push({ allergy: a, how: 'contains' });
      else if ((label?.mayContain && re.test(label.mayContain)) || (product.traceTags ?? []).some(t => re.test(t.replace(/^[a-z]{2}:/, '').replace(/-/g, ' '))))
        hits.push({ allergy: a, how: 'may-contain' });
    }
  }
  // most serious first
  const rank = (h: AllergyHit) => (h.allergy.kind === 'diagnosed' ? 0 : 2) + (h.how === 'contains' ? 0 : 1);
  hits.sort((x, y) => rank(x) - rank(y));
  const level: AllergyCheckResult['level'] =
    hits.some(h => h.allergy.kind === 'diagnosed' && h.how === 'contains') ? 'red'
      : hits.length ? 'amber'
        : hasIngredientList ? 'green' : 'gray';
  return { level, hits, hasIngredientList };
}
