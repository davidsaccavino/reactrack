// What's free and what's in ReacTrack Plus, and the prices the price screen
// shows. This is the one place to change the split: flip a feature's tier.
//
// Only analysis features are listed, never data. Logging, scanning, the
// allergy warnings at scan time, the results list, every log you've made and
// backup, export, import and delete can't be put behind the paywall, because
// they aren't Features and nothing gates them. Someone who stops paying keeps
// every meal, symptom, check-in and weigh-in, and can still see and export them.

export type Tier = 'free' | 'plus';

export const PLUS_NAME = 'ReacTrack Plus';

export type Feature = 'chances' | 'tests' | 'timing' | 'report' | 'coach';

export interface FeatureInfo {
  title: string;
  /** One line on what it gives you, for the price screen and the locked card. */
  pitch: string;
  tier: Tier;
}

export const FEATURES: Record<Feature, FeatureInfo> = {
  chances: { tier: 'plus', title: 'How likely each food is', pitch: 'A chance for every food you eat, weighing them all against each other.' },
  tests: { tier: 'plus', title: 'Tests that would settle it', pitch: 'Short guided tests for the foods your logs can\'t tell apart yet.' },
  timing: { tier: 'plus', title: 'When your symptoms start', pitch: 'How long after a linked food your symptoms usually begin.' },
  report: { tier: 'plus', title: 'Report for your doctor', pitch: 'A PDF of your links, allergy list and symptom timeline to share.' },
  coach: { tier: 'plus', title: 'Calorie coach', pitch: 'An energy estimate that learns from your weigh-ins, goal-based targets and a weight projection.' },
};

/** What stays free whatever the split says, shown on the price screen. */
export const ALWAYS_FREE: readonly string[] = [
  'Logging meals, symptoms and check-ins',
  'Scanning, with warnings for your allergies',
  'The food links your logs show',
  'Calorie and macro totals, and your weigh-ins',
  'All your data, with backup and export',
];

export interface Access {
  /** The build switch. */
  enabled: boolean;
  /** An active ReacTrack Plus subscription. */
  entitled: boolean;
}

/** Whether a feature can be used. With the switch off, everything can. */
export function isUnlocked(feature: Feature, access: Access, features: Record<Feature, FeatureInfo> = FEATURES): boolean {
  if (!access.enabled || access.entitled) return true;
  return features[feature].tier === 'free';
}

/** The features in Plus, in the order the price screen lists them. */
export function plusFeatures(features: Record<Feature, FeatureInfo> = FEATURES): Feature[] {
  return (Object.keys(features) as Feature[]).filter(f => features[f].tier === 'plus');
}

export type Plan = 'monthly' | 'yearly';

/**
 * One set of prices the screen can show. During the price test each install
 * is given one variant at random and keeps it, and every interest event
 * records which, so tap rates can be compared between prices. These are
 * placeholders until David settles the prices; nothing is charged at them.
 */
export interface PriceVariant {
  id: string;
  monthly: number;
  yearly: number;
  currency: string;
}

export const PRICE_VARIANTS: readonly PriceVariant[] = [
  { id: 'a', monthly: 4.99, yearly: 29.99, currency: 'USD' },
];

/** Pick a variant from a random number in [0, 1). */
export function pickVariant(r: number, variants: readonly PriceVariant[] = PRICE_VARIANTS): PriceVariant {
  const i = Math.min(variants.length - 1, Math.max(0, Math.floor(r * variants.length)));
  return variants[i];
}

/** The variant saved for this install, or undefined if it's no longer offered. */
export function variantById(id: unknown, variants: readonly PriceVariant[] = PRICE_VARIANTS): PriceVariant | undefined {
  return variants.find(v => v.id === id);
}

export function fmtPrice(amount: number, currency: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/** How much less a year costs on the yearly plan than on twelve months, in whole percent. */
export function yearlySaving(v: PriceVariant): number {
  const full = v.monthly * 12;
  return full > 0 ? Math.max(0, Math.round(100 * (1 - v.yearly / full))) : 0;
}
