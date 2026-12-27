import Dexie, { type EntityTable } from 'dexie';
import type { Product, EatEvent, ReactionEvent, CheckIn, Recipe, BowelEvent, CustomSymptom, SleepTimes } from './types';
import { setCustomSymptoms } from './types';
import { MAPPING_VERSION } from './lib/triggers';
import { ESTIMATE_VERSION } from './lib/massEstimate';
import { regroupProduct, exposuresForPortion } from './lib/off';
import { requestPersistence } from './lib/storage';
import { ALLERGIES_KEY, ALLERGY_SETUP_KEY, parseAllergies, type KnownAllergy } from './lib/allergies';
import { NUTRITION_KEY, isMealNutrients, parseNutritionSettings, type NutritionSettings } from './lib/nutrition';
import { isRecipe, upgradeFoodMeal } from './lib/foods';
import { isWeightEntry, type WeightEntry } from './lib/energy';
import { isBowelEvent } from './lib/stool';
import { CUSTOM_SYMPTOMS_KEY, SLEEP_KEY, mergeCustomSymptoms, parseCustomSymptoms, parseSleepTimes } from './lib/customSymptoms';

export interface MetaRow { key: string; value: unknown }

export const db = new Dexie('reactrack') as Dexie & {
  products: EntityTable<Product, 'barcode'>;
  eats: EntityTable<EatEvent, 'id'>;
  reactions: EntityTable<ReactionEvent, 'id'>;
  checkins: EntityTable<CheckIn, 'day'>;
  meta: EntityTable<MetaRow, 'key'>;
  recipes: EntityTable<Recipe, 'id'>;
  weights: EntityTable<WeightEntry, 'day'>;
  bowels: EntityTable<BowelEvent, 'id'>;
};

db.version(1).stores({
  products: 'barcode, name, fetchedAt',
  eats: '++id, barcode, timestamp',
  reactions: '++id, timestamp, symptom',
});
// v2: end-of-day check-ins, and a key/value table for app state
// (mapping version, last export, reminder snooze). Existing rows are kept as is;
// ensureMappingCurrent() re-derives their trigger groups.
db.version(2).stores({
  checkins: 'day, at',
  meta: 'key',
});
// v3: saved meals and recipes, built from foods in the bundled USDA list.
db.version(3).stores({
  recipes: '++id, name',
});
// v4: weigh-ins, one per day.
db.version(4).stores({
  weights: 'day',
});
// v5: meals from the food search count by their grams, like scanned products.
// Ones saved before (a nominal 1 g per group, like a quick log) are rewritten.
db.version(5).stores({}).upgrade(tx => tx.table('eats').toCollection().modify((e: EatEvent) => {
  const u = upgradeFoodMeal(e);
  if (u !== e) { delete e.quick; e.exposures = u.exposures; }
}));
// v6: bowel movements (stool form, urgency).
db.version(6).stores({
  bowels: '++id, timestamp',
});

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db.meta.get(key))?.value as T | undefined;
}
export async function setMeta(key: string, value: unknown) {
  await db.meta.put({ key, value });
}

/** Ask the browser to keep our data (call after the user saves something). */
export async function noteUserWrite() {
  await requestPersistence();
}

/**
 * Re-derive every product's trigger groups and ingredient amounts, and every
 * logged meal's grams per group, when the ingredient mapping or the amount
 * estimate has changed since they were saved.
 * Meals keep their time and portion; only exposures change.
 */
