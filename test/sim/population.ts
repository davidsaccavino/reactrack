// A simulated population for pooled priors: who has which trigger, which kind
// of symptom it gives, how long after eating, and from how much. Made up, but
// shaped like the reported picture (dairy, gluten and FODMAPs most common
// among intolerances; egg, nuts, fish and sesame giving skin symptoms fast;
// MSG, caffeine and sweeteners linked to headaches).
import type { SymptomKey } from '../../src/types';
import { BASE, CATALOG, mulberry, type Scenario } from './simulate';

export const GI_TRIGGERS: Record<string, number> = {
  milk: 20, gluten: 12, fructose: 10, polyols: 4, gos_legumes: 4, garlic: 3, onion: 3, soy: 4,
  corn: 2, tomato: 2, citrus: 2, oats: 1, seed_oils: 1, gums: 1, carrageenan: 0.3, coconut: 0.3,
};
export const SKIN_TRIGGERS: Record<string, number> = {
  egg: 8, peanut: 3, tree_nut: 0.3, fish: 0.3, sesame: 0.3, azo_dyes: 0.3, benzoates: 0.3,
};
export const NEURO_TRIGGERS: Record<string, number> = {
  msg: 6, caffeine: 5, artificial_sweeteners: 5, histamine: 5, cocoa: 1, nitrites: 0.3, phosphates: 0.3,
};
/** Triggers that are rare in this population, for the "unusual person" check. */
export const RARE = ['coconut', 'carrageenan', 'tree_nut', 'fish', 'sesame', 'azo_dyes', 'benzoates', 'nitrites', 'phosphates'];

const SYM: Record<'gi' | 'skin' | 'neuro', SymptomKey[]> = {
  gi: ['bloating', 'diarrhea', 'stomach_pain', 'gas'],
  skin: ['hives', 'itching'],
  neuro: ['headache', 'fatigue'],
};
const DELAY: Record<'gi' | 'skin' | 'neuro', [number, number]> = { gi: [1, 6], skin: [0.2, 1.5], neuro: [1, 8] };

function pick(r: () => number, w: Record<string, number>): string {
  const tot = Object.values(w).reduce((a, b) => a + b, 0);
  let u = r() * tot;
  for (const [k, v] of Object.entries(w)) { u -= v; if (u <= 0) return k; }
  return Object.keys(w)[0];
}
const classOf = (g: string): 'gi' | 'skin' | 'neuro' => (g in SKIN_TRIGGERS ? 'skin' : g in NEURO_TRIGGERS ? 'neuro' : 'gi');

export interface Person { s: Scenario; cls?: 'gi' | 'skin' | 'neuro'; delay?: [number, number] }

/**
 * Person k of the population. opts.trigger forces a trigger (unusual-person
 * check); opts.delay forces an onset range.
 */
export function person(k: number, days: number, opts: { trigger?: string | null; delay?: [number, number] } = {}): Person {
  const r = mulberry(k * 2654435761);
  const all = { ...GI_TRIGGERS, ...SKIN_TRIGGERS, ...NEURO_TRIGGERS };
  const trigger = opts.trigger === null ? undefined : opts.trigger ?? (r() < 0.25 ? undefined : pick(r, all));
  const cls = trigger ? classOf(trigger) : undefined;
  const grams = trigger ? CATALOG.map(m => m[trigger] ?? 0).filter(x => x > 0).sort((a, b) => a - b) : [];
  // the amount needed: one of the amounts in the catalog, lower half more likely
  const thresh = grams.length ? grams[Math.floor(r() * r() * grams.length)] : 1;
  const symList = cls ? SYM[cls] : SYM.gi;
  const reactSym = symList[Math.floor(r() * symList.length)];
  const base = cls ? DELAY[cls] : DELAY.gi;
  const f = Math.exp((r() - 0.5) * 0.6);
  const delay: [number, number] = opts.delay ?? [base[0] * f, base[1] * f];
  const bgSym = (['bloating', 'headache', 'itching', 'stomach_pain'] as SymptomKey[])[Math.floor(r() * 4)];
  return {
    cls, delay,
    s: {
      ...BASE, trigger, thresh, reactSym, bgSym, delayH: delay,
      pTrig: 0.3 + r() * 0.6, bgPerDay: 0.05 + r() * 0.3,
      mealsPerDay: 3 + Math.floor(r() * 3), days,
      checkinProb: r() < 0.5 ? 0.8 : 0,
    },
  };
}
