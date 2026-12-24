// The React side of the paywall: who has Plus, recording interest, the saved
// price variant, and opening the price screen. With the switch off every
// feature reads as unlocked and nothing is read from or written to storage.

import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db';
import { PAYWALL_ENABLED } from './config';
import { PRICE_VARIANTS, isUnlocked, pickVariant, variantById, type Feature, type PriceVariant } from './plan';
import { ENTITLEMENT_KEY, getBillingProvider, isEntitled, parseEntitlement, type Entitlement } from './billing';
import { PAYWALL_EVENTS_KEY, PAYWALL_VARIANT_KEY, addEvent, parseEvents, type InterestEvent, type InterestSource } from './events';

export interface PlusState {
  enabled: boolean;
  entitled: boolean;
  /** False only while the saved subscription is still loading. */
  loaded: boolean;
  has: (f: Feature) => boolean;
}

const ALL_OPEN: PlusState = { enabled: false, entitled: false, loaded: true, has: () => true };

/** Who has Plus. With the switch off, everything is open. */
export function usePlus(): PlusState {
  const raw = useLiveQuery(async () => PAYWALL_ENABLED ? (await db.meta.get(ENTITLEMENT_KEY))?.value ?? null : null, []);
  if (!PAYWALL_ENABLED) return ALL_OPEN;
  const entitled = isEntitled(parseEntitlement(raw), Date.now());
  const access = { enabled: true, entitled };
  return { enabled: true, entitled, loaded: raw !== undefined, has: f => isUnlocked(f, access) };
}

/** Whether one feature can be used. */
export function usePlusFeature(f: Feature): boolean {
  return usePlus().has(f);
}

/** Ask the store for the current subscription and save it. Errors keep the saved one. */
export async function syncEntitlement(): Promise<void> {
  if (!PAYWALL_ENABLED) return;
  try {
    const e = await getBillingProvider().current();
    await saveEntitlement(e);
  } catch (err) {
    console.error('checking the subscription failed', err);
  }
}

export async function saveEntitlement(e: Entitlement | null): Promise<void> {
  if (e) await db.meta.put({ key: ENTITLEMENT_KEY, value: e });
  else await db.meta.delete(ENTITLEMENT_KEY);
}

/** This install's price variant, picked at random the first time and kept. */
export async function priceVariant(): Promise<PriceVariant> {
  const saved = variantById((await db.meta.get(PAYWALL_VARIANT_KEY))?.value);
  if (saved) return saved;
  const v = pickVariant(Math.random(), PRICE_VARIANTS);
  await db.meta.put({ key: PAYWALL_VARIANT_KEY, value: v.id });
  return v;
}

/** Save one interest event on this device. Never uploaded. */
export async function recordInterest(ev: InterestEvent): Promise<void> {
  if (!PAYWALL_ENABLED) return;
  await db.transaction('rw', db.meta, async () => {
    const list = parseEvents((await db.meta.get(PAYWALL_EVENTS_KEY))?.value);
    await db.meta.put({ key: PAYWALL_EVENTS_KEY, value: addEvent(list, ev) });
  });
}

/** The saved interest events, for the summary in Your data. */
export function useInterestEvents(): InterestEvent[] | undefined {
  return useLiveQuery(async () => PAYWALL_ENABLED ? parseEvents((await db.meta.get(PAYWALL_EVENTS_KEY))?.value) : [], []);
}

const OPEN_EVENT = 'reactrack:open-plus';

/** Open the price screen, saying which locked feature it came from. */
export function openPlus(source: InterestSource) {
  if (!PAYWALL_ENABLED) return;
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: source }));
}

export function onOpenPlus(cb: (source: InterestSource) => void): () => void {
  const on = (e: Event) => cb((e as CustomEvent).detail as InterestSource);
  window.addEventListener(OPEN_EVENT, on);
  return () => window.removeEventListener(OPEN_EVENT, on);
}
