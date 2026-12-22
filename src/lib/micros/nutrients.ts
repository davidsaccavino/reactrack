// The vitamins, minerals and other nutrients ReacTrack tracks beyond calories
// and macros, where each comes from in USDA FoodData Central, and how they're
// grouped on screen. Pure data.

export type MicroUnit = 'mg' | 'µg' | 'g';

/** Nutrients kept in the bundled micronutrient file, in this order. */
export const FILE_MICROS = [
  'sodium', 'potassium', 'magnesium', 'calcium', 'phosphorus',
  'iron', 'zinc', 'copper', 'manganese', 'selenium', 'iodine',
  'vitA', 'retinol', 'vitC', 'vitD', 'vitE', 'vitK', 'k2',
  'thiamin', 'riboflavin', 'niacin', 'panto', 'b6', 'folate', 'b12', 'choline',
  'epaDha', 'ala',
] as const;
export type FileMicro = typeof FILE_MICROS[number];

/** Everything the coverage view knows about: the file's nutrients, plus fiber (from the main food file and labels) and chloride (from salt). */
export type MicroKey = FileMicro | 'fiber' | 'chloride';

export interface FdcSource {
  number: string;            // FDC nutrient number
  factor?: number;           // multiply FDC's amount by this (after unit conversion) when it's in another form
}

export interface MicroDef {
  key: MicroKey;
  label: string;             // everyday name
  unit: MicroUnit;           // unit stored and shown
  // FDC nutrient numbers in order of preference. Each is summed with the
  // others in its inner list (EPA + DHA); the first list with any value wins.
  fdc?: FdcSource[][];
  hidden?: boolean;          // used only for a check (retinol, for vitamin A's upper limit)
}

export const MICROS: Record<MicroKey, MicroDef> = {
  sodium: { key: 'sodium', label: 'Sodium', unit: 'mg', fdc: [[{ number: '307' }]] },
  potassium: { key: 'potassium', label: 'Potassium', unit: 'mg', fdc: [[{ number: '306' }]] },
  magnesium: { key: 'magnesium', label: 'Magnesium', unit: 'mg', fdc: [[{ number: '304' }]] },
  calcium: { key: 'calcium', label: 'Calcium', unit: 'mg', fdc: [[{ number: '301' }]] },
  chloride: { key: 'chloride', label: 'Chloride', unit: 'mg' },
  phosphorus: { key: 'phosphorus', label: 'Phosphorus', unit: 'mg', fdc: [[{ number: '305' }]] },
  iron: { key: 'iron', label: 'Iron', unit: 'mg', fdc: [[{ number: '303' }]] },
  zinc: { key: 'zinc', label: 'Zinc', unit: 'mg', fdc: [[{ number: '309' }]] },
  copper: { key: 'copper', label: 'Copper', unit: 'mg', fdc: [[{ number: '312' }]] },
  manganese: { key: 'manganese', label: 'Manganese', unit: 'mg', fdc: [[{ number: '315' }]] },
  selenium: { key: 'selenium', label: 'Selenium', unit: 'µg', fdc: [[{ number: '317' }]] },
  iodine: { key: 'iodine', label: 'Iodine', unit: 'µg', fdc: [[{ number: '314' }]] },
  vitA: { key: 'vitA', label: 'Vitamin A', unit: 'µg', fdc: [[{ number: '320' }]] },
  retinol: { key: 'retinol', label: 'Retinol (preformed vitamin A)', unit: 'µg', fdc: [[{ number: '319' }]], hidden: true },
  vitC: { key: 'vitC', label: 'Vitamin C', unit: 'mg', fdc: [[{ number: '401' }]] },
  // µg of D2 + D3; older records give it only in IU (40 IU = 1 µg)
  vitD: { key: 'vitD', label: 'Vitamin D', unit: 'µg', fdc: [[{ number: '328' }], [{ number: '324', factor: 1 / 40 }]] },
  vitE: { key: 'vitE', label: 'Vitamin E', unit: 'mg', fdc: [[{ number: '323' }]] },
  vitK: { key: 'vitK', label: 'Vitamin K', unit: 'µg', fdc: [[{ number: '430' }]] },
  k2: { key: 'k2', label: 'Vitamin K2 (MK-4)', unit: 'µg', fdc: [[{ number: '428' }]] },
  thiamin: { key: 'thiamin', label: 'Thiamin (B1)', unit: 'mg', fdc: [[{ number: '404' }]] },
  riboflavin: { key: 'riboflavin', label: 'Riboflavin (B2)', unit: 'mg', fdc: [[{ number: '405' }]] },
  niacin: { key: 'niacin', label: 'Niacin (B3)', unit: 'mg', fdc: [[{ number: '406' }]] },
  panto: { key: 'panto', label: 'Pantothenic acid (B5)', unit: 'mg', fdc: [[{ number: '410' }]] },
  b6: { key: 'b6', label: 'Vitamin B6', unit: 'mg', fdc: [[{ number: '415' }]] },
  // dietary folate equivalents; total folate when DFE isn't given
  folate: { key: 'folate', label: 'Folate', unit: 'µg', fdc: [[{ number: '435' }], [{ number: '417' }]] },
  b12: { key: 'b12', label: 'Vitamin B12', unit: 'µg', fdc: [[{ number: '418' }]] },
  choline: { key: 'choline', label: 'Choline', unit: 'mg', fdc: [[{ number: '421' }]] },
  // long-chain omega-3s from fish and seafood (FDC gives grams)
  epaDha: { key: 'epaDha', label: 'Omega-3 EPA + DHA', unit: 'mg', fdc: [[{ number: '629' }, { number: '621' }]] },
  // plant omega-3 (FDC gives grams); 619 is all 18:3, used when ALA itself isn't split out
  ala: { key: 'ala', label: 'Omega-3 ALA (plant)', unit: 'g', fdc: [[{ number: '851' }], [{ number: '619' }]] },
  fiber: { key: 'fiber', label: 'Fiber', unit: 'g' },
};

