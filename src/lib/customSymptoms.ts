// Symptoms the person adds themselves, and their usual sleep times: kept in
// the meta table, read by the engine like the built-in symptoms.
//
// A symptom the person adds picks one of the four kinds the engine analyses
// (gut, skin, headache or tiredness, other) and how soon after eating it
// tends to start. It is then compared with the other symptoms of its kind,
// with that onset window, exactly like a built-in one.

import {
  ONSET_PRESETS, SYMPTOMS, SYMPTOM_CLASSES,
  type CustomSymptom, type CustomSymptomKey, type OnsetPreset, type SleepTimes, type SymptomClass,
} from '../types';

export const CUSTOM_SYMPTOMS_KEY = 'customSymptoms';
export const SLEEP_KEY = 'sleepTimes';
export const MAX_LABEL = 40;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

export function isCustomSymptom(x: unknown): x is CustomSymptom {
  return isObj(x) && typeof x.key === 'string' && /^custom:[a-z0-9-]{1,48}$/.test(x.key)
    && typeof x.label === 'string' && x.label.trim().length > 0 && x.label.length <= MAX_LABEL * 2
    && SYMPTOM_CLASSES.includes(x.kind as SymptomClass)
    && typeof x.onset === 'string' && x.onset in ONSET_PRESETS
    && (x.hidden === undefined || typeof x.hidden === 'boolean')
    && typeof x.createdAt === 'number' && Number.isFinite(x.createdAt);
}

/** A stored list, keeping only well-formed entries (one per key). */
export function parseCustomSymptoms(raw: unknown): CustomSymptom[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.filter(isCustomSymptom).filter(c => (seen.has(c.key) ? false : (seen.add(c.key), true)));
}

const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/**
 * A new symptom with the name the person typed. Returns null for an empty
 * name, or one that is already a symptom (built-in or theirs, hidden ones
 * included: un-hiding it is the way back).
 */
export function makeCustomSymptom(label: string, kind: SymptomClass, onset: OnsetPreset, existing: CustomSymptom[], now = Date.now()): CustomSymptom | null {
  const name = label.trim().replace(/\s+/g, ' ').slice(0, MAX_LABEL);
  if (!name) return null;
  const same = (a: string) => a.trim().toLowerCase() === name.toLowerCase();
  if (SYMPTOMS.some(s => same(s.label)) || existing.some(c => same(c.label))) return null;
  const base = slug(name) || 'symptom';
  let key = `custom:${base}` as CustomSymptomKey;
  for (let n = 2; existing.some(c => c.key === key); n++) key = `custom:${base}-${n}` as CustomSymptomKey;
  return { key, label: name, kind, onset, createdAt: now };
}

/** The person's own symptoms merged with another list (a backup): theirs win, new ones are added. */
export function mergeCustomSymptoms(mine: CustomSymptom[], other: CustomSymptom[]): CustomSymptom[] {
  return [...mine, ...other.filter(o => !mine.some(m => m.key === o.key))];
}

const isMinute = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < 1440;
export function parseSleepTimes(raw: unknown): SleepTimes | undefined {
  if (!isObj(raw) || !isMinute(raw.bed) || !isMinute(raw.wake) || raw.bed === raw.wake) return undefined;
  return { bed: raw.bed as number, wake: raw.wake as number };
}

/** "23:00" <-> minutes after midnight, for a time input. */
export const minutesToHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export function hhmmToMinutes(s: string): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return undefined;
  const h = +m[1], mi = +m[2];
  return h < 24 && mi < 60 ? h * 60 + mi : undefined;
}
