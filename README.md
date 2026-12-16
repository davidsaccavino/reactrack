# ReacTrack

Scan store-bought foods, log adverse reactions, and let an on-device model
learn which ingredients you react to — then get flagged at scan time before
you buy or eat.

**All data stays on-device** (IndexedDB). No accounts, no server, no
cross-user aggregation.

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173  (camera works on localhost)
npm run build      # production bundle in dist/
```

`npx tsx test/inference.test.ts` runs the synthetic-data validation of the
inference engine (attribution, trigger recovery, confounder rejection,
cold-start gating, mass estimation, trigger mapping).

## Deploying

The camera API requires HTTPS (localhost is exempt), so it must be hosted —
`file://` and plain HTTP won't scan.

### GitHub Pages (included, zero config)

`.github/workflows/deploy.yml` builds, runs the test suite, and publishes on
every push to `main`.

```bash
git init -b main && git add -A && git commit -m "ReacTrack MVP"
gh repo create reactrack --private --source=. --push
# then: repo Settings → Pages → Source: "GitHub Actions"
```

Live at `https://<user>.github.io/<repo>/`. The workflow sets `BASE_PATH`
from the repo name, so asset URLs and the service-worker scope follow the
subpath automatically — nothing to edit, and renaming the repo just works.
A private repo needs GitHub Pro for Pages; public is free.

> On `<user>.github.io` every one of your Pages projects shares one origin,
> which means they share IndexedDB. Your logs aren't reachable by other
> people, but any other app you host there could read them. For health data
> a custom domain (or a dedicated `<name>.github.io` repo) isolates it
> properly.

### Anywhere else

Netlify / Vercel / Cloudflare Pages: point at the repo, build `npm run
build`, output `dist/`. Leave `BASE_PATH` unset — it defaults to `/`.

Once served over HTTPS, "Add to Home Screen" installs it as a PWA (manifest
+ service worker included; app shell works offline, lookups need network).

## Native app (Capacitor)

The same code ships as an Android and iOS app through
[Capacitor](https://capacitorjs.com) (`android/`, `ios/`,
`capacitor.config.json`). Needs Node 24 or newer (Capacitor CLI 9).

```bash
npm install
npm run build && npx cap sync      # copy the web build + plugins into android/ and ios/
npx cap open android               # Android Studio; or: cd android && ./gradlew assembleDebug
npx cap open ios                   # Xcode, on a Mac (runs `pod install` on sync)
```

CI builds a debug APK on every pull request and attaches it to the run as
`reactrack-debug-apk`, so you can sideload it without Android Studio.

What the native build changes:

- **Scanning** uses Google ML Kit (`@capacitor-mlkit/barcode-scanning`)
  through its own scanner screen: the Google code scanner on Android (no
  camera permission; the module comes from Google Play services and
  downloads on first use for sideloaded builds), ML Kit on iOS. The web
  build keeps `BarcodeDetector`/ZXing.
- **Storage**: IndexedDB stays the working store, and every table is also
  saved to JSON files in the app's private storage (two alternating files
  per table, so a crash mid-write can't lose the last good copy). If the OS
  ever clears the web view's storage, the app restores from those files on
  the next launch. SQLite was the first choice, but the maintained SQLite
  plugin is Swift Package Manager-only on iOS while ML Kit ships only for
  CocoaPods, so they can't share one iOS project. Uninstalling the app
  removes both copies; export regularly. To move logs from the web version,
  export there and import the file in the app (the format is unchanged).
- **Export** opens the system share sheet (save to Files/Drive, email…).
- **Check-in reminder**: optional daily local notification (Settings → Data)
  on days you haven't checked in yet; tapping it opens the Log tab.
- **Open Food Facts** requests go through Capacitor's native HTTP client
  with `User-Agent: ReacTrack/<version> (<contact>)`, as OFF asks. Set the
  contact in `src/lib/appInfo.ts` (`OFF_CONTACT`) before you ship.
- No service worker in the app (its files ship inside the app).

The iOS project uses CocoaPods because ML Kit requires it; it has not been
built yet (that needs a Mac with Xcode).

## How it works

**Scan → product.** Camera barcode scanning uses the native
`BarcodeDetector` API (Chrome/Android) with a ZXing fallback (iOS Safari,
Firefox), plus manual digit entry. The barcode is looked up in Open Food
Facts (v2 API): ingredients (taxonomized), allergen tags, nutriments,
serving size. Products not in OFF can be entered by hand from the label;
everything is cached locally.

> Note: OFF was verified against its documented API schema, not called live
> from the build sandbox (its egress proxy blocks the domain). The API is
> CORS-enabled and widely used from browsers; if you ever see 403s in
> production, OFF asks apps to identify themselves — add
> `?app_name=reactrack` or route through a tiny proxy.