/**
 * How the coverage view is laid out, most important first. Electrolyte
 * balance and the nutrients many people run short of lead.
 */
export const SECTIONS: { id: string; title: string; keys: MicroKey[] }[] = [
  { id: 'electrolytes', title: 'Electrolyte balance', keys: ['sodium', 'potassium', 'magnesium', 'calcium', 'chloride'] },
  { id: 'often-missed', title: 'Often missed', keys: ['choline', 'fiber', 'vitD', 'epaDha', 'iodine', 'k2'] },
  { id: 'vitamins', title: 'Vitamins', keys: ['vitA', 'vitC', 'vitE', 'vitK', 'thiamin', 'riboflavin', 'niacin', 'panto', 'b6', 'folate', 'b12'] },
  { id: 'minerals', title: 'Minerals and trace minerals', keys: ['iron', 'zinc', 'copper', 'manganese', 'selenium', 'phosphorus', 'ala'] },
];

/**
 * Nutrients put first when deciding which gaps to suggest foods for: the
 * electrolytes, choline and the ones surveys most often find people short of.
 */
export const PRIORITY: ReadonlySet<MicroKey> = new Set<MicroKey>([
  'potassium', 'magnesium', 'calcium', 'choline', 'fiber', 'vitD', 'epaDha', 'iodine',
]);

/** Convert an amount between units. */
export function convertUnit(v: number, from: string, to: MicroUnit): number | null {
  const f = from.trim().toLowerCase().replace('mcg', 'µg').replace(/^ug$/, 'µg').replace('μg', 'µg');
  const scale: Record<string, number> = { g: 1e6, mg: 1e3, 'µg': 1 };
  if (!(f in scale)) return null;
  return v * scale[f] / scale[to];
}

/** "1,240 mg", "3.2 µg", "0.9 g", rounded to what's worth reading. */
export function fmtMicro(v: number, unit: MicroUnit): string {
  const a = Math.abs(v);
  const n = a >= 100 ? Math.round(v / 10) * 10 : a >= 10 ? Math.round(v) : a >= 1 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100;
  return `${n.toLocaleString()} ${unit}`;
}