export async function ensureMappingCurrent(): Promise<{ products: number; eats: number } | null> {
  const stored = (await getMeta<number>('mappingVersion')) ?? 1;
  const storedEstimate = (await getMeta<number>('estimateVersion')) ?? 1;
  if (stored >= MAPPING_VERSION && storedEstimate >= ESTIMATE_VERSION) return null;
  let nProducts = 0, nEats = 0;
  await db.transaction('rw', db.products, db.eats, db.meta, async () => {
    const products = await db.products.toArray();
    const byBarcode = new Map<string, Product>();
    for (const p of products) {
      const q = regroupProduct(p);
      byBarcode.set(q.barcode, q);
      nProducts++;
    }
    await db.products.bulkPut([...byBarcode.values()]);
    const eats = await db.eats.toArray();
    const changed: EatEvent[] = [];
    for (const e of eats) {
      if (e.unscanned || e.quick || e.food) continue; // no product behind it
      const p = byBarcode.get(e.barcode);
      if (!p) {
        // product missing from the cache: at least drop groups that no longer exist
        const ex = { ...e.exposures };
        delete ex.lactose_extra;
        changed.push({ ...e, exposures: ex });
      } else {
        changed.push({ ...e, exposures: exposuresForPortion(p, e.portionGrams) });
      }
      nEats++;
    }
    await db.eats.bulkPut(changed);
    await db.meta.put({ key: 'mappingVersion', value: MAPPING_VERSION });
    await db.meta.put({ key: 'estimateVersion', value: ESTIMATE_VERSION });
  });
  return { products: nProducts, eats: nEats };
}

// ---------- export / import ----------

export interface ExportBundleV1 {
  version: 1;
  exportedAt: number;
  products: Product[];
  eats: EatEvent[];
  reactions: ReactionEvent[];
}
export interface ExportBundle {
  version: 2;
  exportedAt: number;
  mappingVersion: number;
  products: Product[];
  eats: EatEvent[];
  reactions: ReactionEvent[];
  checkins: CheckIn[];
  knownAllergies?: KnownAllergy[];
  nutrition?: NutritionSettings;   // nutrition switch, units and goal (files from before nutrition have none)
  recipes?: Recipe[];              // saved meals and recipes (files from before food search have none)
  weights?: WeightEntry[];         // weigh-ins (files from before the weight log have none)
  bowels?: BowelEvent[];           // bowel movements (files from before the bowel log have none)
  customSymptoms?: CustomSymptom[]; // symptoms the person added (files from before them have none)
  sleep?: SleepTimes;              // usual bedtime and waking time, if set
}

export async function getKnownAllergies(): Promise<KnownAllergy[]> {
  return parseAllergies(await getMeta(ALLERGIES_KEY));
}
export async function saveKnownAllergies(list: KnownAllergy[]) {
  await db.transaction('rw', db.meta, async () => {
    await db.meta.put({ key: ALLERGIES_KEY, value: list });
    await db.meta.put({ key: ALLERGY_SETUP_KEY, value: Date.now() });
  });
  await noteUserWrite();
}

export async function getCustomSymptomList(): Promise<CustomSymptom[]> {
  return parseCustomSymptoms(await getMeta(CUSTOM_SYMPTOMS_KEY));
}
export async function saveCustomSymptoms(list: CustomSymptom[]) {
  setCustomSymptoms(list);
  await setMeta(CUSTOM_SYMPTOMS_KEY, list);
  await noteUserWrite();
}
export async function getSleepTimes(): Promise<SleepTimes | undefined> {
  return parseSleepTimes(await getMeta(SLEEP_KEY));
}
/** Set or (with undefined) clear the usual sleep times. */
export async function saveSleepTimes(t: SleepTimes | undefined) {
  if (t) await setMeta(SLEEP_KEY, t); else await db.meta.delete(SLEEP_KEY);
  await noteUserWrite();
}

export async function exportAll(): Promise<ExportBundle> {
  const [products, eats, reactions, checkins, knownAllergies, nutrition, recipes, weights, bowels, customSymptoms, sleep] = await Promise.all([
    db.products.toArray(), db.eats.toArray(), db.reactions.toArray(), db.checkins.toArray(), getKnownAllergies(),
    db.meta.get(NUTRITION_KEY), db.recipes.toArray(), db.weights.toArray(), db.bowels.toArray(),
    getCustomSymptomList(), getSleepTimes(),
  ]);
  return {
    version: 2, exportedAt: Date.now(), mappingVersion: MAPPING_VERSION, products, eats, reactions, checkins, knownAllergies,
    ...(nutrition ? { nutrition: parseNutritionSettings(nutrition.value) } : {}),
    ...(recipes.length ? { recipes } : {}),
    ...(weights.length ? { weights } : {}),
    ...(bowels.length ? { bowels } : {}),
    ...(customSymptoms.length ? { customSymptoms } : {}),
    ...(sleep ? { sleep } : {}),
  };
}

