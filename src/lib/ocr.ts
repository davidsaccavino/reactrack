// OCR fallback: photograph the ingredient label → Tesseract.js → cleaned
// ingredient text for productFromManualEntry. Tesseract (~2 MB wasm + eng
// traineddata) is dynamically imported so scanning stays light; it only
// loads when the user actually taps "Photograph label".

export interface ParsedLabel {
  /** Cleaned, comma-separated ingredient list (label order). */
  ingredients: string;
  /** Allergens from a "Contains: …" statement, lowercase. */
  contains: string[];
}

// Section headers that end the ingredient list on real labels.
const SECTION_END = new RegExp(
  String.raw`\b(?:may\s+contain|allergy\s+advice|allergen|nutrition|dist(?:ributed)?\b|manufactured|produced\s+(?:by|in)|packed\s+(?:by|for)|best\s+before|use\s+by|store\s+in|keep\s+(?:refrigerated|frozen|cool)|net\s+w(?:t|eight)|serving\s+size|www\.|calories)`,
  'i'
);

const CONTAINS_RE = /\bcontains\s*:?\s+([^.]*)/i;

/** Extract and clean the ingredient list from raw label OCR text.
 * Pure and synchronous so it's unit-testable without running OCR. */
export function parseLabelText(raw: string): ParsedLabel {
  let text = raw
    .replace(/(\w)-\s*\n\s*(\w)/g, '$1$2') // de-hyphenate wrapped words
    .replace(/\s*\n\s*/g, ' ')
    // OCR bar-misreads: between capitals it's an I (M|LK → MILK),
    // otherwise an l (f|our → flour).
    .replace(/([A-Z])[|¦!]([A-Z])/g, '$1I$2')
    .replace(/[|¦!]/g, 'l')
    .replace(/[^\w\s,;.:()%&'/*-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Cut to the text after an "INGREDIENTS" header, if present.
  const start = /\bingred[il]ents?\s*[:;.]?\s*/i.exec(text);
  if (start) text = text.slice(start.index + start[0].length);

  // "contains 2% or less of:" / "contains less than 2% of:" are ingredient
  // separators, not allergen statements — neutralize before matching.
  text = text.replace(/\bcontains\s+(?:less\s+than\s+)?\d+\s*%\s*or\s+less\s+of\s*:?\s*/gi, ', ')
    .replace(/\bcontains\s+less\s+than\s+\d+\s*%\s*of\s*:?\s*/gi, ', ');

  // A "Contains: milk, soy." allergen statement — capture, then drop it and
  // everything after any other non-ingredient section.
  const containsMatch = CONTAINS_RE.exec(text);
  const contains = containsMatch
    ? containsMatch[1].split(/[,;]|\band\b/i).map(s => s.trim().toLowerCase()).filter(s => s && s.length < 30)
    : [];
  if (containsMatch) text = text.slice(0, containsMatch.index);

  const end = SECTION_END.exec(text);
  if (end) text = text.slice(0, end.index);

  // Some labels separate ingredients with periods instead of commas.
  const periods = (text.match(/\./g) ?? []).length;
  const commas = (text.match(/,/g) ?? []).length;
  if (periods >= 2 && periods > commas) text = text.replace(/\./g, ',');

  let ingredients = text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*(?:,\s*)+/g, ', ')
    .replace(/[,;.\s]+$/g, '')
    .replace(/^[,;.\s]+/g, '')
    .trim();

  // Fold declared allergens back in (they carry trigger signal even at
  // trace mass — appended last, so the rank model assigns them little).
  for (const c of contains) {
    if (c && !ingredients.includes(c)) {
      ingredients = ingredients ? `${ingredients}, ${c}` : c;
    }
  }
  return { ingredients, contains };
}

/** Downscale a photo so OCR is fast; label text survives 1600px fine. */
async function preprocess(image: Blob): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(image);
    const maxDim = Math.max(bmp.width, bmp.height);
    if (maxDim <= 1600) { bmp.close(); return image; }
    const scale = 1600 / maxDim;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) { bmp.close(); return image; }
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    return await new Promise<Blob>((resolve) =>
      canvas.toBlob(b => resolve(b ?? image), 'image/jpeg', 0.92));
  } catch {
    return image; // OCR the original if bitmap/canvas isn't available
  }
}

/** Run OCR on a label photo; returns the raw recognized text. */
export async function ocrLabel(
  image: Blob,
  onProgress?: (fraction: number) => void
): Promise<string> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng', undefined, {
    logger: m => {
      if (m.status === 'recognizing text' && onProgress) onProgress(m.progress);
    },
  });
  try {
    const input = await preprocess(image);
    const { data } = await worker.recognize(input);
    return data.text;
  } finally {
    await worker.terminate();
  }
}
