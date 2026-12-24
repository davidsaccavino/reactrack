// The bundled vitamin and mineral file: per 100 g of each USDA food, in the
// same food ids as the main food file. Kept apart from it so food search
// doesn't wait for it; it loads only when the coverage view opens.

import { FILE_MICROS, type FileMicro } from './nutrients';

export const MICROS_FILE = 'foods/usda-micros-v1.json';

export interface MicroFile {
  v: 1;
  built: string;
  releases: string[];
  nutrients: string[];       // FILE_MICROS, as written
  units: string[];
  // [FoodData Central id, amounts per 100 g (null when unknown), bit k set when amount k is an estimate,
  //  how many USDA survey dishes use the food as an ingredient]
  foods: [number, (number | null)[], number, number?][];
}

/** One food's amounts per 100 g, and which of them are estimates. */
export interface FoodMicros {
  per100: Partial<Record<FileMicro, number>>;
  estimated: Set<FileMicro>;
  uses: number;              // USDA survey dishes that use it as an ingredient (an everyday food has many)
}

export type MicroTable = Map<string, FoodMicros>;

export function decodeMicros(file: MicroFile): MicroTable {
  if (!file || file.v !== 1 || !Array.isArray(file.foods)) throw new Error('Unknown micronutrient file');
  const idx = FILE_MICROS.map(k => file.nutrients.indexOf(k));
  const out: MicroTable = new Map();
  for (const [id, vals, est, uses] of file.foods) {
    const per100: FoodMicros['per100'] = {};
    const estimated = new Set<FileMicro>();
    FILE_MICROS.forEach((k, i) => {
      const j = idx[i];
      if (j < 0) return;
      const v = vals[j];
      if (typeof v !== 'number' || !Number.isFinite(v)) return;
      per100[k] = v;
      if (est & (1 << j)) estimated.add(k);
    });
    out.set(String(id), { per100, estimated, uses: uses ?? 0 });
  }
  return out;
}

let loading: Promise<MicroTable> | null = null;

/** Fetch the file once. Rejects when the build hasn't added it yet. */
export function loadMicros(base: string = import.meta.env?.BASE_URL ?? '/'): Promise<MicroTable> {
  if (!loading) {
    loading = fetch(`${base}${MICROS_FILE}`)
      .then(r => { if (!r.ok) throw new Error(`Vitamin and mineral list not found (${r.status})`); return r.json() as Promise<MicroFile>; })
      .then(decodeMicros)
      .catch(e => { loading = null; throw e; });
  }
  return loading;
}
