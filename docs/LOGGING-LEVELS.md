# Logging levels

People pick how much they log each day on a setup screen after the allergy
question, and can change it under Your data > How much you log. The level only
changes which questions the app asks; the engine reads whatever is logged.

| Level | Asks each day | On screen |
|---|---|---|
| Light | symptoms, each meal by tapping its main foods (or a recent meal again), one tap at the evening check-in | check-in asks only "Were you ill?"; quick log comes first on the meal sheet; no bowel tab; no "none of the other foods" box |
| Standard | adds scanning or looking up most meals, and the check-in's stress, sleep, alcohol and other chips | scanning comes first; all check-in chips |
| Full | adds every bowel movement with its stool type, and "none of the other foods were in it" on quick logs | everything, as before levels |

Installs from before levels (any logs) stay on Full without being asked. A
new install picks one before nutrition setup; Standard is preselected.

## Where the setup screen's numbers come from

`npx tsx test/measure-levels.ts 60 56` (Dec 30, 2026), simulated people in
`test/sim/levels.ts`. Each person has one planted cause or none, and is logged
three ways from the same days: same meals, same symptoms.

How each level logs in the simulation (assumptions):
- Light: 25% of meals with full ingredients and amounts, the rest quick logs of
  the foods at 5 g or more, list left open. No check-in causes, no bowel log.
- Standard: 75% scanned or looked up, 25% quick logs as above. Stress, poor
  sleep and alcohol ticked when they happen (25%, 20%, 15% of days).
- Full: as Standard, with quick logs that list every food and close the list,
  and every bowel movement logged with its stool type.
- At every level each noticed symptom is logged and every day checked in. A
  loose stool with no other symptom is logged as a symptom half the time
  without the bowel log.

Planted causes: milk (bloating, 60% of milk meals), larger amounts of milk
only (20 g or more), egg with hives, stress with stomach pain, milk with loose
stools, and none. 60 people each, 8 weeks, checked weekly from day 14.

| Cause | Light | Standard | Full |
|---|---|---|---|
| milk | 95%, day 35 | 100%, day 21 | 100%, day 21 |
| milk 20 g or more | 87%, day 28 | 98%, day 21 | 98%, day 21 |
| egg, hives | 98%, day 28 | 98%, day 28 | 100%, day 28 |
| stress | 0% | 100%, day 21 | 100%, day 21 |
| milk, loose stools | 10% | 55%, day 56 | 100%, day 21 |
| all causes: found at 8 weeks | 58% | 90% | 100% |
| all causes: day half were first named | day 42 | day 21 | day 21 |
| people with any wrong link | 7% | 7% | 6% |

Found at week 4: Light 35%, Standard 71%, Full 83%.

The setup screen shows these relative to Light: Standard finds about 1.6× as
many causes, Full about 1.7×, both usually 3 weeks sooner. Most of Light's gap
is causes it can't see at all (stress, loose stools without the bowel log); on
plain food causes it finds most of them, a week or two later.

Rerun the script and update `LEVEL_ACCURACY` in `src/lib/logLevel.ts` when the
engine changes.
