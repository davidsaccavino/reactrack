// Unit tests for the paywall switch, the free vs Plus split, the price
// variants, the local interest events and the billing placeholder.
// Run: npx tsx test/paywall.test.ts
import { PAYWALL_ENABLED, paywallFlag } from '../src/lib/paywall/config';
import {
  FEATURES, PRICE_VARIANTS, fmtPrice, isUnlocked, pickVariant, plusFeatures, variantById, yearlySaving,
  type Feature, type FeatureInfo,
} from '../src/lib/paywall/plan';
import { MAX_EVENTS, addEvent, interestSummary, parseEvents, type InterestEvent } from '../src/lib/paywall/events';
import { PRODUCT_IDS, getBillingProvider, isEntitled, noBilling, parseEntitlement } from '../src/lib/paywall/billing';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

const ALL = Object.keys(FEATURES) as Feature[];

// --- The switch -----------------------------------------------------------
check('switch is off when VITE_PAYWALL is unset', !paywallFlag(undefined));
check('switch is off for empty, "off", "false", "0" and typos',
  ['', 'off', 'false', '0', 'no', 'onn', 'yes'].every(v => !paywallFlag(v)));
check('switch turns on only for on, true or 1', ['on', 'ON', ' true ', '1'].every(v => paywallFlag(v)));
check('this build has the paywall off by default', PAYWALL_ENABLED === false);

// --- The split ------------------------------------------------------------
const off = { enabled: false, entitled: false };
const free = { enabled: true, entitled: false };
const paid = { enabled: true, entitled: true };
check('switch off: every feature unlocked', ALL.every(f => isUnlocked(f, off)));
check('switch on and subscribed: every feature unlocked', ALL.every(f => isUnlocked(f, paid)));
check('switch on, not subscribed: Plus features locked', plusFeatures().every(f => !isUnlocked(f, free)));
check('switch on, not subscribed: free features stay open',
  ALL.filter(f => FEATURES[f].tier === 'free').every(f => isUnlocked(f, free)));
check('the default split puts the deeper analysis in Plus',
  ['chances', 'tests', 'timing', 'report', 'coach'].every(f => FEATURES[f as Feature].tier === 'plus'));
const moved: Record<Feature, FeatureInfo> = { ...FEATURES, report: { ...FEATURES.report, tier: 'free' } };
check('changing one tier in the table moves the feature', isUnlocked('report', free, moved) && !plusFeatures(moved).includes('report'));
// Nothing that holds or shows logged data can be named as a Feature.
const DATA = ['logs', 'log', 'backup', 'export', 'import', 'delete', 'scan', 'allergies', 'results', 'diary', 'weights', 'body'];
check('no data feature is gateable', DATA.every(d => !(d in FEATURES)), ALL.join(', '));

// --- Prices ---------------------------------------------------------------
check('at least one price variant', PRICE_VARIANTS.length > 0);
check('variant ids are unique', new Set(PRICE_VARIANTS.map(v => v.id)).size === PRICE_VARIANTS.length);
check('prices are positive and yearly is cheaper than 12 months',
  PRICE_VARIANTS.every(v => v.monthly > 0 && v.yearly > 0 && v.yearly < v.monthly * 12));
const three = [
  { id: 'x', monthly: 1, yearly: 10, currency: 'USD' },
  { id: 'y', monthly: 2, yearly: 20, currency: 'USD' },
  { id: 'z', monthly: 3, yearly: 30, currency: 'USD' },
];
check('pickVariant spreads [0,1) evenly',
  pickVariant(0, three).id === 'x' && pickVariant(0.34, three).id === 'y' && pickVariant(0.99, three).id === 'z');
check('pickVariant clamps out-of-range numbers', pickVariant(1, three).id === 'z' && pickVariant(-1, three).id === 'x');
check('variantById finds a kept variant, not a dropped one', variantById('y', three)?.monthly === 2 && variantById('q', three) === undefined);
check('yearly saving', yearlySaving({ id: 't', monthly: 5, yearly: 30, currency: 'USD' }) === 50);
check('price format', fmtPrice(4.99, 'USD', 'en-US') === '$4.99', fmtPrice(4.99, 'USD', 'en-US'));

// --- Interest events --------------------------------------------------------
const ev = (kind: InterestEvent['kind'], screen: number, extra: Partial<InterestEvent> = {}): InterestEvent =>
  ({ kind, at: screen + 1, screen, variant: 'a', source: 'chances', ...extra });
const log: InterestEvent[] = [
  ev('shown', 1), ev('tap', 1, { plan: 'yearly' }), ev('tap', 1, { plan: 'monthly' }), ev('closed', 1),
  ev('shown', 2, { source: 'menu' }), ev('closed', 2, { source: 'menu' }),
  ev('shown', 3, { variant: 'b' }), ev('tap', 3, { variant: 'b', plan: 'monthly' }),
  ev('shown', 4, { variant: 'b', source: 'report' }),
];
const s = interestSummary(log);
check('counts showings', s.shown === 4, String(s.shown));
check('counts showings with a tap once each', s.tapped === 2, String(s.tapped));
check('tap rate', s.rate === 0.5);
check('by variant', s.byVariant.a.shown === 2 && s.byVariant.a.tapped === 1 && s.byVariant.b.shown === 2 && s.byVariant.b.tapped === 1);
check('by source', s.bySource.chances.shown === 2 && s.bySource.chances.tapped === 2 && s.bySource.menu.tapped === 0);
check('first tap of a showing decides the plan', s.byPlan.yearly === 1 && s.byPlan.monthly === 1);
check('no showings: rate is null', interestSummary([]).rate === null);
check('parse drops bad rows', parseEvents([...log, { kind: 'buy' }, null, 'x', { ...ev('tap', 9), plan: 'weekly' }]).length === log.length);
check('parse of non-array is empty', parseEvents({}).length === 0 && parseEvents(undefined).length === 0);
let capped: InterestEvent[] = [];
for (let i = 0; i < MAX_EVENTS + 20; i++) capped = addEvent(capped, ev('shown', i));
check('events are capped, keeping the newest', capped.length === MAX_EVENTS && capped[0].screen === 20);

// --- Billing placeholder ----------------------------------------------------
check('no product IDs are set', Object.values(PRODUCT_IDS).every(id => id === null));
check('the app uses the no-billing provider', getBillingProvider() === noBilling);
const run = async () => {
  check('no-billing sells nothing', !(await noBilling.available()) && (await noBilling.products()).length === 0);
  const r = await noBilling.purchase('yearly');
  check('no-billing purchase is refused as unavailable', !r.ok && r.reason === 'unavailable');
  check('no-billing never restores or reports a subscription', (await noBilling.restore()) === null && (await noBilling.current()) === null);
};

const now = 1_800_000_000_000;
check('entitlement parse rejects junk', parseEntitlement({ active: true }) === null && parseEntitlement(null) === null
  && parseEntitlement({ active: true, source: 'web', checkedAt: now }) === null);
const ent = parseEntitlement({ active: true, source: 'play', productId: 'p', expiresAt: now + 1000, checkedAt: now });
check('entitlement parse keeps a good row', ent !== null && ent.productId === 'p');
check('active entitlement counts', isEntitled(ent, now));
check('expired entitlement does not', !isEntitled(ent, now + 2000));
check('inactive entitlement does not', !isEntitled({ active: false, source: 'play', checkedAt: now }, now));
check('missing entitlement does not', !isEntitled(null, now));

run().then(() => {
  if (failures) { console.error(`\n${failures} failing`); process.exit(1); }
  console.log('\nAll paywall tests pass');
});
