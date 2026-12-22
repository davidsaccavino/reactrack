// Weigh-ins from Health Connect (Android), as pure functions: the settings
// kept in the meta table, and which readings become weigh-ins.
//
// Rules:
// - One weigh-in per day, as everywhere else. When Health Connect has several
//   readings for a day, the earliest counts (morning weigh-ins are the most
//   comparable from day to day, which is what the trend wants).
// - A weigh-in typed in by hand always wins: a day already weighed by hand is
//   never overwritten.
// - A day whose imported weigh-in was deleted in ReacTrack stays deleted, even
//   though Health Connect still has the reading.
// - An imported day follows Health Connect: if the earliest reading changes
//   (corrected or deleted in the scale's app), the next sync updates it.
// The native calls live in healthConnectSync.ts.

import type { WeightEntry } from './energy';
import { localDay } from './vizData';

export const HEALTH_CONNECT_KEY = 'healthConnect';

/**
 * Whether this build includes Health Connect. A build made with
 * VITE_HEALTH_CONNECT=off leaves it out: the card and the sync are hidden here,
 * and android/app/build.gradle removes the READ_WEIGHT permission, so Play asks
 * for no Health Connect declaration. Used for the first closed test, until
 * Google approves the declaration. Any other build includes it.
 */
export const HEALTH_CONNECT_BUILT = healthConnectBuilt(import.meta.env?.VITE_HEALTH_CONNECT);
export function healthConnectBuilt(flag: string | undefined): boolean {
  return flag?.trim().toLowerCase() !== 'off';
}
/** Health Connect lets apps read about the last 30 days without the extra history permission. */
export const READ_DAYS = 30;
/** Deleted imported days are remembered this long; older days are never read again anyway. */
export const SKIP_KEEP_DAYS = 60;
/** Syncs on start and on coming back to the app happen at most this often. */
export const AUTO_SYNC_MS = 15 * 60_000;
export const HEALTH_CONNECT_STORE_URL = 'https://play.google.com/store/apps/details?id=com.google.android.apps.healthdata';

export type HealthConnectProblem =
  | 'notInstalled'     // Health Connect missing or not supported on this phone
  | 'needsUpdate'      // Health Connect is there but too old
  | 'denied'           // weight permission not granted (or taken back)
  | 'failed';          // anything else; see error

export interface HealthConnectSettings {
  enabled: boolean;
  lastSyncAt?: number;
  lastAdded?: number;          // weigh-ins added or updated by the last sync that changed anything
  problem?: HealthConnectProblem;
  error?: string;
  skipped: string[];           // days whose imported weigh-in was deleted here (YYYY-MM-DD)
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PROBLEMS: readonly HealthConnectProblem[] = ['notInstalled', 'needsUpdate', 'denied', 'failed'];

export function parseHealthConnect(raw: unknown): HealthConnectSettings {
  const o = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {};
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const s: HealthConnectSettings = {
    enabled: o.enabled === true,
    skipped: Array.isArray(o.skipped) ? o.skipped.filter((d): d is string => typeof d === 'string' && DAY_RE.test(d)) : [],
  };
  const last = num(o.lastSyncAt), added = num(o.lastAdded);
  if (last !== undefined) s.lastSyncAt = last;
  if (added !== undefined) s.lastAdded = added;
  if (PROBLEMS.includes(o.problem as HealthConnectProblem)) s.problem = o.problem as HealthConnectProblem;
  if (typeof o.error === 'string') s.error = o.error;
  return s;
}

/** Health Connect's "not available" reason, as one of our problems. */
export function availabilityProblem(reason: string | undefined): HealthConnectProblem {
  return /update/i.test(reason ?? '') ? 'needsUpdate' : 'notInstalled';
}

/** One weight reading as the plugin returns it (only the fields used here). */
export interface WeightSample {
  value: number;
  unit: string;
  startDate: string;            // ISO 8601
  platformId?: string;
}

export interface ImportPlan {
  put: WeightEntry[];           // new or changed imported weigh-ins
  keptHand: number;             // days skipped because a hand-entered weigh-in exists
  keptDeleted: number;          // days skipped because the imported one was deleted here
}

const toKg = (s: WeightSample): number | null => {
  const v = s.value;
  if (!Number.isFinite(v)) return null;
  const kg = s.unit === 'kilogram' ? v : s.unit === 'gram' ? v / 1000 : null;
  return kg !== null && kg >= 20 && kg <= 400 ? Math.round(kg * 100) / 100 : null;
};

/**
 * Which readings to save as weigh-ins. Pure: the caller reads Health Connect
 * and the weights table, and writes `put`. `today` is the local day, so a
 * reading dated in the future (a wrong clock) is left out.
 */
export function planImport(
  samples: readonly WeightSample[], existing: readonly WeightEntry[], skipped: readonly string[], today: string,
): ImportPlan {
  const earliest = new Map<string, { t: number; kg: number; id?: string }>();
  for (const s of samples) {
    const t = Date.parse(s.startDate);
    const kg = toKg(s);
    if (!Number.isFinite(t) || kg === null) continue;
    const day = localDay(t);
    if (day > today) continue;
    const cur = earliest.get(day);
    if (!cur || t < cur.t) earliest.set(day, { t, kg, id: s.platformId });
  }
  const have = new Map(existing.map(w => [w.day, w]));
  const skip = new Set(skipped);
  const plan: ImportPlan = { put: [], keptHand: 0, keptDeleted: 0 };
  for (const [day, r] of [...earliest].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const cur = have.get(day);
    if (skip.has(day) && (!cur || cur.source === 'healthConnect')) { plan.keptDeleted++; continue; }
    if (cur && cur.source !== 'healthConnect') { plan.keptHand++; continue; }
    if (cur && cur.kg === r.kg && cur.at === r.t) continue;
    plan.put.push({ day, kg: r.kg, at: r.t, source: 'healthConnect', ...(r.id ? { hcId: r.id } : {}) });
  }
  return plan;
}

/** The skipped list after deleting an imported weigh-in on `day`, without days too old to matter. */
export function addSkipped(skipped: readonly string[], day: string, today: string): string[] {
  const cutoff = shiftDay(today, -SKIP_KEEP_DAYS);
  return [...new Set([...skipped, day])].filter(d => d >= cutoff).sort();
}

/** Whether a sync on start or resume is due. */
export function autoSyncDue(s: HealthConnectSettings, now: number): boolean {
  return s.enabled && (s.lastSyncAt === undefined || now - s.lastSyncAt >= AUTO_SYNC_MS);
}

function shiftDay(day: string, by: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + by)).toISOString().slice(0, 10);
}
