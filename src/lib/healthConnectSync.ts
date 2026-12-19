// Health Connect on Android: connect, read weight, and keep it in sync.
// Reads weight only (READ_WEIGHT). Nothing is written to Health Connect.
// The rules for which readings become weigh-ins are in healthConnect.ts.

import { App } from '@capacitor/app';
import { Health } from '@capgo/capacitor-health';
import { db } from '../db';
import { localDay } from './vizData';
import {
  HEALTH_CONNECT_KEY, READ_DAYS, autoSyncDue, availabilityProblem, parseHealthConnect, planImport,
  type HealthConnectSettings, type WeightSample,
} from './healthConnect';
import type { WeightEntry } from './energy';

const READ = { read: ['weight' as const] };

export async function getHealthConnect(): Promise<HealthConnectSettings> {
  return parseHealthConnect((await db.meta.get(HEALTH_CONNECT_KEY))?.value);
}
async function save(patch: Partial<HealthConnectSettings>): Promise<HealthConnectSettings> {
  const next = { ...(await getHealthConnect()), ...patch };
  for (const k of ['problem', 'error'] as const) if (k in patch && patch[k] === undefined) delete next[k];
  await db.meta.put({ key: HEALTH_CONNECT_KEY, value: next });
  return next;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Turn the import on: check Health Connect is there, ask for weight, then sync.
 * Health Connect shows its own permission sheet. If it was denied twice before,
 * Android shows nothing and the answer comes back as denied; the card then
 * points to Health Connect's settings.
 */
export async function connectHealthConnect(): Promise<HealthConnectSettings> {
  try {
    const a = await Health.isAvailable();
    if (!a.available) return save({ enabled: false, problem: availabilityProblem(a.reason), error: undefined });
    const status = await Health.requestAuthorization(READ);
    if (!status.readAuthorized.includes('weight')) return save({ enabled: false, problem: 'denied', error: undefined });
    await save({ enabled: true, problem: undefined, error: undefined });
    return syncHealthConnect();
  } catch (e) {
    return save({ enabled: false, problem: 'failed', error: message(e) });
  }
}

/** Turn the import off. Weigh-ins already brought in stay. */
export async function disconnectHealthConnect(): Promise<HealthConnectSettings> {
  return save({ enabled: false, problem: undefined, error: undefined });
}

let running: Promise<HealthConnectSettings> | null = null;

/** Read the last 30 days of weight and save new or changed readings as weigh-ins. */
export function syncHealthConnect(): Promise<HealthConnectSettings> {
  if (running) return running;
  running = (async () => {
    const s = await getHealthConnect();
    if (!s.enabled) return s;
    try {
      const a = await Health.isAvailable();
      if (!a.available) return save({ problem: availabilityProblem(a.reason), error: undefined });
      const status = await Health.checkAuthorization(READ);
      if (!status.readAuthorized.includes('weight')) return save({ problem: 'denied', error: undefined });
      const now = Date.now();
      const { samples } = await Health.readSamples({
        dataType: 'weight',
        startDate: new Date(now - READ_DAYS * 86_400_000).toISOString(),
        endDate: new Date(now).toISOString(),
        limit: 0,              // every page
        ascending: true,
      });
      const today = localDay(now);
      const plan = await db.transaction('rw', db.weights, async () => {
        const days = [...new Set(samples.map(x => localDay(Date.parse(x.startDate))))];
        const existing = (await db.weights.bulkGet(days)).filter((w): w is WeightEntry => !!w);
        const p = planImport(samples as WeightSample[], existing, s.skipped, today);
        if (p.put.length) await db.weights.bulkPut(p.put);
        return p;
      });
      return save({
        lastSyncAt: now, problem: undefined, error: undefined,
        ...(plan.put.length ? { lastAdded: plan.put.length } : {}),
      });
    } catch (e) {
      return save({ problem: 'failed', error: message(e) });
    }
  })().finally(() => { running = null; });
  return running;
}

/** Remove every weigh-in that came from Health Connect (the import setting is left as it is). */
export async function removeImportedWeighIns(): Promise<number> {
  const imported = await db.weights.filter(w => w.source === 'healthConnect').primaryKeys();
  await db.weights.bulkDelete(imported);
  return imported.length;
}

export async function openHealthConnectSettings() {
  await Health.openHealthConnectSettings();
}

let started = false;
/** Sync when the app starts and when it comes back to the front, at most every 15 minutes. */
export function startHealthConnectSync() {
  if (started) return;
  started = true;
  const tick = async () => {
    if (autoSyncDue(await getHealthConnect(), Date.now())) await syncHealthConnect();
  };
  void tick().catch(e => console.error('Health Connect sync failed', e));
  App.addListener('resume', () => { void tick().catch(e => console.error('Health Connect sync failed', e)); }).catch(() => {});
}
