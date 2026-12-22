// The price screen's interest events, kept on this device only. A "tap" is
// someone pressing the subscribe button: while nothing is on sale it charges
// nothing and the screen says so. Nothing here is uploaded; to compare tap
// rates across testers, the counts would have to be sent somewhere (see
// docs/PAYWALL.md).

import type { Feature, Plan } from './plan';

export const PAYWALL_EVENTS_KEY = 'paywall:events';
export const PAYWALL_VARIANT_KEY = 'paywall:variant';
export const MAX_EVENTS = 500;

export type InterestKind = 'shown' | 'tap' | 'closed';
/** Where the screen was opened from: a locked feature, or the Plus entry in Your data. */
export type InterestSource = Feature | 'menu';

export interface InterestEvent {
  kind: InterestKind;
  at: number;
  /** When this showing of the screen opened; ties a tap or close to its showing. */
  screen: number;
  variant: string;
  source: InterestSource;
  plan?: Plan;
}

const KINDS: InterestKind[] = ['shown', 'tap', 'closed'];

function isEvent(x: unknown): x is InterestEvent {
  if (typeof x !== 'object' || x === null) return false;
  const e = x as Record<string, unknown>;
  return KINDS.includes(e.kind as InterestKind) && typeof e.at === 'number' && typeof e.screen === 'number'
    && typeof e.variant === 'string' && typeof e.source === 'string'
    && (e.plan === undefined || e.plan === 'monthly' || e.plan === 'yearly');
}

export function parseEvents(raw: unknown): InterestEvent[] {
  return Array.isArray(raw) ? raw.filter(isEvent) : [];
}

/** Add an event, keeping only the newest `cap`. */
export function addEvent(list: InterestEvent[], ev: InterestEvent, cap = MAX_EVENTS): InterestEvent[] {
  const next = [...list, ev];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

export interface Counts { shown: number; tapped: number }

export interface InterestSummary extends Counts {
  /** Share of showings with at least one tap, or null before any showing. */
  rate: number | null;
  byVariant: Record<string, Counts>;
  bySource: Record<string, Counts>;
  byPlan: Record<Plan, number>;
}

/** Showings of the screen, and how many of them had a tap. Several taps in one showing count once. */
export function interestSummary(list: InterestEvent[]): InterestSummary {
  const shows = new Map<number, InterestEvent>();
  const tappedScreens = new Set<number>();
  const byPlan: Record<Plan, number> = { monthly: 0, yearly: 0 };
  for (const e of list) {
    if (e.kind === 'shown') shows.set(e.screen, e);
    if (e.kind === 'tap') {
      if (!tappedScreens.has(e.screen) && e.plan) byPlan[e.plan]++;
      tappedScreens.add(e.screen);
    }
  }
  const byVariant: Record<string, Counts> = {};
  const bySource: Record<string, Counts> = {};
  let tapped = 0;
  for (const [screen, e] of shows) {
    const t = tappedScreens.has(screen) ? 1 : 0;
    tapped += t;
    for (const [table, key] of [[byVariant, e.variant], [bySource, e.source]] as const) {
      const c = table[key] ?? (table[key] = { shown: 0, tapped: 0 });
      c.shown++;
      c.tapped += t;
    }
  }
  return { shown: shows.size, tapped, rate: shows.size ? tapped / shows.size : null, byVariant, bySource, byPlan };
}