**Ingredient mass estimation** (`src/lib/massEstimate.ts`). Labels order
ingredients by descending weight (FDA 21 CFR 101.4 / EU 1169/2011). OFF's
own `percent_estimate` is used when present; otherwise a rank model
distributes mass with Zipf-like decay, with *anchor ingredients* pinned to
typical fractions — salt ~1.2%, leavening ~1.5%, preservatives ~0.1%,
flavors/colors/vitamins trace — then projects onto the monotonic
label-order constraint and renormalizes. Rough by design; the model only
uses doses through two coarse tiers, so rank errors mostly wash out.

**Trigger groups** (`src/lib/triggers.ts`). Raw ingredient strings are too
sparse to learn from, so ingredients map to ~44 canonical groups: the major
allergens (via OFF allergen tags + text patterns), FODMAP classes
(fructose, polyols, fructans, GOS, garlic/onion), additive classes
(carrageenan, gums, emulsifiers, MSG, nitrites, benzoates, sulfites, azo
dyes, artificial sweeteners…), and pharmacologically active foods
(histamine-rich/fermented, caffeine, cocoa). Evidence accumulates per
group across products.

**Logging.** "I ate this" records a meal (with an editable time) and its
per-group gram exposures for the portion. Meals you didn't scan can be
logged from the Log tab: their ingredients are unknown, so they never count
for or against a group, but they take their share of the blame for a
symptom that follows them. Symptoms are logged with severity and onset
time. An end-of-day check-in ("did you log all of today's symptoms?")
marks a day as complete; only checked-in days count as evidence, so a
forgotten log isn't read as a symptom-free day. Days before the first
check-in are treated as complete.

**Inference** (`src/lib/inference.ts`, run in a Web Worker):

- Symptoms are split into classes (gut, skin, headache/fatigue, other) and
  each class is tested on its own.
- Each symptom spreads credit over the meals before it, weighted by a
  time-since-eating curve that peaks at the symptom's typical onset
  (hives 0.15–3 h … constipation 8–48 h) and by severity.
- For every group (and a "larger amounts" version of it, cut at your
  median dose), the score is a two-sample z of credit for meals with
  vs. without the group.
- One family-wise check covers all groups at once: symptom days are
  shifted circularly against meal days (all shifts, or 199 of them), and a
  group is a suspect only if its z beats the maximum z across groups in at
  least 95% of shifts. Day-level shifts keep each day's meals and each
  day's symptoms intact, so streaks (a stomach bug) don't fake a pattern.
- After the strongest suspect, the rest are re-tested without the meals
  that contain it (up to 3 suspects). Groups you almost never eat apart are
  reported as one set, since the logs can't separate them.
- Nothing is named before 20 days, 20 scanned meals and 3 symptoms; with
  fewer shifts than that a 5% check isn't possible.

The scan verdict is "high" only when the product contains a whole suspect
(set) in at least half the smallest amounts that were followed by symptoms
before; smaller amounts and partial sets get "caution". A product without
suspects is "low", which means untested, not cleared.

**Tests.** `npm test` runs engine unit tests, a 287-string ingredient
mapping corpus, and rate tests over 200 simulated users per scenario
(`test/sim/`): with no trigger, 3.5% of users get any suspect at 30 days
(5.5% at 90); a planted milk trigger is found in 100% at 30 days.

**Storage.** Data stays in IndexedDB on the device. The app asks the
browser to keep it (`navigator.storage.persist()`), shows whether it was
granted, and reminds you to export every two weeks. When the ingredient
mapping changes (`MAPPING_VERSION`), stored products and meals are
re-derived on startup; exports carry the mapping version and older files
are re-derived on import.

## Roadmap / upgrade paths

- **App store**: the Capacitor projects exist (see Native app). Still to do
  for a store release: signing keys, store listings, app icons and splash
  screens (`@capacitor/assets` can generate them).
- **OCR fallback**: photograph the label → Tesseract.js or a cloud OCR →
  feed text into the existing `productFromManualEntry`.
- **Better model, later**: with months of data, a hierarchical dose-response
  model (per-group dose curves with partial pooling across symptom types)
  could replace the two dose tiers.
- **Sharing with testers**: JSON export/import exists (Settings). For a
  hosted multi-user version, add auth + per-user storage; keep models
  per-user.

## Honest limitations

- Observational logs confound: sleep, stress, meal combinations, dose
  timing. Suspicions are leads, not diagnoses — confirm with elimination
  under medical guidance.
- Not a safety device for IgE-type allergies (hives/swelling/anaphylaxis
  risk belongs with an allergist).
- Mass estimates are ±rough; OFF data quality varies by product/region.
