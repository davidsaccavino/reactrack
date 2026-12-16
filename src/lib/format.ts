/** Grams, rounded for display. */
export const fmtGrams = (g: number) =>
  g >= 10 ? `${Math.round(g)} g` : g >= 1 ? `${g.toFixed(1)} g` : g >= 0.05 ? `${g.toFixed(2)} g` : '<0.05 g';
