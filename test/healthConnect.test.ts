// Tests for weigh-ins from Health Connect (src/lib/healthConnect.ts), the
// Android manifest's permission list, and the privacy page Health Connect shows.
// Run: npx tsx test/healthConnect.test.ts
process.env.TZ = 'America/New_York';

import { existsSync, readFileSync } from 'node:fs';
import {
  healthConnectBuilt,
  addSkipped, autoSyncDue, availabilityProblem, AUTO_SYNC_MS, parseHealthConnect, planImport, SKIP_KEEP_DAYS,
  type WeightSample,
} from '../src/lib/healthConnect';
import { isWeightEntry, type WeightEntry } from '../src/lib/energy';
import { parseBundle } from '../src/db';
import { privacyHtml } from '../src/lib/privacyHtml';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

const kg = (value: number, startDate: string, platformId?: string): WeightSample => ({ value, unit: 'kilogram', startDate, platformId });
const hand = (day: string, k: number): WeightEntry => ({ day, kg: k, at: 1 });
const TODAY = '2026-12-18';

// ---------- which readings become weigh-ins ----------
{
  const p = planImport([
    kg(80.4, '2026-12-10T12:30:00Z', 'a'),      // 7:30 in New York
    kg(81.2, '2026-12-10T23:00:00Z', 'b'),      // same local day, later
    kg(80.0, '2026-12-11T03:00:00Z', 'c'),      // still Dec 10 in New York (10 pm)
    kg(79.9, '2026-12-12T13:00:00Z', 'd'),
  ], [], [], TODAY);
  check('one weigh-in per local day', p.put.length === 2, JSON.stringify(p.put.map(w => w.day)));
  check('earliest reading of the day counts', p.put[0].day === '2026-12-10' && p.put[0].kg === 80.4 && p.put[0].hcId === 'a');
  check('days use the phone\'s time zone', !p.put.some(w => w.day === '2026-12-11'));
  check('imported weigh-ins are marked', p.put.every(w => w.source === 'healthConnect') && p.put.every(isWeightEntry));
  check('measurement time kept', p.put[0].at === Date.parse('2026-12-10T12:30:00Z'));
}
{
  const p = planImport([kg(80.4, '2026-12-10T12:00:00Z'), kg(79, '2026-12-11T12:00:00Z')], [hand('2026-12-10', 82)], [], TODAY);
  check('a hand weigh-in is never replaced', p.put.length === 1 && p.put[0].day === '2026-12-11' && p.keptHand === 1);
}
{
  const s = kg(80.4, '2026-12-10T12:00:00Z', 'x');
  const first = planImport([s], [], [], TODAY).put;
  check('same reading again changes nothing', planImport([s], first, [], TODAY).put.length === 0);
  const corrected = planImport([kg(80.1, '2026-12-10T12:00:00Z', 'x')], first, [], TODAY).put;
  check('a corrected reading updates the imported day', corrected.length === 1 && corrected[0].kg === 80.1);
}
{
  const p = planImport([kg(80.4, '2026-12-10T12:00:00Z')], [], ['2026-12-10'], TODAY);
  check('a deleted imported day stays deleted', p.put.length === 0 && p.keptDeleted === 1);
  const h = planImport([kg(80.4, '2026-12-10T12:00:00Z')], [hand('2026-12-10', 82)], ['2026-12-10'], TODAY);
  check('hand weigh-in on a deleted day is left alone', h.put.length === 0);
}
{
  const p = planImport([
    { value: 80400, unit: 'gram', startDate: '2026-12-01T12:00:00Z' },
    kg(5, '2026-12-02T12:00:00Z'),
    kg(Number.NaN, '2026-12-03T12:00:00Z'),
    { value: 180, unit: 'pound', startDate: '2026-12-04T12:00:00Z' },
    kg(80, 'not a date'),
    kg(80, '2026-12-20T12:00:00Z'),            // after today: wrong clock
  ], [], [], TODAY);
  check('grams converted, impossible or unknown readings left out', p.put.length === 1 && p.put[0].kg === 80.4, JSON.stringify(p.put));
  check('rounded to 10 g like hand weigh-ins', planImport([kg(80.123456, '2026-12-01T12:00:00Z')], [], [], TODAY).put[0].kg === 80.12);
}

