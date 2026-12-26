# Where FODMAP and histamine food data comes from

ReacTrack tags a food with a FODMAP subgroup or as histamine-rich when published
research names it as a source. It does not store measured FODMAP or histamine
amounts per food: the engine works from the grams the person ate, and finds
their own threshold from their logs.

## Sources

| What | Used for | Licence and limits |
| --- | --- | --- |
| USDA FoodData Central (Foundation, SR Legacy, FNDDS) | Food names, nutrients, recipe ingredients, and the measured lactose figure (nutrient 213), which decides lactose for dairy foods USDA measured | U.S. public domain (CC0). Downloaded by the `USDA food file` workflow. |
| Barrett & Gibson 2012, *Ther Adv Gastroenterol* 5:261, table 1 | Which foods are sources of excess fructose, lactose, fructans, GOS, sorbitol and mannitol | Open access. Only the food lists are used, as facts; no table is copied. |
| Gibson & Shepherd 2010, *J Gastroenterol Hepatol* 25:252 (via Cuomo et al. 2014, *World J Gastroenterol* 20:8837, table 4) | Low-lactose dairy (hard cheese, butter), more sorbitol and mannitol sources (stone fruit, avocado, lychee, snow peas, watermelon) | Food lists only. |
| Muir et al. 2009, *J Agric Food Chem* 57:554 | Fruit with more fructose than glucose: apple, pear, mango, watermelon | Food names from the abstract only. |
| Biesiekierski et al. 2011, *J Hum Nutr Diet* 24:154 | Wheat, rye and barley as fructan sources | Food categories only. |
| Yao et al. 2014, *J Hum Nutr Diet* 27 S2:263 | Sorbitol in fruit, mannitol in vegetables, absorbed differently | Cited for the split; no values used. |
| Maintz & Novak 2007, *Am J Clin Nutr* 85:1185; EFSA 2011 opinion on biogenic amines | Histamine in ripened cheese, cured meat, preserved fish, fermented foods, wine; fresh cooking advice | Food categories only. |
| Sánchez-Pérez et al. 2018, *Foods* 7:205 | Spinach, eggplant and avocado as the plant foods with most histamine; storage results vary by food | Open access (CC BY). Food names only. |

Not used: the Monash University FODMAP app and its serving ratings (proprietary),
and the SIGHI histamine food list (copyrighted, personal use only).

## Leftovers

Histamine forms in cooked food kept in the fridge, mostly fish and meat, but
how fast is not known well enough to put numbers on. So a meal marked as
cooked a day or more before counts as **leftovers** (its own group), and one
cooked two days or more before also counts as **histamine-rich**, adding to
the histamine total. Both are tested like any other food, so a person's logs
decide whether either matters for them.

## Known gaps

- Tagging is yes or no per food; a small serving of a source counts the same
  as a large one only through its grams, not through its FODMAP content.
- Excess fructose and polyols in processed products are found only when the
  label names a source (apple, pear, honey, sorbitol and so on).
- Cashews, pistachios, beetroot and Brussels sprouts are not tagged yet: the
  open sources above don't name them clearly.
