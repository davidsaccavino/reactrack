import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { db } from './db';
import { trainModel } from './lib/inference';
import type { ModelState, EatEvent, ReactionEvent, CheckIn, Product, CustomSymptom, SleepTimes } from './types';
import { setCustomSymptoms } from './types';
import { CUSTOM_SYMPTOMS_KEY, SLEEP_KEY, parseCustomSymptoms, parseSleepTimes } from './lib/customSymptoms';
import { NUTRITION_KEY, dailyTotals, engineMeals, parseNutritionSettings, type DayTotals, type NutritionSettings } from './lib/nutrition';
import { amountText } from './lib/foods';
import { dayNumber, estimateExpenditure, fullDayIntake, weightTrend, type Estimate, type Trend, type WeightEntry } from './lib/energy';
import { computeTarget, type Target } from './lib/target';
import { localDay } from './lib/vizData';
import { HEALTH_CONNECT_KEY, addSkipped, parseHealthConnect } from './lib/healthConnect';
import { engineReactions } from './lib/stool';
import { LOG_LEVEL_KEY, effectiveLevel, type LogLevel } from './lib/logLevel';
import { ALLERGIES_KEY, ALLERGY_SETUP_KEY, groupName, parseAllergies, suspectedGroups, type KnownAllergy } from './lib/allergies';

export function useEats() {
  return useLiveQuery(() => db.eats.orderBy('timestamp').reverse().toArray(), []) ?? undefined;
}
export function useReactions() {
  return useLiveQuery(() => db.reactions.orderBy('timestamp').reverse().toArray(), []) ?? undefined;
}

export function useBowels() {
  return useLiveQuery(() => db.bowels.orderBy('timestamp').reverse().toArray(), []) ?? undefined;
}

export function useCheckins() {
  return useLiveQuery(() => db.checkins.toArray(), []) ?? undefined;
}

/** Symptoms the person added, hidden ones included (undefined while loading). */
export function useCustomSymptoms(): CustomSymptom[] | undefined {
  return useLiveQuery(async () => {
    const list = parseCustomSymptoms((await db.meta.get(CUSTOM_SYMPTOMS_KEY))?.value);
    setCustomSymptoms(list);
    return list;
  }, []);
}

/** The usual sleep times: null when not set, undefined while loading. */
export function useSleepTimes(): SleepTimes | null | undefined {
  return useLiveQuery(async () => parseSleepTimes((await db.meta.get(SLEEP_KEY))?.value) ?? null, []);
}

/** Every cached product, by barcode (undefined while loading). */
export function useProducts(): Map<string, Product> | undefined {
  return useLiveQuery(async () => new Map((await db.products.toArray()).map(p => [p.barcode, p])), []);
}

const locale = () => (typeof navigator !== 'undefined' ? navigator.language : undefined);

/** Nutrition settings (undefined while loading). `enabled` is undefined until answered. */
export function useNutrition(): NutritionSettings | undefined {
  return useLiveQuery(async () => parseNutritionSettings((await db.meta.get(NUTRITION_KEY))?.value, locale()), []);
}

/** Save a change to the nutrition settings, keeping the rest. */
export async function saveNutrition(patch: Partial<NutritionSettings>) {
  const now = parseNutritionSettings((await db.meta.get(NUTRITION_KEY))?.value, locale());
  const next: NutritionSettings = { ...now, ...patch };
  for (const k of ['calorieGoal', 'goal', 'body'] as const) if (k in patch && patch[k] === undefined) delete next[k];
  await db.meta.put({ key: NUTRITION_KEY, value: next });
}

/** Every weigh-in, oldest first (undefined while loading). */
export function useWeights(): WeightEntry[] | undefined {
  return useLiveQuery(() => db.weights.orderBy('day').toArray(), []);
}

/** Save a weigh-in, replacing any for that day. */
export async function saveWeight(day: string, kg: number) {
  await db.weights.put({ day, kg: Math.round(kg * 100) / 100, at: Date.now() });
}

