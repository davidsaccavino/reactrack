# Release-build phone checklist

Run this on a **release** APK, not the debug one: release builds are shrunk by
R8, which can break native plugins in ways a debug build hides. Get the APK
from the Release build workflow's artifact (`reactrack-release-apk-…`) on the
pull request or from Actions > Release build > Run workflow. See
[RELEASE.md](RELEASE.md) for signing.

Note anything that fails with the phone model, Android version and what you
did. Each failure becomes a fix before testers get the build.

Until your upload key is in the repository's secrets, each run's APK has a
different throwaway key: export a backup, then uninstall the old build before
installing a new one. The "install over the old build" check needs the upload
key.

## 1. Install and first run

- [ ] Fresh install opens to the first-run allergy list; add one diagnosed and
      one suspected allergy.
- [ ] Close the app fully (swipe it away) and reopen: the list is still there.
- [ ] After the allergy list, the "How much do you want to log each day?"
      screen shows Light, Standard and Full with one accuracy line each, and
      the lines fit without cutting off on a small screen.
- [ ] Pick Light: the check-in asks only "Were you ill?", the meal sheet shows
      the quick log above scanning, the symptom sheet has no Bowel movement
      tab and a quick log has no "None of the other foods" box.
- [ ] Your data, How much you log: switch to Full; the bowel tab, all check-in
      chips and the box come back at once. Switch back to Standard: chips stay,
      bowel tab goes.
- [ ] Updating over an older install with logs skips the level screen and
      everything is shown (Full).
- [ ] About and your data shows the version number, the "not a medical device"
      line (after PR 28 is merged) and a privacy policy link that opens.
- [ ] Nothing says "Plus", shows a price or locks a feature (the paywall stays
      off in a normal build, even after PR 29 is merged).

## 2. Scanning (this is where R8 breaks things first)

- [ ] Barcode scan of three packaged foods with signal: product, ingredients
      and banner appear.
- [ ] Banner colors: red for a diagnosed allergen, amber for a suspected or
      log-linked food or a "may contain", green only when neither.
- [ ] Airplane mode, scan again: a clear offline message, no hang or crash.
- [ ] A product Open Food Facts doesn't know: the "Add the ingredient list"
      path works.
- [ ] Label photo: read an ingredient list from a real package in normal
      kitchen light; the text is close enough to use.
- [ ] Deny camera permission once: the app explains and nothing else breaks;
      allow it from Android settings and scanning works again.

## 3. Logging

- [ ] Log a meal by search (USDA list), one by scan, and one quick add; everyday
      serving amounts look sensible.
- [ ] Log a symptom; undo it from the snackbar; log it again.
- [ ] Evening check-in, including the "anything else?" chips.
- [ ] Check-in chips Stressful day, On my period and New medicine or supplement
      can be ticked and show on that day in Everything you've logged.
- [ ] Symptom sheet, Bowel movement tab: pick a type, tick Had to rush, save;
      it shows in the log list with its type, and undo removes it.
- [ ] Bowel movement tab: each of the 7 types shows a drawing beside its words,
      readable in light and dark and when selected, and nothing is cut off at
      the largest text size.
- [ ] Your days, Bowel movements: after a few logged, the 7 bars, their counts
      and the By week table match what was logged.
- [ ] Report for your doctor with bowel movements logged: page 2 has "Stool
      form on the 7-type scale" with bars and a By week table.
- [ ] Log a meal with When was it cooked? set to 2 days or more: the sheet says
      it counts as leftovers and histamine-rich food, and it saves.
- [ ] Search and log onion, garlic, apple or wheat bread, and a milk drink:
      nothing errors, and Results still fills in after a few days of logs.
- [ ] Symptom sheet: Add your own, name it (for example joint pain), pick a
      kind and how soon it starts, save; it is picked and the lookback bar
      matches the onset you chose. Log it, close the sheet, reopen it: the
      tile is still there. Take it off this list: the tile goes, the logged
      symptom keeps its name in Everything you've logged.
- [ ] Symptom sheet: tick I woke up with it; the lookback bar grows by the night
      and the time label reads When did you notice it?
- [ ] Your data, Sleep times: save a bedtime and waking time, change one, turn
      it off; the summary line follows each change.
- [ ] Check-in reminder: set it two minutes ahead, lock the phone, and log from
      the notification without opening the app fully.
- [ ] Deny notification permission: the reminder card says why and the rest
      works.

## 4. Your data

- [ ] Import `reactrack-demo-20-weeks.json` (Replace my logs): Results, How
      likely each food is, Tests that would settle it and the home summary
      fill in within a minute and don't freeze the screen.
- [ ] Results read sensibly on the demo data: egg and milk near the top, labels
      don't run into values, one "Tests that would settle it" list.
- [ ] Back up now saves to Documents/ReacTrack; Export a backup shares a file;
      Import a backup of that file restores it.
- [ ] Report for your doctor: the PDF opens, shares to email and to Files, and
      page 2 names no diseases or tests (after PR 28 is merged).
- [ ] Delete all data really empties the app (home summary says Nothing yet).

## 5. Calories, weight and Health Connect

- [ ] Turn on Calories and macros; enter height, age, activity and a goal
      weight (lose, then maintain, then gain): target and projected date change
      sensibly.
- [ ] Enter weigh-ins over two or three days; the weight trend and energy-use
      estimate appear without errors.
- [ ] In a build without Health Connect (the default from the Release build
      workflow): no Weight from Health Connect card anywhere, and weigh-ins
      typed by hand still work.
- [ ] In a build with Health Connect (Android 14+, or with the Health Connect app installed):
      turn on Weight from Health Connect, grant only weight, tap Sync now, and a
      weight from another app or a scale arrives. Turning it off and removing
      imported weigh-ins works.
- [ ] If you're shipping micronutrients (PR 30): Vitamins and minerals shows on
      Your days after a few fully logged days.

## 6. Look and feel

- [ ] Swipe between the three pages feels right; vibration isn't annoying.
- [ ] Glass bar and blur readable over light and dark content, in each Look.
- [ ] Largest system font size and display size: nothing is cut off or
      overlaps on the home summary, Results and the scan banner.
- [ ] Smallest screen you can borrow, and an older phone if possible (the app
      supports Android 8 and up).
- [ ] TalkBack reads the scan banner result and the main buttons; nothing
      depends on color alone.
- [ ] Rotate the phone during a scan and during a log sheet: nothing is lost.

## 7. Update and leave running

- [ ] With the upload key: install a newer build over the old one; every log,
      setting and the allergy list survive.
- [ ] Leave the app in the background overnight; next morning it opens to the
      right day and the reminder fired.
