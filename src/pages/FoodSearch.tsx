import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, noteUserWrite } from '../db';
import type { EatEvent, Recipe, RecipeItem } from '../types';
import { fmtTime } from '../hooks';
import {
  foodExposures, roughGroups,
  amountText, defaultAmount, fmtAmount, foodMeal, foodNutrients, gramsFor, loadFoods, measures, parseAmount, personalBoost,
  recipeItem, recipeMeal, recipeTotals, searchFoods, tokens, type FoodIndex, type GenericFood,
} from '../lib/foods';
import { fmtKcal } from '../lib/nutrition';
import { celebrate, haptic } from '../lib/feel';
import Icon from '../components/Icon';

type Unit = 'lb' | 'kg';
type Picked = { kind: 'food'; food: GenericFood } | { kind: 'recipe'; recipe: Recipe & { id: number } };

const QUICK_AMOUNTS = [0.5, 1, 1.5, 2];
const MAX_HITS = 20;

/**
 * Search USDA generic foods and saved meals, pick an amount, and log it or
 * put it on a plate. A plate can be logged at once or saved as a meal.
 */
export function FoodSearch({ time, cooked, weightUnit, eats, onDone }: {
  time: () => number; weightUnit: Unit; eats: readonly EatEvent[]; onDone: () => void;
  // leftovers: when the food was cooked, for a meal eaten at t (undefined when fresh)
  cooked?: (t: number) => number | undefined;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState<FoodIndex | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [amount, setAmount] = useState('1');
  const [unit, setUnit] = useState('');
  const [plate, setPlate] = useState<RecipeItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [mealName, setMealName] = useState('');
  const [servings, setServings] = useState('1');
  const logBtn = useRef<HTMLButtonElement>(null);
  const plateBtn = useRef<HTMLButtonElement>(null);
  const recipes = useLiveQuery(() => db.recipes.toArray(), []) as (Recipe & { id: number })[] | undefined;

  const startLoad = () => {
    if (index || loadError) return;
    loadFoods().then(setIndex, e => setLoadError(String(e instanceof Error ? e.message : e)));
  };

  const boost = useMemo(() => personalBoost(eats), [eats]);
  const hits = useMemo(
    () => (index && query.trim() ? searchFoods(index, query, boost, MAX_HITS) : []),
    [index, query, boost],
  );
  const savedHits = useMemo(() => {
    const all = (recipes ?? []).slice().sort((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt));
    const q = tokens(query);
    if (!q.length) return all;
    return all.filter(r => { const words = tokens(r.name); return q.every(w => words.some(x => x.startsWith(w))); });
  }, [recipes, query]);

  const pickFood = (food: GenericFood) => {
    haptic();
    const d = defaultAmount(food, eats, weightUnit);
    setPicked({ kind: 'food', food }); setAmount(fmtAmount(d.amount)); setUnit(d.unit);
  };
  const pickRecipe = (recipe: Recipe & { id: number }) => {
    haptic();
    const last = eats.find(e => e.food?.source === 'recipe' && e.food.id === String(recipe.id));
    setPicked({ kind: 'recipe', recipe }); setAmount(fmtAmount(last?.food?.amount ?? 1)); setUnit('serving');
  };

  const amt = parseAmount(amount);
  const amountOk = Number.isFinite(amt) && amt > 0 && amt < 10_000;
  const preview = !picked || !amountOk ? null
    : picked.kind === 'food'
      ? { grams: gramsFor(picked.food, amt, unit), n: foodNutrients(picked.food, gramsFor(picked.food, amt, unit)) }
      : (() => { const m = recipeMeal(picked.recipe, amt, 0); return { grams: m.portionGrams, n: m.nutrition! }; })();

  const logPicked = async () => {
    if (!picked || !amountOk) return;
    const t = time();
    const meal = withCooked(picked.kind === 'food' ? foodMeal(picked.food, amt, unit, t) : recipeMeal(picked.recipe, amt, t), cooked?.(t));
    const id = await db.eats.add(meal);
    if (picked.kind === 'recipe') await db.recipes.update(picked.recipe.id, { lastUsedAt: t });
    await noteUserWrite();
    celebrate(logBtn.current, `Logged ${meal.productName} at ${fmtTime(t)}`, async () => { await db.eats.delete(id); await noteUserWrite(); });
    setPicked(null); setQuery('');
    setTimeout(onDone, 750);
  };

  const addToPlate = () => {
    if (!picked || picked.kind !== 'food' || !amountOk) return;
    haptic();
    setPlate(p => [...p, recipeItem(picked.food, amt, unit)]);
    setPicked(null); setQuery('');
  };

  const logPlate = async () => {
    if (!plate.length) return;
    const t = time();
    // Each food is its own entry, so each keeps its own amount and trigger groups.
    const ids = await db.eats.bulkAdd(plate.map(it => withCooked(plateMeal(it, t), cooked?.(t))), { allKeys: true }) as number[];
    await noteUserWrite();
    celebrate(plateBtn.current, `Logged ${plate.length} foods at ${fmtTime(t)}`, async () => { await db.eats.bulkDelete(ids); await noteUserWrite(); });
    setPlate([]);
    setTimeout(onDone, 750);
  };

  const savePlate = async () => {
    const n = parseAmount(servings);
    if (!plate.length || !mealName.trim() || !(n > 0)) return;
    await db.recipes.add({ name: mealName.trim(), servings: n, items: plate, createdAt: Date.now() });
    await noteUserWrite();
    haptic('success');
    setSaving(false); setMealName(''); setServings('1');
  };

  const deleteRecipe = async (r: Recipe & { id: number }) => {
    if (!confirm(`Delete the saved meal "${r.name}"? Meals you already logged stay in your log.`)) return;
    await db.recipes.delete(r.id);
    await noteUserWrite();
    setPicked(null);
  };

  const plateTotal = plate.length ? recipeTotals(plate) : null;
  const showSaved = savedHits.length > 0 && (!!query.trim() || !picked);

  return (
    <div className="card food-search">
      <div className="card-head">
        <span className="card-icon meal"><Icon name="search" size={20} /></span>
        <h3>Search foods</h3>
      </div>
      <input className="food-query" type="search" value={query} placeholder="e.g. banana, oatmeal, cheeseburger"
        onFocus={startLoad} onChange={e => { startLoad(); setQuery(e.target.value); setPicked(null); }}
        aria-label="Search generic foods and saved meals" enterKeyHint="search" />

      {picked && preview && (
        <AmountPicker picked={picked} amount={amount} unit={unit} weightUnit={weightUnit}
          grams={preview.grams} kcal={preview.n.kcal} protein={preview.n.protein} fat={preview.n.fat} carbs={preview.n.carbs}
          onAmount={setAmount} onUnit={setUnit} onClose={() => setPicked(null)}
          onDelete={picked.kind === 'recipe' ? () => { void deleteRecipe(picked.recipe); } : undefined}>
          <div className="food-pick-actions">
            <button ref={logBtn} className="primary" disabled={!amountOk} onClick={logPicked}>
              Log {fmtKcal(preview.n.kcal)} kcal
            </button>
            {picked.kind === 'food' && (
              <button className="secondary" disabled={!amountOk} onClick={addToPlate}>Add to plate</button>
            )}
          </div>
        </AmountPicker>
      )}
      {picked && !preview && (
        <AmountPicker picked={picked} amount={amount} unit={unit} weightUnit={weightUnit}
          onAmount={setAmount} onUnit={setUnit} onClose={() => setPicked(null)}>
          <div className="muted small">Type an amount, like 1, 1½ or 150.</div>
        </AmountPicker>
      )}

      {showSaved && !picked && (
        <>
          <div className="field-label">Your saved meals</div>
          <div className="food-results">
            {savedHits.slice(0, query.trim() ? 5 : 8).map(r => {
              const tot = recipeTotals(r.items);
              return (
                <button key={r.id} className="food-hit" onClick={() => pickRecipe(r)}>
                  <span className="fh-name">{r.name}</span>
                  <span className="fh-meta">{fmtKcal(tot.nutrition.kcal / Math.max(1, r.servings))} kcal per serving · {r.items.length} {r.items.length === 1 ? 'food' : 'foods'}</span>
                </button>
              );
            })}
          </div>
        </>
      )}

      {!picked && query.trim() !== '' && (
        loadError ? <div className="notice">Couldn't open the food list: {loadError}</div>
          : !index ? <div className="muted small food-status">Loading foods…</div>
            : hits.length === 0 ? <div className="muted small food-status">No generic food matches “{query.trim()}”. Try fewer words, or scan the package.</div>
              : (
                <div className="food-results">
                  {hits.map(({ food }) => {
                    const d = defaultAmount(food, eats, weightUnit);
                    const g = gramsFor(food, d.amount, d.unit);
                    return (
                      <button key={food.id} className="food-hit" onClick={() => pickFood(food)}>
                        <span className="fh-name">{food.name}</span>
                        <span className="fh-meta">{amountText(d.amount, d.unit)} · {fmtKcal(foodNutrients(food, g).kcal)} kcal</span>
                      </button>
                    );
                  })}
                </div>
              )
      )}

      {plate.length > 0 && plateTotal && (
        <div className="plate">
          <div className="field-label">On your plate · {fmtKcal(plateTotal.nutrition.kcal)} kcal</div>
          {plate.map((it, i) => (
            <div key={i} className="plate-row">
              <span className="pr-name">{it.name}<span className="muted small"> · {amountText(it.amount, it.unit)} · {fmtKcal(it.nutrition.kcal)} kcal</span></span>
              <button className="icon-btn" aria-label={`Remove ${it.name}`} onClick={() => setPlate(p => p.filter((_, j) => j !== i))}>
                <Icon name="close" size={16} />
              </button>
            </div>
          ))}
          {saving ? (
            <div className="plate-save">
              <label className="field">Name this meal
                <input value={mealName} onChange={e => setMealName(e.target.value)} placeholder="e.g. Usual breakfast" autoFocus />
              </label>
              <label className="field">It makes how many servings?
                <input inputMode="decimal" value={servings} onChange={e => setServings(e.target.value)} />
              </label>
              <div className="food-pick-actions">
                <button className="primary" disabled={!mealName.trim() || !(parseAmount(servings) > 0)} onClick={savePlate}>Save meal</button>
                <button className="secondary" onClick={() => setSaving(false)}>Cancel</button>
              </div>
            </div>
          ) : (
            <div className="food-pick-actions">
              <button ref={plateBtn} className="primary" onClick={logPlate}>Log plate</button>
              <button className="secondary" onClick={() => setSaving(true)}>Save as a meal</button>
            </div>
          )}
        </div>
      )}

      <div className="muted small" style={{ marginTop: 8 }}>
        Generic foods from USDA FoodData Central. A food counts by its amount, like a scanned product: for the
        foods it contains, and as free of the ones it doesn't list.
      </div>
    </div>
  );
}

const roughRef = (groups: Record<string, number>) => { const r = roughGroups(groups); return r.length ? { rough: r } : {}; };

const withCooked = (e: EatEvent, cookedAt: number | undefined): EatEvent => (cookedAt == null ? e : { ...e, cookedAt });

/** A plate item as its own meal entry. */
function plateMeal(it: RecipeItem, t: number): EatEvent {
  return {
    barcode: `usda:${it.foodId}`, productName: it.name, timestamp: t, portionGrams: it.grams,
    exposures: foodExposures(it.groups, it.grams),
    nutrition: it.nutrition, ...(it.alcoholG ? { alcoholG: it.alcoholG } : {}),
    food: { source: 'usda', id: it.foodId, amount: it.amount, unit: it.unit, groups: { ...it.groups }, ...roughRef(it.groups), ...(it.mv ? { mv: it.mv } : {}) },
  };
}

function AmountPicker({ picked, amount, unit, weightUnit, grams, kcal, protein, fat, carbs, onAmount, onUnit, onClose, onDelete, children }: {
  picked: Picked; amount: string; unit: string; weightUnit: Unit;
  grams?: number; kcal?: number; protein?: number; fat?: number; carbs?: number;
  onAmount: (s: string) => void; onUnit: (u: string) => void; onClose: () => void; onDelete?: () => void;
  children: ReactNode;
}) {
  const name = picked.kind === 'food' ? picked.food.name : picked.recipe.name;
  const opts = picked.kind === 'food' ? measures(picked.food, weightUnit) : [];
  const unitLabel = (u: string) => (u === 'g' ? 'grams' : u === 'oz' ? 'ounces' : u);
  return (
    <div className="food-pick">
      <div className="fp-head">
        <b>{name}</b>
        <button className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button>
      </div>
      <div className="fp-row">
        <input className="fp-amount" inputMode="decimal" value={amount} aria-label="Amount"
          onChange={e => onAmount(e.target.value)} onFocus={e => e.currentTarget.select()} />
        {picked.kind === 'food'
          ? (
            <select value={unit} aria-label="Unit" onChange={e => onUnit(e.target.value)}>
              {opts.map(o => <option key={o.unit} value={o.unit}>{unitLabel(o.unit)}{o.unit !== 'g' && o.unit !== 'oz' ? ` (${Math.round(o.grams)} g)` : ''}</option>)}
            </select>
          )
          : <span className="fp-unit">{parseAmount(amount) === 1 ? 'serving' : 'servings'}</span>}
      </div>
      {unit !== 'g' && (
        <div className="chips fp-quick">
          {QUICK_AMOUNTS.map(a => (
            <button key={a} className={`chip${parseAmount(amount) === a ? ' sel' : ''}`} onClick={() => { haptic(); onAmount(fmtAmount(a)); }}>
              {fmtAmount(a)}
            </button>
          ))}
        </div>
      )}
      {kcal !== undefined && (
        <div className="muted small fp-sum">
          {grams !== undefined && grams > 0 ? `${Math.round(grams)} g · ` : ''}{fmtKcal(kcal)} kcal
          {protein !== undefined || fat !== undefined || carbs !== undefined
            ? ` · P ${Math.round(protein ?? 0)} · F ${Math.round(fat ?? 0)} · C ${Math.round(carbs ?? 0)}` : ''}
        </div>
      )}
      {children}
      {onDelete && <button className="text danger-text" onClick={onDelete}>Delete this saved meal</button>}
    </div>
  );
}