/** Delete a weigh-in. One brought in from Health Connect is remembered, so the next sync doesn't bring it back. */
export async function deleteWeighIn(w: WeightEntry) {
  await db.transaction('rw', db.weights, db.meta, async () => {
    await db.weights.delete(w.day);
    if (w.source === 'healthConnect') {
      const s = parseHealthConnect((await db.meta.get(HEALTH_CONNECT_KEY))?.value);
      await db.meta.put({ key: HEALTH_CONNECT_KEY, value: { ...s, skipped: addSkipped(s.skipped, w.day, localDay(Date.now())) } });
    }
  });
}

/** Take the body profile, and the age and sex for reference intakes, out of the nutrition settings (for "Delete all data"). */
export async function forgetBody() {
  const raw = (await db.meta.get(NUTRITION_KEY))?.value;
  if (typeof raw !== 'object' || raw === null || !('body' in raw || 'dri' in raw)) return;
  const { body: _body, dri: _dri, ...rest } = raw as Record<string, unknown>;
  await db.meta.put({ key: NUTRITION_KEY, value: rest });
}

export interface BodyData {
  weights: WeightEntry[];
  trend: Trend | null;
  estimate: Estimate | null;   // null until a body profile and a weigh-in exist
  target: Target | null;       // null without a goal
  today: number;               // day number
  days: DayTotals[];
}

/** Weigh-ins, today's trend and the expenditure estimate, from live data. */
export function useBody(settings: NutritionSettings | undefined, now: number): BodyData | null {
  const weights = useWeights();
  const data = useNutritionDays();
  if (!weights || !data || !settings) return null;
  const today = dayNumber(localDay(now));
  const trend = weightTrend(weights, today);
  const full = fullDayIntake(data.days);
  const estimate = settings.body ? estimateExpenditure(settings.body, weights, full, today) : null;
  const target = settings.body && settings.goal && !settings.hideWeight ? computeTarget(settings.body, settings.goal, weights, full, today) : null;
  return { weights, trend, estimate, target, today, days: data.days };
}

export interface DailyTarget { kcal: number; protein?: number; fat?: number; carbs?: number; adaptive: boolean }

/** Today's calorie target: the adaptive one when a goal is set, else the goal typed in by hand. */
export function useDailyTarget(settings: NutritionSettings | undefined, now: number): DailyTarget | null | undefined {
  const b = useBody(settings, now);
  if (!settings) return undefined;
  if (settings.goal && settings.body && !settings.hideWeight) {
    if (!b) return undefined;
    if (b.target) return { kcal: b.target.kcal, protein: b.target.protein, fat: b.target.fat, carbs: b.target.carbs, adaptive: true };
  }
  return settings.calorieGoal ? { kcal: settings.calorieGoal, adaptive: false } : null;
}

/** Calorie and macro totals for each day with meals, newest first, from live data. */
export function useNutritionDays(): { days: DayTotals[]; eats: EatEvent[]; products: Map<string, Product> } | null {
  const eats = useEats();
  const products = useProducts();
  const checkins = useCheckins();
  if (!eats || !products || !checkins) return null;
  const allLogged = new Set(checkins.filter(c => c.allFood).map(c => c.day));
  return { days: dailyTotals(eats, products, allLogged), eats, products };
}

/** The user's known allergies (undefined while loading). */
export function useKnownAllergies(): KnownAllergy[] | undefined {
  return useLiveQuery(async () => parseAllergies((await db.meta.get(ALLERGIES_KEY))?.value), []);
}
/** Whether the first-run allergy question has been answered (undefined while loading). */
/**
 * How much the person logs each day: the level picked, full for an install
 * from before levels (one with logs), null for a new install that hasn't
 * picked yet, undefined while loading.
 */
export function useLogLevel(): LogLevel | null | undefined {
  return useLiveQuery(async () => {
    const stored = (await db.meta.get(LOG_LEVEL_KEY))?.value;
    const hasLogs = (await db.eats.count()) + (await db.reactions.count()) + (await db.checkins.count()) > 0;
    return effectiveLevel(stored, hasLogs) ?? null;
  }, []);
}

export function useAllergySetupDone(): boolean | undefined {
  return useLiveQuery(async () => !!(await db.meta.get(ALLERGY_SETUP_KEY)), []);
}

