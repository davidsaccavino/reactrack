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

`npm test` runs the synthetic-data validation of the inference engine
(attribution, trigger recovery, confounder rejection, cold-start gating,
mass estimation, trigger mapping) plus the OCR label-parser suite (header
and section handling, allergen statements, sub-ingredient preservation,
mass conservation).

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

## How it works

**Scan → product.** Camera barcode scanning uses the native
`BarcodeDetector` API (Chrome/Android) with a ZXing fallback (iOS Safari,
Firefox), plus manual digit entry. The barcode is looked up in Open Food
Facts (v2 API): ingredients (taxonomized), allergen tags, nutriments,
serving size. Products not in OFF can be **photographed** — the label goes
through on-device OCR (`src/lib/ocr.ts`, Tesseract.js) and the recognized
ingredient list is parsed into the same pipeline — or typed by hand.
Everything is cached locally.

The OCR parser handles what real labels throw at it: `INGREDIENTS:` headers,
line-wrapped and hyphenated words, period-separated lists, `M|LK`-style
bar misreads, and trailing nutrition/distributor text. A `Contains: …`
allergen statement is captured and folded back into the list, while
`contains 2% or less of:` is recognized as the *ingredient separator* it
actually is — everything after it is kept, not swallowed. OCR output is
always shown in an editable box before saving, since recognition is
imperfect and the user can see the package.

Tesseract is dynamically imported, so the ~2 MB wasm core and language data
are fetched (from jsDelivr) only when someone first photographs a label —
scanning and the rest of the app stay lazy and work offline.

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
consumes log-dose, so rank errors compress.

Compound ingredients are split rather than flattened away: `emulsifier (soy
lecithin)` becomes a soy exposure, and `chocolate chips (sugar, cocoa mass,
milk fat)` yields three entries that each also inherit the parent's groups.
Only the leaves carry mass, so totals still sum to 100% with no double
counting. Trace-level entries matter — a sensitive user reacts to the 0.4%
lecithin, not just the headline ingredients — so nothing on the label is
dropped for being small, and every parsed ingredient carries a nonzero mass
so it registers as a real exposure.

**Trigger groups** (`src/lib/triggers.ts`). Raw ingredient strings are too
sparse to learn from, so ingredients map to ~44 canonical groups: the major
allergens (via OFF allergen tags + text patterns), FODMAP classes
(fructose, polyols, fructans, GOS, garlic/onion), additive classes
(carrageenan, gums, emulsifiers, MSG, nitrites, benzoates, sulfites, azo
dyes, artificial sweeteners…), and pharmacologically active foods
(histamine-rich/fermented, caffeine, cocoa). Evidence accumulates per
group across products.

**Logging.** "I ate this" records an eat event with per-group gram
exposures for the portion. Reactions are logged with symptom, severity,
and onset time; each symptom has a physiologically plausible onset window
(hives 0.15–3 h … constipation 8–48 h) used for attribution: an eat event
is labeled reactive if any reaction's window reaches back to it.

**Inference** (`src/lib/inference.ts`) — two estimators over the same
event-level dataset, retrained on-device in milliseconds whenever data
changes:

1. *Per-group counting with Jeffreys Beta(½,½) posteriors* — transparent
   and calibrated at small n. A group is called a suspect only when its
   95% credible interval on p(reaction | exposed) clears the unexposed
   baseline with enough exposures (this is the confidence gate).
2. *L2-regularized logistic regression* over log-dose features — handles
   co-occurring ingredients that 2×2 tables confound (in the synthetic
   test, gluten co-occurs with milk in every reactive meal and is
   correctly not flagged). Regularization relaxes as data grows.

The scan-time verdict combines both: LR probability vs. your baseline
rate, escalated by any high-confidence counting suspect. The model refuses
to issue verdicts until ≥10 eat events including ≥3 reactive and ≥3 clean
("Model still learning").

## Roadmap / upgrade paths

- **App store**: the codebase is Capacitor-ready — `npx cap init && npx
  cap add ios android`, then swap `src/lib/scanner.ts` for
  `@capacitor-mlkit/barcode-scanning` (one file). Everything else ships
  as-is.
- **Better OCR**: the current pass is plain Tesseract on a downscaled photo.
  Perspective correction and adaptive thresholding would help curved
  packaging; a cloud OCR would beat it on low-contrast foil labels.
- **Better model, later**: with a few hundred events, replace LR with
  gradient-boosted trees or a hierarchical Bayesian dose-response model
  (per-group logistic dose curves with partial pooling across symptom
  types). The dataset builder (`buildDataset`) already produces the right
  training frame.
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
