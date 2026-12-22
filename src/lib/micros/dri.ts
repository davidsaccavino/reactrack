// Reference intakes from the U.S. National Academies' Dietary Reference
// Intakes (DRIs): the RDA where there is one, else the Adequate Intake (AI),
// and the Tolerable Upper Intake Level (UL) where it applies to food. Sodium
// uses the 2019 AI and its Chronic Disease Risk Reduction intake (2,300 mg)
// as the limit. EPA + DHA has no DRI; it uses the common guidance of about
// 250 mg a day (roughly two servings of fish a week).
//
// These are amounts for healthy people, by age and sex. Pregnancy and
// breastfeeding change many of them; the app doesn't ask about either, so it
// says to check with a doctor or dietitian instead.

import type { MicroKey } from './nutrients';
import type { Sex } from '../energy';

export type Band = '14-18' | '19-30' | '31-50' | '51-70' | '71+';
export const BANDS: Band[] = ['14-18', '19-30', '31-50', '51-70', '71+'];

export function bandFor(age: number): Band {
  if (age <= 18) return '14-18';
  if (age <= 30) return '19-30';
  if (age <= 50) return '31-50';
  if (age <= 70) return '51-70';
  return '71+';
}

/** A value per band: one number for all, or [14-18, 19-30, 31-50, 51-70, 71+]. */
type ByBand = number | [number, number, number, number, number];
interface Row { m: ByBand; f: ByBand; kind: 'rda' | 'ai' | 'guide'; ul?: ByBand; limitKind?: 'ul' | 'cdrr' }

const B = (a: number, b: number, c: number, d: number, e: number): ByBand => [a, b, c, d, e];

// ULs left out on purpose: vitamin E, niacin, folate and magnesium (theirs
// count only supplements and added forms, not food), and chloride (worked out
// from sodium here, so it would only repeat sodium's).
const TABLE: Partial<Record<MicroKey, Row>> = {
  sodium: { m: 1500, f: 1500, kind: 'ai', ul: 2300, limitKind: 'cdrr' },
  potassium: { m: B(3000, 3400, 3400, 3400, 3400), f: B(2300, 2600, 2600, 2600, 2600), kind: 'ai' },
  magnesium: { m: B(410, 400, 420, 420, 420), f: B(360, 310, 320, 320, 320), kind: 'rda' },
  calcium: { m: B(1300, 1000, 1000, 1000, 1200), f: B(1300, 1000, 1000, 1200, 1200), kind: 'rda', ul: B(3000, 2500, 2500, 2000, 2000) },
  chloride: { m: B(2300, 2300, 2300, 2000, 1800), f: B(2300, 2300, 2300, 2000, 1800), kind: 'ai' },
  phosphorus: { m: B(1250, 700, 700, 700, 700), f: B(1250, 700, 700, 700, 700), kind: 'rda', ul: B(4000, 4000, 4000, 4000, 3000) },
  iron: { m: B(11, 8, 8, 8, 8), f: B(15, 18, 18, 8, 8), kind: 'rda', ul: 45 },
  zinc: { m: 11, f: B(9, 8, 8, 8, 8), kind: 'rda', ul: B(34, 40, 40, 40, 40) },
  copper: { m: B(0.89, 0.9, 0.9, 0.9, 0.9), f: B(0.89, 0.9, 0.9, 0.9, 0.9), kind: 'rda', ul: B(8, 10, 10, 10, 10) },
  manganese: { m: B(2.2, 2.3, 2.3, 2.3, 2.3), f: B(1.6, 1.8, 1.8, 1.8, 1.8), kind: 'ai', ul: B(9, 11, 11, 11, 11) },
  selenium: { m: 55, f: 55, kind: 'rda', ul: 400 },
  iodine: { m: 150, f: 150, kind: 'rda', ul: B(900, 1100, 1100, 1100, 1100) },
  vitA: { m: 900, f: 700, kind: 'rda' },
  // vitamin A's UL is for preformed vitamin A (retinol) only, checked under its own key
  retinol: { m: 0, f: 0, kind: 'rda', ul: B(2800, 3000, 3000, 3000, 3000) },
  vitC: { m: B(75, 90, 90, 90, 90), f: B(65, 75, 75, 75, 75), kind: 'rda', ul: B(1800, 2000, 2000, 2000, 2000) },
  vitD: { m: B(15, 15, 15, 15, 20), f: B(15, 15, 15, 15, 20), kind: 'rda', ul: 100 },
  vitE: { m: 15, f: 15, kind: 'rda' },
  vitK: { m: B(75, 120, 120, 120, 120), f: B(75, 90, 90, 90, 90), kind: 'ai' },
  thiamin: { m: 1.2, f: B(1.0, 1.1, 1.1, 1.1, 1.1), kind: 'rda' },
  riboflavin: { m: 1.3, f: B(1.0, 1.1, 1.1, 1.1, 1.1), kind: 'rda' },
  niacin: { m: 16, f: 14, kind: 'rda' },
  panto: { m: 5, f: 5, kind: 'ai' },
  b6: { m: B(1.3, 1.3, 1.3, 1.7, 1.7), f: B(1.2, 1.3, 1.3, 1.5, 1.5), kind: 'rda', ul: B(80, 100, 100, 100, 100) },
  folate: { m: 400, f: 400, kind: 'rda' },
  b12: { m: 2.4, f: 2.4, kind: 'rda' },
  choline: { m: 550, f: B(400, 425, 425, 425, 425), kind: 'ai', ul: B(3000, 3500, 3500, 3500, 3500) },
  fiber: { m: B(38, 38, 38, 30, 30), f: B(26, 25, 25, 21, 21), kind: 'ai' },
  ala: { m: 1.6, f: 1.1, kind: 'ai' },
  epaDha: { m: 250, f: 250, kind: 'guide' },
};

export interface Reference {
  target?: number;           // RDA, AI or guidance amount a day
  kind?: 'rda' | 'ai' | 'guide';
  limit?: number;            // UL (or sodium's 2,300 mg)
  limitKind?: 'ul' | 'cdrr';
}

/** Whose reference intakes to use. `sex` or `age` missing means not set yet. */
export interface DriProfile { sex?: Sex; age?: number }

const pick = (v: ByBand, band: Band) => (typeof v === 'number' ? v : v[BANDS.indexOf(band)]);

/**
 * The reference intake for one nutrient. Without a sex, it's the middle of the
 * male and female values; without an age, the 31 to 50 band.
 */
export function referenceFor(key: MicroKey, p: DriProfile): Reference {
  const row = TABLE[key];
  if (!row) return {};
  const band = p.age !== undefined ? bandFor(p.age) : '31-50';
  const m = pick(row.m, band), f = pick(row.f, band);
  const target = p.sex === 'male' ? m : p.sex === 'female' ? f : (m + f) / 2;
  return {
    ...(target > 0 ? { target, kind: row.kind } : {}),
    ...(row.ul !== undefined ? { limit: pick(row.ul, band), limitKind: row.limitKind ?? 'ul' } : {}),
  };
}

/** Age this year from a birth year. */
export const ageFrom = (birthYear: number, now: number) => new Date(now).getFullYear() - birthYear;
