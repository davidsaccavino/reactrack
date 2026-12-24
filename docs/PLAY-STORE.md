# Getting ReacTrack onto Google Play

What's done in the code, and what only you can do. Tick items off as you go.

## Done in the repo

- App icon (adaptive, with a themed monochrome layer), web icons, iOS icon and
  launch screen, all in the app's indigo palette.
- Privacy policy: [docs/PRIVACY.md](PRIVACY.md). Since the repo is public, its
  GitHub link works as the policy URL. A GitHub Pages copy looks tidier.

## Yours to do

1. **Open Food Facts contact.** Put a real email address or web page in
   `OFF_CONTACT` in `src/lib/appInfo.ts`, and the same contact at the end of
   `docs/PRIVACY.md`. Open Food Facts asks every app to send one and may block
   apps that don't.
2. **Developer account.** A Google Play developer account costs a one-time
   US$25. New personal accounts must run a closed test with at least 12 testers
   for 14 days before they can publish to everyone.
3. **Release signing key.** Make an upload key once, keep it safe, and add it
   to the repository's secrets so CI signs release builds with it. Steps are
   in [RELEASE.md](RELEASE.md). Don't commit the `.jks` file or its passwords.
   Use Play App Signing.
4. **Version.** `versionName` comes from `version` in `package.json`, and the
   Release build workflow raises `versionCode` by itself on every run.
5. **Build the bundle.** Run the Release build workflow (Actions tab). With the
   upload key in secrets it produces `reactrack-release-bundle`, the `.aab` to
   upload. Before uploading, run [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md)
   on that run's APK.
6. **Store listing.** Text below. Screenshots: at least 2 phone screenshots
   (between 320 and 3840 px on each side, 16:9 or 9:16 works). Good ones: the
   summary home, a scan result banner, the Results page, the symptom sheet.
   Also a 512×512 icon (`public/icon-512.png`) and a 1024×500 feature graphic.
7. **App content forms** in Play Console: privacy policy URL, ads (none), app
   access (no sign-in), content rating questionnaire, target audience (18+ is
   simplest), data safety (answers below), and the health apps declaration.

## Listing text (draft)

**Name:** ReacTrack

**Short description (80 characters max):**
Log meals and symptoms, find foods that bother you, check products as you shop.

**Full description:**

ReacTrack helps you spot which foods line up with how you feel.

Log a meal or scan its barcode, note symptoms when they happen, and check in
each day. ReacTrack compares the days you felt fine with the days you didn't
and shows which ingredients keep turning up, with a plain-language range of how
sure it is.

- Scan a product to see its ingredients and a warning for anything on your
  allergy list or linked to your symptoms, including "may contain" traces.
- Read an ingredient list from a photo when there's no barcode.
- See your patterns as charts that update as you log.
- Get a daily reminder and log straight from the notification.
- Make a report to take to your doctor.
- Your logs stay on your phone. No account, no ads, no tracking.

ReacTrack shows patterns in your own logs. It is not a medical device and
does not diagnose, treat, cure or prevent any disease or condition. It isn't a
substitute for medical advice; talk to your doctor about your symptoms and
before cutting out whole food groups.

## Data safety form (suggested answers)

Check each answer against the current form and Google's ML Kit data
disclosure page before you submit.

- **Does the app collect or share user data?** The app itself sends nothing
  you log. Two things to declare carefully:
  - Barcode lookups go to Open Food Facts with only the barcode and app
    name. This is a lookup, not your data, and is usually not declared.
  - Google ML Kit may send device and performance information to Google.
    Google's ML Kit data disclosure page lists what to declare for it.
- **Is data encrypted in transit?** Yes (HTTPS).
- **Can users request deletion?** Yes: uninstall, or Delete all data in the app.
- **Health and fitness data:** stays on the device, so it is not "collected"
  in Google's sense (collected means sent off the device).

## Health apps declaration

Play asks health apps to say what they do. ReacTrack is a symptom and food
diary that shows patterns; it does not diagnose or treat. The app and the
doctor report name no disease, condition, diagnostic test or diagnostic
criteria: they describe logged patterns and suggest questions for a doctor.
Naming conditions could make the app a medical device under US FDA rules, so
keep new wording to plain patterns, and keep the "not a medical device"
wording in the listing and the app. A lawyer's read before a wide release is
still worth having.

## Health Connect

ReacTrack can read weight from Health Connect (off until the user turns it on
under Your data > Weight from Health Connect). It asks for one permission,
`READ_WEIGHT`, and writes nothing. The plugin declares every Health Connect
permission it supports; all but `READ_WEIGHT` are removed in
`android/app/src/main/AndroidManifest.xml`, and CI fails if any other one
reaches the built app.

The Release build workflow leaves Health Connect out unless the run asks for
it (see [RELEASE.md](RELEASE.md#health-connect-switch)), so the closed test can
start before this declaration is approved.

Before the first upload that includes it:

1. **Health apps declaration** (Play Console > App content). Pick the
   feature that fits (weight tracking falls under Body composition) and
   justify the one data type, for example: "Reads weight so users with a
   smart scale or another app don't have to type weigh-ins. Each day's
   earliest reading becomes a weigh-in on the phone and feeds the weight
   trend and the daily energy estimate. Nothing is written to Health Connect
   or sent off the device." Google allow-lists data types per package name;
   adding or dropping a type later means submitting the form again.
2. **Privacy policy.** Google requires the policy on the store listing to be
   the same one Health Connect shows from its permission screen. The app shows
   `public/privacypolicy.html`, which is generated from `docs/PRIVACY.md`
   (`npx tsx scripts/privacy-html.ts`; a test fails if it's out of date), so
   link `docs/PRIVACY.md` (or a published copy of it) on the listing. The
   placeholder contact at its end still needs your real one.
3. **Data safety form.** Google's Health Connect page says the form must
   cover health information. Weight read from Health Connect stays on the
   phone, which by Google's definition isn't "collected"; check how the
   current form wants on-device health data declared before you submit.
4. Health Connect ships with Android 14 and later. On Android 8 to 13 users
   install "Health Connect by Android" from Play; the app's card links there.

## iOS (later)

Needs a Mac with Xcode and an Apple Developer account (US$99 a year). The icon
and launch screen are already in `ios/`.

The Health Connect plugin is kept out of the iOS build (`ios.includePlugins`
in `capacitor.config.json`), since ReacTrack doesn't use Apple Health yet and
an app that links HealthKit without using it can run into App Store review
problems. A new native plugin has to be added to that list to reach iOS; a
test checks this.