// ---------- settings ----------
{
  const s = parseHealthConnect(undefined);
  check('off by default', s.enabled === false && s.skipped.length === 0 && s.problem === undefined);
  const t = parseHealthConnect({ enabled: true, lastSyncAt: 5, problem: 'denied', skipped: ['2026-12-01', 'nope', 3] });
  check('settings parsed, bad entries dropped', t.enabled && t.lastSyncAt === 5 && t.problem === 'denied' && t.skipped.length === 1);
  check('unknown problem dropped', parseHealthConnect({ problem: 'boom' }).problem === undefined);
  check('update reason recognised', availabilityProblem('Health Connect needs an update.') === 'needsUpdate'
    && availabilityProblem('Health Connect is unavailable on this device.') === 'notInstalled' && availabilityProblem(undefined) === 'notInstalled');
  const sk = addSkipped(['2026-01-01', '2026-12-01'], '2026-12-10', TODAY);
  check(`skipped days older than ${SKIP_KEEP_DAYS} days are forgotten`, sk.join() === '2026-12-01,2026-12-10', sk.join());
  check('skipped days not repeated', addSkipped(['2026-12-10'], '2026-12-10', TODAY).length === 1);
  const on = parseHealthConnect({ enabled: true, lastSyncAt: 1000 });
  check('auto sync waits 15 minutes', !autoSyncDue(on, 1000 + AUTO_SYNC_MS - 1) && autoSyncDue(on, 1000 + AUTO_SYNC_MS));
  check('no auto sync when off', !autoSyncDue(parseHealthConnect({ enabled: false }), 1e15));
  check('first auto sync runs at once', autoSyncDue(parseHealthConnect({ enabled: true }), 0));
}

// ---------- backups keep where a weigh-in came from ----------
{
  const w: WeightEntry = { day: '2026-12-10', kg: 80.4, at: 2, source: 'healthConnect', hcId: 'a' };
  check('imported weigh-in is a valid entry', isWeightEntry(w));
  check('unknown source rejected', !isWeightEntry({ ...w, source: 'fitbit' }));
  const b = parseBundle({ version: 2, products: [], eats: [], reactions: [], checkins: [], weights: [w, hand('2026-12-11', 81)] });
  check('export keeps the source', b.weights?.[0].source === 'healthConnect' && b.weights?.[1].source === undefined);
}

// ---------- Android manifest: weight only ----------
{
  const manifest = readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
  const health = [...manifest.matchAll(/<uses-permission android:name="(android\.permission\.health\.[A-Z_0-9]+)"( tools:node="remove")?/g)];
  const kept = health.filter(m => !m[2]).map(m => m[1]);
  check('only READ_WEIGHT is kept', kept.join() === 'android.permission.health.READ_WEIGHT', kept.join());
  const plugin = 'node_modules/@capgo/capacitor-health/android/src/main/AndroidManifest.xml';
  if (existsSync(plugin)) {
    const theirs = [...readFileSync(plugin, 'utf8').matchAll(/android:name="(android\.permission\.health\.[A-Z_0-9]+)"/g)].map(m => m[1]);
    const removed = new Set(health.filter(m => m[2]).map(m => m[1]));
    const missed = theirs.filter(p => p !== 'android.permission.health.READ_WEIGHT' && !removed.has(p));
    check('every other permission the plugin declares is removed', missed.length === 0, missed.join());
  } else {
    console.log('SKIP  plugin manifest check (node_modules not installed)');
  }
}

// ---------- iOS leaves the plugin out (HealthKit isn't used) ----------
{
  const config = JSON.parse(readFileSync('capacitor.config.json', 'utf8'));
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const ios: string[] = config.ios?.includePlugins ?? [];
  const native = Object.keys(pkg.dependencies).filter(d => /^@capacitor(-mlkit)?\//.test(d)
    && !['@capacitor/core', '@capacitor/android', '@capacitor/ios'].includes(d));
  check('iOS build leaves out the Health Connect plugin', !ios.includes('@capgo/capacitor-health'));
  const missing = native.filter(d => !ios.includes(d));
  check('iOS build keeps every other plugin (add new ones to ios.includePlugins)', missing.length === 0, missing.join());
}

// ---------- build switch (VITE_HEALTH_CONNECT=off) ----------
{
  check('included when the switch is unset', healthConnectBuilt(undefined) && healthConnectBuilt(''));
  check('included for anything but off', healthConnectBuilt('on') && healthConnectBuilt('1'));
  check('left out with off', !healthConnectBuilt('off') && !healthConnectBuilt(' OFF '));
  const gradle = readFileSync('android/app/build.gradle', 'utf8');
  check('gradle reads the same switch', gradle.includes("System.getenv('VITE_HEALTH_CONNECT')"));
  const off = readFileSync('android/app/src/noHealthConnect/AndroidManifest.xml', 'utf8');
  check('off build removes READ_WEIGHT', /android\.permission\.health\.READ_WEIGHT"\s+tools:node="remove"/.test(off));
}

// ---------- privacy page ----------
{
  const md = readFileSync('docs/PRIVACY.md', 'utf8');
  const html = readFileSync('public/privacypolicy.html', 'utf8');
  check('privacy page is current (npx tsx scripts/privacy-html.ts)', html === privacyHtml(md));
  check('privacy page covers Health Connect', /<h2>Health Connect \(Android\)<\/h2>/.test(html));
  check('privacy page escapes and links', privacyHtml('A [b](https://x.y) & <c> **d**').includes('<p>A <a href="https://x.y">b</a> &amp; &lt;c&gt; <b>d</b></p>'));
}

if (failures) { console.error(`\n${failures} failed`); process.exit(1); }
console.log('\nAll Health Connect tests passed');
