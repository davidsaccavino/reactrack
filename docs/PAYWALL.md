# ReacTrack Plus paywall

The paywall is built but switched off. With the switch off (the default), the
app behaves exactly as it did before: every feature is open, the price screen
can't be reached, and nothing about the paywall is stored.

## The switch

It's a build setting, read once when the web code is built:

```bash
VITE_PAYWALL=on npm run build          # web build with the paywall
VITE_PAYWALL=on npm run android:build  # debug APK with the paywall
```

Any other value, or none, leaves it off. CI builds both ways and uploads two
APKs: `reactrack-debug-apk` (off) and `reactrack-debug-apk-paywall-on` (on).

## Free vs Plus

Set in one table, `FEATURES` in `src/lib/paywall/plan.ts`. Change a feature's
`tier` between `'free'` and `'plus'` to move it.

| Plus | Always free |
| --- | --- |
| How likely each food is | Logging meals, symptoms and check-ins |
| Tests that would settle it | Scanning, label photos and allergy warnings at scan time |
| When your symptoms start | The food links your logs show, with ranges and thresholds |
| Report for your doctor (PDF) | Your allergy list and what you eat |
| Calorie coach: energy estimate, goal-based target, projection | Calorie and macro totals, weigh-ins and the weight trend |
| | Every log, backup, export, import and delete |

Only analysis features can be listed in that table. Logs, backup and export
aren't features there, so nothing can gate them, and a test checks that.
Someone whose subscription ends keeps every meal, symptom, check-in and
weigh-in, can still see them in "Everything you've logged" and the diary, and
can still export them. Their saved calorie goal and body profile are kept,
and come back if they subscribe again; meanwhile the diary uses the calorie
goal typed in by hand, if there is one.

## The price screen and the price test

Opening a locked feature, or "ReacTrack Plus" in Your data, shows the price
screen. Prices come from `PRICE_VARIANTS` in `plan.ts`; the $4.99 a month and
$29.99 a year there are placeholders. Add more variants to test prices: each
install gets one at random and keeps it.

The screen records three events, on the phone only: shown, subscribe pressed
(with the plan) and closed, each with the price variant and where the screen
was opened from. While nothing is on sale, pressing subscribe charges nothing
and the screen says so at once ("isn't on sale yet, so nothing was charged").
Your data shows a one-line count of what was recorded. "Delete all data"
clears it. It isn't in backups.

These counts never leave the phone, so on their own they can't measure a tap
rate across testers. Two ways to get that number:

1. **Real purchases with a free trial.** Once billing works, Play Console
   reports trial starts and conversions. Nobody is charged during the trial.
2. **An opt-in upload of the counts.** Needs a server and a privacy policy
   update. Not built.

## Billing

The app talks to a `BillingProvider` (`src/lib/paywall/billing.ts`). The only
one today is `noBilling`: it sells nothing, takes no payment and never
unlocks anything. There are no product IDs, keys or billing libraries in the
repo. To plug one in, write a provider in its own file, fill in
`PRODUCT_IDS`, and return it from `getBillingProvider()` on Android.

## Yours to set up before charging anyone

1. **Play Console payments profile** (merchant account), linked to the
   developer account.
2. **Subscription products** in Play Console: one subscription with a monthly
   and a yearly base plan, plus a free-trial offer if you want one. Put their
   IDs in `PRODUCT_IDS`.
3. **Billing library.** RevenueCat (`@revenuecat/purchases-capacitor`) is the
   least work: it checks receipts and acknowledges purchases for you, and is
   free up to a revenue threshold. Using Google Play Billing directly needs a
   server to verify each purchase and acknowledge it within 3 days, or Google
   refunds it. Either one adds the `com.android.vending.BILLING` permission.
4. **Price screen wording for Play's subscription rules:** before it sells,
   it should state that it renews automatically, the trial terms if any, and
   how to cancel in Google Play. Add that text with the real provider.
5. **Privacy policy and Data safety form.** Purchase history goes to Google,
   and to RevenueCat if you use it (with an anonymous app user ID). Update
   `docs/PRIVACY.md` and the Play Data safety answers to say so.
6. **Terms of use** covering the subscription (a page you link from the
   price screen and the store listing).
7. **Existing users.** Decide whether people who already use the doctor
   report or the calorie coach keep them free.
