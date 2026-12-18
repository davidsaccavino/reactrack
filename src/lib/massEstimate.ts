// Ingredient mass-fraction estimation.
//
// Labels list ingredients in descending order by weight (US FDA 21 CFR
// 101.4; EU Reg. 1169/2011). That ordering plus "anchor" ingredients that
// appear in roughly standard amounts (salt, leavening, preservatives —
// the "cipher crib") constrains the mass distribution.
//
// Strategy:
//  1. If OFF supplies percent_estimate (it runs its own order-constrained
//     estimator, seeded by any explicit percentages on the label), use it.
//  2. Otherwise: assign anchors their typical fractions, distribute the
//     remaining mass over non-anchors with a Zipf-like decay over rank,
//     then project onto the monotonic (non-increasing) constraint implied
//     by label order, and renormalize.
import { normalizeAdditiveNumbers } from './triggers';

interface AnchorRule {
  pattern: RegExp;
  typical: number; // typical mass fraction
  max: number;     // regulatory / practical cap
  early?: boolean; // can never be a major component, so trust it from rank 2 on
}

const ANCHORS: AnchorRule[] = [
  { pattern: /\b(salt|sodium chloride)\b/i,                         typical: 0.012, max: 0.03 },
  { pattern: /\b(baking (soda|powder)|sodium bicarbonate|raising agent|leavening)\b/i, typical: 0.015, max: 0.03 },
  { pattern: /\byeast\b/i,                                          typical: 0.01,  max: 0.03 },
  { pattern: /\b(preservative|benzoate|sorbate|propionate|nitrite|nitrate|sulfite|sulphite|bha|bht|tbhq)\b/i, typical: 0.001, max: 0.003 },
  { pattern: /\b(natural|artificial)? ?flavou?r(ing)?s?\b/i,        typical: 0.003, max: 0.01 },
  { pattern: /\b(colou?r|tartrazine|allura|carmine|annatto|caramel colou?r)\b/i, typical: 0.001, max: 0.005 },
  { pattern: /\b(xanthan|guar|gellan|carrageenan|locust bean|gum)\b/i, typical: 0.004, max: 0.01 },
  { pattern: /\b(lecithin|emulsifier|mono.?glyceride|polysorbate)\b/i, typical: 0.004, max: 0.01 },
  { pattern: /\b(citric acid|ascorbic acid|malic acid|acidity regulator)\b/i, typical: 0.003, max: 0.01 },
  { pattern: /\b(vitamin|niacin|riboflavin|thiamin|folic|ferrous|reduced iron|zinc oxide)\b/i, typical: 0.0005, max: 0.002, early: true },
  { pattern: /\b(spices?|black pepper|turmeric|oregano|basil|cumin)\b/i, typical: 0.008, max: 0.02 },
  { pattern: /\bsweetener|aspartame|sucralose|acesulfame|saccharin|cyclamate|\be95[0-5]\b|\be96[129]\b/i, typical: 0.0005, max: 0.002, early: true },
  // any other additive given only by its number (not E14xx modified starches, which can be a main ingredient)
  { pattern: /\be\d{3}\b/i,                                          typical: 0.002, max: 0.01, early: true },
];

const anchorFor = (text: string): AnchorRule | undefined => {
  const t = normalizeAdditiveNumbers(text);
  return ANCHORS.find(a => a.pattern.test(t));
};

/**
 * Estimate mass fractions for an ordered ingredient list.
 * @param items ordered ingredient display texts (rank order as printed)
 * @param offPercents parallel array of OFF percent_estimate values (0-100) or undefined
 * @returns fractions summing to ~1, plus which source was used per item
 */
export function estimateMassFractions(
  items: string[],
  offPercents?: (number | undefined)[]
): { fracs: number[]; sources: ('off' | 'rank-model')[] } {
  const n = items.length;
  if (n === 0) return { fracs: [], sources: [] };

  // 1) Prefer OFF estimates when they cover the list sensibly.
  if (offPercents && offPercents.filter(p => p != null && p > 0).length >= Math.ceil(n * 0.6)) {
    const raw = offPercents.map(p => (p != null && p > 0 ? p / 100 : 0));
    // fill gaps with a small value below the smallest known neighbor
    const minKnown = Math.min(...raw.filter(v => v > 0));
    const filled = raw.map(v => (v > 0 ? v : Math.max(minKnown * 0.5, 1e-4)));
    const sum = filled.reduce((a, b) => a + b, 0);
    return {
      fracs: filled.map(v => v / sum),
      sources: raw.map(v => (v > 0 ? 'off' : 'rank-model')),
    };
  }

  // 2) Rank model with anchor cribs.
  const fracs = new Array<number>(n).fill(0);
  const isAnchor = new Array<boolean>(n).fill(false);
  let anchorMass = 0;
  items.forEach((t, i) => {
    const a = anchorFor(t);
    // an anchor match only makes sense in the back half of the list —
    // "salt" as ingredient #1 of 12 is genuinely a major component (unlikely
    // but respect the ordering rule rather than the crib)
    if (a && i >= Math.min(a.early ? 1 : 2, n - 1)) {
      fracs[i] = a.typical;
      isAnchor[i] = true;
      anchorMass += a.typical;
    }
  });

  // Distribute remaining mass across non-anchors with Zipf-like decay.
  const remaining = Math.max(1 - anchorMass, 0.2);
  const nonAnchorIdx = items.map((_, i) => i).filter(i => !isAnchor[i]);
  const alpha = 1.15; // decay exponent; steeper for long lists
  const weights = nonAnchorIdx.map((_, j) => 1 / Math.pow(j + 1, alpha));
  const wSum = weights.reduce((a, b) => a + b, 0);
  nonAnchorIdx.forEach((i, j) => { fracs[i] = (remaining * weights[j]) / wSum; });

  // Project onto the label-order constraint: each fraction <= previous.
  for (let i = 1; i < n; i++) {
    if (fracs[i] > fracs[i - 1]) fracs[i] = fracs[i - 1];
  }
  // Renormalize to sum 1.
  const total = fracs.reduce((a, b) => a + b, 0);
  for (let i = 0; i < n; i++) fracs[i] = fracs[i] / total;

  return { fracs, sources: items.map(() => 'rank-model') };
}
