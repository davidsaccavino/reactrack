/** Grams, rounded for display. */
export const fmtGrams = (g: number) =>
  g >= 10 ? `${Math.round(g)} g` : g >= 1 ? `${g.toFixed(1)} g` : g >= 0.05 ? `${g.toFixed(2)} g` : '<0.05 g';

/** A per-100 g nutrition value, rounded for display: kcal whole, grams to
 * 0.1 g, and small amounts (salt, often) to 0.01 g. */
export function fmtNutrient(v: number, unit: 'kcal' | 'g'): string {
  if (!Number.isFinite(v)) return '';
  if (unit === 'kcal') return `${Math.round(v)} kcal`;
  if (v === 0) return '0 g';
  if (v < 0.01) return '<0.01 g';
  if (v < 1) return `${Number(v.toFixed(2))} g`;
  return `${Number(v.toFixed(1))} g`;
}

/** An estimated share of a product, rounded for display. */
export const fmtShare = (frac: number) => {
  const pct = frac * 100;
  return pct >= 10 ? `${Math.round(pct)}%` : pct >= 0.1 ? `${Number(pct.toFixed(1))}%` : pct > 0 ? '<0.1%' : '0%';
};
