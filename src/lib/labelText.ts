// Pull the ingredient list out of the text read from a photo of a label.
// The photo usually takes in more than the list (nutrition panel, storage
// advice, the maker's address), so keep the part from the "Ingredients"
// heading up to the next part of the label. The "Contains" and "May contain"
// statements stay in, since the allergen check reads them.

const START = /\b(ingredients?|ingr[ée]dients|ingredientes|ingredienti|zutaten|ingr\.)\s*[:;.\-]?\s*/i;
const STOP = [
  /\bnutrition(al)?\s+(facts|information|info|declaration)\b/i,
  /\bsupplement\s+facts\b/i,
  /\b(typical\s+)?values?\s+per\b/i,
  /\bper\s+100\s*(g|ml)\b/i,
  /\bserving\s+size\b/i,
  /\bservings?\s+per\b/i,
  /\ballergy\s+(advice|information)\b/i,
  /\bstore\s+(in|at|below)\b/i,
  /\bkeep\s+(refrigerated|frozen|in\s+a)\b/i,
  /\brefrigerate\s+after\b/i,
  /\bonce\s+opened\b/i,
  /\b(best\s+before|best\s+by|use\s+by|exp(iry)?\.?\s+date)\b/i,
  /\b(distributed|manufactured|packed|produced|made)\s+(by|for)\b/i,
  /\bnet\s+(wt|weight|contents)\b/i,
  /\bdirections\b/i,
  /\bpreparation\b/i,
  /\bwww\.|\.com\b/i,
];

export interface LabelText {
  /** The ingredient list, or all of the text when no "Ingredients" heading was found. */
  text: string;
  /** Whether an "Ingredients" heading was found. */
  found: boolean;
}

/** Join the lines of a text block, mending words broken across lines with a hyphen. */
function joinLines(s: string): string {
  return s
    .replace(/(\p{Ll})-[ \t]*\n\s*(\p{Ll})/gu, '$1$2')
    .replace(/(\p{Lu})-[ \t]*\n\s*(\p{Lu})/gu, '$1$2')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s+([,.;:)\]])/g, '$1')
    .replace(/([([])\s+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function extractIngredients(raw: string): LabelText {
  const text = raw.replace(/\r/g, '').trim();
  const m = START.exec(text);
  if (!m) return { text: joinLines(text), found: false };
  let body = text.slice(m.index + m[0].length);
  let end = body.length;
  for (const re of STOP) {
    const s = re.exec(body);
    if (s && s.index < end) end = s.index;
  }
  body = body.slice(0, end);
  // a list ends with a full stop; what follows on a new line is something else,
  // unless it is the allergen statement
  const stop = /\.\s*\n(?!\s*(contains|may\s+contain|allergens?|produced\s+in\s+a|made\s+in\s+a|processed\s+in|manufactured\s+in\s+a))/i.exec(body);
  if (stop) body = body.slice(0, stop.index + 1);
  const out = joinLines(body).replace(/^[,;:.\s]+/, '');
  return out ? { text: out, found: true } : { text: joinLines(text), found: false };
}
