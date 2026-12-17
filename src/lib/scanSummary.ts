import type { RiskAssessment } from '../types';
import { allergyShort, type AllergyCheckResult } from './allergies';
import { fmtGrams } from './format';

/** One banner at the top of a scan result that reflects the worst finding:
 *  red    = contains an allergy a doctor diagnosed (always the strongest),
 *  amber  = may contain a diagnosed allergy, has a suspected one, or has a food your logs link to symptoms,
 *  green  = none of the listed allergies and no log-linked food,
 *  gray   = no ingredient list to check, and nothing else found. */
export interface ScanSummary {
  level: 'red' | 'amber' | 'green' | 'gray';
  title: string;
  body?: string;
  lines: string[];
  /** the product has no full ingredient list, so other allergens can't be ruled out */
  noList: boolean;
}

export function scanSummary(check: AllergyCheckResult | null, risk: RiskAssessment | null): ScanSummary | null {
  const linked = risk?.status === 'ok' && (risk.verdict === 'high' || risk.verdict === 'caution');
  const logMatches = linked ? risk.matches : [];
  const noList = check ? !check.hasIngredientList : false;

  const lines: string[] = [];
  for (const h of check?.hits ?? []) {
    const amount = h.how === 'contains' && h.grams != null && h.grams >= 0.05 ? ` (about ${fmtGrams(h.grams)})` : '';
    const alsoLogs = h.how === 'contains' && logMatches.some(m => m.group === h.allergy.group);
    lines.push(`${h.how === 'contains' ? 'Contains' : 'May contain traces of'} ${allergyShort(h.allergy).toLowerCase()}${amount}`
      + ` · ${h.allergy.kind === 'diagnosed' ? 'your diagnosed allergy' : 'you think this bothers you'}`
      + (alsoLogs ? ', and your logs link it to your symptoms' : ''));
  }
  const covered = new Set((check?.hits ?? []).filter(h => h.how === 'contains').map(h => h.allergy.group));
  for (const m of logMatches) {
    if (covered.has(m.group)) continue;
    lines.push(`Contains ${m.label.toLowerCase()} (about ${fmtGrams(m.grams)}) · linked to your symptoms in your logs`);
  }

  if (check?.level === 'red') {
    const diagnosed = check.hits.filter(h => h.allergy.kind === 'diagnosed' && h.how === 'contains');
    return { level: 'red', title: `Contains ${diagnosed.map(h => allergyShort(h.allergy).toLowerCase()).join(', ')}`, lines, noList };
  }
  if (check && check.level === 'amber') {
    const first = check.hits[0];
    const title = first.how === 'contains'
      ? `Contains ${allergyShort(first.allergy).toLowerCase()}`
      : `May contain ${allergyShort(first.allergy).toLowerCase()}`;
    return { level: 'amber', title, lines, noList };
  }
  if (logMatches.length) {
    const title = risk!.verdict === 'high'
      ? 'Contains a food linked to your symptoms'
      : 'Has some of a food linked to your symptoms';
    return {
      level: 'amber', title, lines, noList,
      body: check?.level === 'green' ? 'None of your listed allergies were found.' : undefined,
    };
  }
  if (!check) return null;
  if (check.level === 'gray') {
    return {
      level: 'gray', title: "Can't check this product", lines, noList: true,
      body: "It has no ingredient list in Open Food Facts, so ReacTrack can't tell whether it has your allergies. Read the label yourself.",
    };
  }
  const noLinks = risk?.status === 'ok' && risk.headline === 'None of your suspected triggers';
  return {
    level: 'green', title: 'None of your listed allergies found', lines, noList,
    body: 'Based on its ingredient list and allergen info.'
      + (noLinks ? ' It also has none of the foods your logs link to your symptoms.' : ''),
  };
}
