// The billing layer. The app talks only to a BillingProvider, so Google Play
// Billing or RevenueCat can be plugged in later by writing one more provider
// and returning it from getBillingProvider(). Today the only provider is
// noBilling: it has nothing for sale, takes no payment and never unlocks
// anything. There are no product IDs or keys in this repository.

import type { Plan } from './plan';

export const ENTITLEMENT_KEY = 'paywall:entitlement';

/**
 * Store product IDs for each plan, once they exist in Play Console. Leave
 * them null until then; a provider must refuse to sell a plan whose ID is null.
 */
export const PRODUCT_IDS: Record<Plan, string | null> = { monthly: null, yearly: null };

export type EntitlementSource = 'play' | 'revenuecat';

/** A ReacTrack Plus subscription as the store last reported it. */
export interface Entitlement {
  active: boolean;
  source: EntitlementSource;
  productId?: string;
  /** When the current period ends, if the store says. */
  expiresAt?: number;
  checkedAt: number;
}

export type PurchaseResult =
  | { ok: true; entitlement: Entitlement }
  | { ok: false; reason: 'unavailable' | 'cancelled' | 'error'; message?: string };

export interface StoreProduct {
  plan: Plan;
  id: string;
  /** The store's own price text, in the buyer's currency. */
  priceText: string;
}

export interface BillingProvider {
  readonly name: string;
  /** Whether this provider can sell anything on this device right now. */
  available(): Promise<boolean>;
  products(): Promise<StoreProduct[]>;
  purchase(plan: Plan): Promise<PurchaseResult>;
  /** Look up an earlier purchase on the store account (the "Restore" button). */
  restore(): Promise<Entitlement | null>;
  /** The current subscription, checked at start-up. */
  current(): Promise<Entitlement | null>;
}

/** Sells nothing and charges nothing. The only provider until billing is set up. */
export const noBilling: BillingProvider = {
  name: 'none',
  available: async () => false,
  products: async () => [],
  purchase: async () => ({ ok: false, reason: 'unavailable' }),
  restore: async () => null,
  current: async () => null,
};

/**
 * The provider the app uses. To add Play Billing or RevenueCat: implement
 * BillingProvider in its own file (loaded with a dynamic import so the web
 * build doesn't pull in the native plugin), fill in PRODUCT_IDS, and return
 * it here on Android.
 */
export function getBillingProvider(): BillingProvider {
  return noBilling;
}

export function parseEntitlement(raw: unknown): Entitlement | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const e = raw as Record<string, unknown>;
  if (typeof e.active !== 'boolean' || (e.source !== 'play' && e.source !== 'revenuecat') || typeof e.checkedAt !== 'number') return null;
  if (e.expiresAt !== undefined && typeof e.expiresAt !== 'number') return null;
  if (e.productId !== undefined && typeof e.productId !== 'string') return null;
  return e as unknown as Entitlement;
}

/** Whether a saved entitlement still counts. One past its end date doesn't. */
export function isEntitled(e: Entitlement | null, now: number): boolean {
  return !!e && e.active && (e.expiresAt === undefined || e.expiresAt > now);
}