export async function markExported() {
  await setMeta('lastExportAt', Date.now());
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isNum = (x: unknown) => typeof x === 'number' && Number.isFinite(x);

/** Check an export file's shape and bring older versions up to the current one. */
export function parseBundle(raw: unknown): ExportBundle {
  if (!isObj(raw)) throw new Error('Not a ReacTrack export file');
  const v = raw.version;
  if (v !== 1 && v !== 2) throw new Error(`Unknown export version: ${String(v)}`);
  for (const k of ['products', 'eats', 'reactions'] as const) {
    if (!Array.isArray(raw[k])) throw new Error(`Export file is missing "${k}"`);
  }
  const eats = raw.eats as unknown[];
  const reactions = raw.reactions as unknown[];
  const products = raw.products as unknown[];
  if (!eats.every(e => isObj(e) && isNum(e.timestamp) && isNum(e.portionGrams) && isObj(e.exposures)
    && (e.nutrition === undefined || isMealNutrients(e.nutrition))))
    throw new Error('Export file has a malformed meal entry');
  if (!reactions.every(r => isObj(r) && isNum(r.timestamp) && typeof r.symptom === 'string' && isNum(r.severity)))
    throw new Error('Export file has a malformed symptom entry');
  if (!products.every(p => isObj(p) && typeof p.barcode === 'string' && Array.isArray(p.ingredients)))
    throw new Error('Export file has a malformed product entry');
  const checkins = v === 2 && Array.isArray(raw.checkins) ? raw.checkins as unknown[] : [];
  if (!checkins.every(c => isObj(c) && typeof c.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(c.day) && (c.status === 'none' || c.status === 'some')))
    throw new Error('Export file has a malformed check-in entry');
  if (raw.recipes !== undefined && !(Array.isArray(raw.recipes) && raw.recipes.every(isRecipe)))
    throw new Error('Export file has a malformed saved meal');
  if (raw.weights !== undefined && !(Array.isArray(raw.weights) && raw.weights.every(isWeightEntry)))
    throw new Error('Export file has a malformed weigh-in');
  if (raw.bowels !== undefined && !(Array.isArray(raw.bowels) && raw.bowels.every(isBowelEvent)))
    throw new Error('Export file has a malformed bowel movement');
  return {
    version: 2,
    exportedAt: isNum(raw.exportedAt) ? raw.exportedAt as number : Date.now(),
    mappingVersion: v === 2 && isNum(raw.mappingVersion) ? raw.mappingVersion as number : 1,
    products: products as Product[],
    eats: (eats as EatEvent[]).map(upgradeFoodMeal),
    reactions: reactions as ReactionEvent[],
    checkins: checkins as CheckIn[],
    ...(Array.isArray(raw.knownAllergies) ? { knownAllergies: parseAllergies(raw.knownAllergies) } : {}),
    ...(isObj(raw.nutrition) ? { nutrition: parseNutritionSettings(raw.nutrition) } : {}),
    ...(Array.isArray(raw.recipes) && raw.recipes.length ? { recipes: raw.recipes as Recipe[] } : {}),
    ...(Array.isArray(raw.weights) && raw.weights.length ? { weights: raw.weights as WeightEntry[] } : {}),
    ...(Array.isArray(raw.bowels) && raw.bowels.length ? { bowels: raw.bowels as BowelEvent[] } : {}),
    ...(Array.isArray(raw.customSymptoms) && parseCustomSymptoms(raw.customSymptoms).length
      ? { customSymptoms: parseCustomSymptoms(raw.customSymptoms) } : {}),
    ...(parseSleepTimes(raw.sleep) ? { sleep: parseSleepTimes(raw.sleep) } : {}),
  };
}

export async function importAll(raw: unknown, mode: 'merge' | 'replace') {
  const bundle = parseBundle(raw);
  await db.transaction('rw', [db.products, db.eats, db.reactions, db.checkins, db.meta, db.recipes, db.weights, db.bowels], async () => {
    if (mode === 'replace') {
      await Promise.all([db.products.clear(), db.eats.clear(), db.reactions.clear(), db.checkins.clear(), db.recipes.clear(),
        db.weights.clear(), db.bowels.clear()]);
    }
    await db.products.bulkPut(bundle.products);
    // strip ids on merge so autoincrement assigns fresh ones (avoids collisions)
    const eats = mode === 'merge' ? bundle.eats.map(({ id: _id, ...e }) => e as EatEvent) : bundle.eats;
    const reactions = mode === 'merge' ? bundle.reactions.map(({ id: _id, ...r }) => r as ReactionEvent) : bundle.reactions;
    await db.eats.bulkPut(eats);
    await db.reactions.bulkPut(reactions);
    await db.checkins.bulkPut(bundle.checkins);
    if (bundle.bowels) {
      await db.bowels.bulkPut(mode === 'merge' ? bundle.bowels.map(({ id: _id, ...b }) => b as BowelEvent) : bundle.bowels);
    }
    if (bundle.recipes) {
      // A merge adds them with fresh ids; meals logged from them keep their own copy of the amounts.
      await db.recipes.bulkPut(mode === 'merge' ? bundle.recipes.map(({ id: _id, ...r }) => r as Recipe) : bundle.recipes);
    }
    if (bundle.weights) {
      // One weigh-in per day: on a merge, a day already weighed here keeps this device's entry.
      const have = mode === 'merge' ? new Set((await db.weights.toCollection().primaryKeys()) as string[]) : new Set<string>();
      await db.weights.bulkPut(bundle.weights.filter(w => !have.has(w.day)));
    }
    if (bundle.knownAllergies) {
      const mine = mode === 'merge' ? parseAllergies((await db.meta.get(ALLERGIES_KEY))?.value) : [];
      const merged = [...mine, ...bundle.knownAllergies.filter(a => !mine.some(m => m.id === a.id))];
      await db.meta.put({ key: ALLERGIES_KEY, value: merged });
      await db.meta.put({ key: ALLERGY_SETUP_KEY, value: Date.now() });
    }
    // Symptoms the person added: a merge keeps this device's and adds the file's new ones
    if (bundle.customSymptoms) {
      const mine = mode === 'merge' ? parseCustomSymptoms((await db.meta.get(CUSTOM_SYMPTOMS_KEY))?.value) : [];
      const list = mergeCustomSymptoms(mine, bundle.customSymptoms);
      await db.meta.put({ key: CUSTOM_SYMPTOMS_KEY, value: list });
      setCustomSymptoms(list);
    }
    // Sleep times: like nutrition settings, a merge keeps a choice already made here
    if (bundle.sleep && (mode === 'replace' || !(await db.meta.get(SLEEP_KEY)))) {
      await db.meta.put({ key: SLEEP_KEY, value: bundle.sleep });
    }
    // Nutrition settings: a replace takes the file's; a merge keeps a choice
    // already made on this device.
    if (bundle.nutrition && (mode === 'replace' || !(await db.meta.get(NUTRITION_KEY)))) {
      await db.meta.put({ key: NUTRITION_KEY, value: bundle.nutrition });
    }
    // An older file's groups come from an older mapping: re-derive them.
    if (bundle.mappingVersion < MAPPING_VERSION) await db.meta.put({ key: 'mappingVersion', value: bundle.mappingVersion });
    // Imported products carry amounts from whatever version made the file: redo them.
    await db.meta.put({ key: 'estimateVersion', value: 1 });
  });
  await ensureMappingCurrent();
  await noteUserWrite();
}