let worker: Worker | null | undefined;
function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === 'undefined' ? null
      : new Worker(new URL('./lib/model.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  return worker;
}

let nextId = 1;
function train(
  eats: EatEvent[], reactions: ReactionEvent[], checkins: CheckIn[], checkGroups: string[],
  customSymptoms: CustomSymptom[], sleep: SleepTimes | undefined,
): Promise<ModelState> {
  const w = getWorker();
  if (!w) return Promise.resolve(trainModel(eats, reactions, checkins, checkGroups, { sleep }));
  const id = nextId++;
  return new Promise((resolve) => {
    const onMsg = (ev: MessageEvent<{ id: number; model?: ModelState; error?: string }>) => {
      if (ev.data.id !== id) return;
      w.removeEventListener('message', onMsg);
      // if the worker failed, fall back to training here
      resolve(ev.data.model ?? trainModel(eats, reactions, checkins, checkGroups, { sleep }));
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, eats, reactions, checkins, checkGroups, customSymptoms, sleep });
  });
}

/** Retrains on-device (in a Web Worker) shortly after the logs change. */
export function useModel(): ModelState | undefined {
  const eats = useEats();
  const reactions = useReactions();
  const bowels = useBowels();
  const checkins = useCheckins();
  const products = useProducts();
  const nutritionOn = useNutrition()?.enabled;
  const allergies = useKnownAllergies();
  const customSymptoms = useCustomSymptoms();
  const sleep = useSleepTimes();
  const checkKey = allergies ? suspectedGroups(allergies).sort().join(',') : undefined;
  const [model, setModel] = useState<ModelState | undefined>();
  const gen = useRef(0);
  useEffect(() => {
    if (!eats || !reactions || !bowels || !checkins || !products || checkKey === undefined || !customSymptoms || sleep === undefined) return;
    const mine = ++gen.current;
    // short debounce: a quick run of edits retrains once
    const t = setTimeout(() => {
      // meal patterns (calories and macros) only for people who track nutrition
      // hard and loose stools count as gut symptoms beside the logged ones
      // the person's own symptoms (their kinds and onset windows) and sleep times go to the worker too
      train(engineMeals(eats, products, !!nutritionOn), engineReactions(reactions, bowels), checkins, checkKey ? checkKey.split(',') : [],
        customSymptoms, sleep ?? undefined)
        .then(m => { if (gen.current === mine) setModel(m); });
    }, 150);
    return () => clearTimeout(t);
  }, [eats, reactions, bowels, checkins, products, nutritionOn, checkKey, customSymptoms, sleep]);
  return model;
}

export const fmtTime = (t: number) =>
  new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export { fmtGrams } from './lib/format';

/** The second line under a meal in lists: its amount, or how it was logged. */
export function eatDetail(e: EatEvent): string {
  const days = e.cookedAt != null ? Math.round((e.timestamp - e.cookedAt) / 86_400_000) : 0;
  const left = days >= 1 ? ` · leftovers, ${days === 1 ? '1 day' : `${days} days`} old` : '';
  return eatDetailCore(e) + left;
}

function eatDetailCore(e: EatEvent): string {
  if (e.food) return foodAmountText(e);
  if (e.quick) {
    const names = Object.keys(e.exposures).map(g => groupName(g).toLowerCase());
    return `quick log${names.length ? `: ${names.join(', ')}` : ''}${e.absent?.length ? ', nothing else on the list' : ''}`;
  }
  if (e.unscanned && e.nutrition) return `quick add, ${Math.round(e.nutrition.kcal)} kcal`;
  if (e.unscanned) return 'not scanned';
  return `${Math.round(e.portionGrams)} g`;
}

/** "1½ cups (360 g)" for a food from the database, "2 servings" for a saved meal. */
export function foodAmountText(e: EatEvent): string {
  if (!e.food) return '';
  const a = amountText(e.food.amount, e.food.unit);
  return e.food.unit === 'g' || !(e.portionGrams > 0) ? a : `${a} (${Math.round(e.portionGrams)} g)`;
}

/** datetime-local <-> epoch ms helpers (local time) */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(s: string): number {
  return new Date(s).getTime();
}
