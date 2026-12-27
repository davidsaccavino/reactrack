// Words for meal patterns: what the engine found about a meal's size or
// make-up, said as a pattern in the person's logs, never as a diagnosis.

import type { Suspect } from '../types';
import { MEAL_KEYS, isMealKey, isPatternKey, LATE, LATE_LABEL } from './inference';
import { GROUP_LABEL } from './triggers';

const NUTRIENT_WORD: Record<string, string> = {
  [MEAL_KEYS.fat]: 'fat', [MEAL_KEYS.fiber]: 'fiber', [MEAL_KEYS.sugars]: 'sugar',
};

/** "Meals with about 40 g of fat or more", "Meals of about 900 kcal or more". */
export function patternPart(group: string, minGrams: number | undefined, hideCalories = false): string {
  if (group === LATE.key) return LATE_LABEL;
  if (!isMealKey(group)) return GROUP_LABEL[group] ?? group;
  const n = Math.round(minGrams ?? 0);
  if (group === MEAL_KEYS.kcal) return hideCalories || !n ? 'Larger meals than you usually have' : `Meals of about ${n} kcal or more`;
  const word = NUTRIENT_WORD[group] ?? group;
  return n ? `Meals with about ${n} g of ${word} or more` : `Meals with more ${word} than usual`;
}

/** The pattern's name: its parts joined, the meal pattern first. */
export function patternName(s: Suspect, hideCalories = false): string {
  const order = s.groups.map((_, i) => i).sort((a, b) => +isPatternKey(s.groups[b]) - +isPatternKey(s.groups[a]));
  return order.map((i, k) => {
    const part = patternPart(s.groups[i], s.minGrams[s.groups[i]], hideCalories);
    return k === 0 ? part : part.charAt(0).toLowerCase() + part.slice(1);
  }).join(', or ');
}
