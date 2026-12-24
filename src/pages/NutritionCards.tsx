import { useRef, useState } from 'react';
import { db, noteUserWrite } from '../db';
import type { EatEvent, Product } from '../types';
import { fmtTime, foodAmountText, saveNutrition, useDailyTarget, useNutrition, useNutritionDays, type DailyTarget } from '../hooks';
import {
  fmtKcal, fmtMacro, labelLooksOff, macroShares, mealNutrients, quickAddNutrients,
  type DayTotals, type NutritionSettings,
} from '../lib/nutrition';
import { localDay } from '../lib/vizData';
import { celebrate } from '../lib/feel';
import { undoAdd } from '../lib/checkin';
import Icon, { PageHead } from '../components/Icon';
import { usePlusFeature } from '../lib/paywall/usePlus';

const emptyDay = (day: string): DayTotals =>
  ({ day, kcal: 0, protein: 0, fat: 0, carbs: 0, counted: 0, missing: 0, macrosPartial: false, allLogged: false });

/** Protein, fat and carbs as shares of calories, in one thin bar. */
export function MacroBar({ t }: { t: { protein: number; fat: number; carbs: number } }) {
  const s = macroShares(t);
  const label = `Protein ${fmtMacro(t.protein)} g, fat ${fmtMacro(t.fat)} g, carbs ${fmtMacro(t.carbs)} g`;
  return (
    <span className="macro-bar" role="img" aria-label={label}>
      <i className="m-protein" style={{ width: `${s.protein * 100}%` }} />
      <i className="m-fat" style={{ width: `${s.fat * 100}%` }} />
      <i className="m-carbs" style={{ width: `${s.carbs * 100}%` }} />
    </span>
  );
}

function MacroLegend({ t }: { t: { protein: number; fat: number; carbs: number } }) {
  return (
    <span className="macro-legend">
      <span><i className="m-protein" />Protein {fmtMacro(t.protein)} g</span>
      <span><i className="m-fat" />Fat {fmtMacro(t.fat)} g</span>
      <span><i className="m-carbs" />Carbs {fmtMacro(t.carbs)} g</span>
    </span>
  );
}

/** Home tile: calories today, or calories left when a goal is set, with the macro bar. */
export function NutritionTile({ settings, now, onClick }: { settings: NutritionSettings; now: number; onClick: () => void }) {
  const data = useNutritionDays();
  const target = useDailyTarget(settings, now);
  if (!data || target === undefined) return null;
  const today = localDay(now);
  const t = data.days.find(d => d.day === today) ?? emptyDay(today);
  const goal = target?.kcal;
  const left = goal ? goal - t.kcal : undefined;
  const macros = `${fmtMacro(t.protein)}${target?.protein ? ` of ${target.protein}` : ''} g protein · ${fmtMacro(t.fat)} g fat · ${fmtMacro(t.carbs)} g carbs`;
  if (settings.hideCalories) {
    return (
      <button className="tile card tile-wide" onClick={onClick}>
        <span className="tile-top"><span className="tile-icon meal"><Icon name="pie" size={16} /></span>Today's food</span>
        <b>{t.counted + t.missing === 1 ? '1 meal' : `${t.counted + t.missing} meals`}</b>
        <MacroBar t={t} />
        <span className="tile-sub">{macros}</span>
      </button>
    );
  }
  return (
    <button className="tile card tile-wide" onClick={onClick}>
      <span className="tile-top"><span className="tile-icon meal"><Icon name="pie" size={16} /></span>Calories today</span>
      <b>{left !== undefined ? (left >= 0 ? `${fmtKcal(left)} left` : `${fmtKcal(-left)} past target`) : `${fmtKcal(t.kcal)} kcal`}</b>
      <MacroBar t={t} />
      <span className="tile-sub">
        {goal ? `${fmtKcal(t.kcal)} of ${fmtKcal(goal)} kcal${target?.protein ? ` · ${fmtMacro(t.protein)} of ${target.protein} g protein` : ''}` : macros}
        {t.missing > 0 ? ` · ${t.missing} without calories` : ''}
      </span>
    </button>
  );
}

const FIRST_DAYS = 7, MORE_DAYS = 14;

/** Your days: each day's meals with their calories, and the day's totals. */
export function FoodDiary({ settings, now }: { settings: NutritionSettings; now: number }) {
  const data = useNutritionDays();
  const target = useDailyTarget(settings, now);
  const [shown, setShown] = useState(FIRST_DAYS);
  if (!data || target === undefined) return null;
  const hide = !!settings.hideCalories;
  const today = localDay(now);
  const days = data.days.some(d => d.day === today) ? data.days : [emptyDay(today), ...data.days];
  const byDay = new Map<string, EatEvent[]>();
  for (const e of data.eats) {
    const d = localDay(e.timestamp);
    byDay.set(d, [...(byDay.get(d) ?? []), e]);
  }
  return (
    <div>
      {days.slice(0, shown).map(t => {
        const meals = (byDay.get(t.day) ?? []).slice().sort((a, b) => a.timestamp - b.timestamp);
        return (
          <div key={t.day}>
            <div className="day-label">{dayName(t.day, today)}</div>
            <div className="card tight">
              <div className="diary-total">
                <div className="dt-top">
                  {hide ? <b>{meals.length === 1 ? '1 meal' : `${meals.length} meals`}</b> : <b>{fmtKcal(t.kcal)} kcal</b>}
                  {!hide && t.day === today && target ? <span className="muted small">of {fmtKcal(target.kcal)}</span> : null}
                  <span style={{ flex: 1 }} />
                  {t.allLogged && <span className="badge green"><Icon name="check" size={12} /> All logged</span>}
                </div>
                <MacroBar t={t} />
                <MacroLegend t={t} />
                {t.day === today && target?.protein ? <TargetLine target={target} t={t} hide={hide} /> : null}
                {!hide && (t.missing > 0 || t.macrosPartial) && (
                  <div className="muted small">
                    {t.missing > 0 && `${t.missing === 1 ? '1 meal has' : `${t.missing} meals have`} no calorie data, so ${t.missing === 1 ? "it isn't" : "they aren't"} counted. `}
                    {t.macrosPartial && 'Some labels gave calories but not every macro.'}
                  </div>
                )}
              </div>
              {meals.length === 0 && <div className="muted small" style={{ padding: '4px 0 8px' }}>No meals logged yet.</div>}
              {meals.map(e => <DiaryRow key={e.id} e={e} product={data.products.get(e.barcode)} hide={hide} />)}
            </div>
          </div>
        );
      })}
      {days.length > shown && (
        <button className="secondary more-btn" onClick={() => setShown(n => n + MORE_DAYS)}>Show earlier days</button>
      )}
    </div>
  );
}

/** Today's macro targets beside what's logged so far. */
function TargetLine({ target, t, hide }: { target: DailyTarget; t: DayTotals; hide: boolean }) {
  return (
    <div className="muted small">
      Targets: protein {fmtMacro(t.protein)} of {target.protein} g, fat {fmtMacro(t.fat)} of {target.fat} g, carbs {fmtMacro(t.carbs)} of {target.carbs} g
      {hide ? '' : `, ${fmtKcal(target.kcal)} kcal`}.
    </div>
  );
}

function DiaryRow({ e, product, hide }: { e: EatEvent; product?: Product; hide?: boolean }) {
  const n = mealNutrients(e, product);
  const off = !e.nutrition && !!product && !e.unscanned && !e.quick && labelLooksOff(product.nutriments ?? {});
  return (
    <div className="timeline-item">
      <div className="timeline-icon"><Icon name="meal" size={20} /></div>
      <div className="timeline-body">
        <div>{e.productName}</div>
        <div className="muted small">
          {fmtTime(e.timestamp)}
          {e.food ? ` · ${foodAmountText(e)}` : e.nutrition ? ' · quick add' : !e.unscanned && !e.quick && e.portionGrams > 0 ? ` · ${Math.round(e.portionGrams)} g` : ''}
          {n && (n.protein !== undefined || n.fat !== undefined || n.carbs !== undefined)
            ? ` · P ${fmtMacro(n.protein ?? 0)} · F ${fmtMacro(n.fat ?? 0)} · C ${fmtMacro(n.carbs ?? 0)}` : ''}
        </div>
        {off && <div className="small diary-warn"><Icon name="alert" size={14} /> These label numbers look off: the calories don't match the protein, fat and carbs.</div>}
      </div>
      {!hide && <div className="diary-kcal">{n ? <><b>{fmtKcal(n.kcal)}</b><span>kcal</span></> : <span className="muted small">no data</span>}</div>}
    </div>
  );
}

function dayName(day: string, today: string): string {
  if (day === today) return 'Today';
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const yest = new Date(); yest.setHours(0, 0, 0, 0); yest.setDate(yest.getDate() - 1);
  if (date.getTime() === yest.getTime()) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: y === new Date().getFullYear() ? undefined : 'numeric' });
}

const numOrUndef = (s: string) => (s.trim() === '' ? undefined : Number(s));

/** Meal sheet: log calories (and macros if known) when nothing fits. */
export function QuickAdd({ time, onDone }: { time: () => number; onDone: () => void }) {
  const [name, setName] = useState('');
  const [kcal, setKcal] = useState('');
  const [protein, setProtein] = useState('');
  const [fat, setFat] = useState('');
  const [carbs, setCarbs] = useState('');
  const btn = useRef<HTMLButtonElement>(null);
  const n = quickAddNutrients({ kcal: numOrUndef(kcal), protein: numOrUndef(protein), fat: numOrUndef(fat), carbs: numOrUndef(carbs) });
  const save = async () => {
    if (!n) return;
    const t = time();
    const label = name.trim() || 'Quick add';
    // No product and no ingredients: the engine treats it like any unscanned meal.
    const id = await db.eats.add({
      barcode: 'quickadd', productName: label, timestamp: t, portionGrams: 0, exposures: {}, unscanned: true, nutrition: n,
    });
    await noteUserWrite();
    celebrate(btn.current, `Added ${fmtKcal(n.kcal)} kcal at ${fmtTime(t)}`, undoAdd('eats', id));
    setName(''); setKcal(''); setProtein(''); setFat(''); setCarbs('');
    setTimeout(onDone, 750);
  };
  return (
    <div className="card">
      <div className="card-head">
        <span className="card-icon meal"><Icon name="pie" size={20} /></span>
        <h3>Quick add calories</h3>
      </div>
      <label className="field">What was it? (optional)
        <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. coffee and a muffin" />
      </label>
      <div className="quick-grid">
        <label className="field">Calories
          <input inputMode="numeric" value={kcal} onChange={e => setKcal(e.target.value)} placeholder="kcal" />
        </label>
        <label className="field">Protein
          <input inputMode="decimal" value={protein} onChange={e => setProtein(e.target.value)} placeholder="g" />
        </label>
        <label className="field">Fat
          <input inputMode="decimal" value={fat} onChange={e => setFat(e.target.value)} placeholder="g" />
        </label>
        <label className="field">Carbs
          <input inputMode="decimal" value={carbs} onChange={e => setCarbs(e.target.value)} placeholder="g" />
        </label>
      </div>
      <button ref={btn} className="primary" disabled={!n} onClick={save}>
        {n ? `Add ${fmtKcal(n.kcal)} kcal` : 'Add'}
      </button>
      <div className="muted small" style={{ marginTop: 8 }}>
        Counts toward your daily totals. With no ingredients, it doesn't count for or against any food, like a meal
        you didn't scan. Leave calories blank to work them out from the macros.
      </div>
    </div>
  );
}

/** Your data: the nutrition switch, units and an optional daily calorie goal. */
export function NutritionSettingsCard() {
  const s = useNutrition();
  const [goal, setGoal] = useState<string | null>(null);
  const coach = usePlusFeature('coach');
  if (!s) return null;
  const goalText = goal ?? (s.calorieGoal ? String(s.calorieGoal) : '');
  const saveGoal = () => {
    const v = goalText.trim() === '' ? undefined : Number(goalText);
    if (v !== undefined && !(Number.isFinite(v) && v >= 500 && v <= 10000)) return;
    void saveNutrition({ calorieGoal: v === undefined ? undefined : Math.round(v) });
    setGoal(null);
  };
  const goalBad = goalText.trim() !== '' && !(Number(goalText) >= 500 && Number(goalText) <= 10000);
  return (
    <div className="card">
      <label className="check-row" style={{ marginBottom: 8, minHeight: 44 }}>
        <input type="checkbox" checked={!!s.enabled} onChange={e => saveNutrition({ enabled: e.target.checked })} />
        <b>Track calories and macros</b>
      </label>
      <p className="muted small">
        {s.enabled
          ? 'Scanned foods add their label calories, protein, fat and carbs to each day. Food you didn\'t scan can be quick-added from the Meal button.'
          : 'Off. Turn it on to see daily calorie and macro totals from the foods you scan. Your trigger results work the same either way.'}
      </p>
      {s.enabled && <>
        <div className="field-label">Weight in</div>
        <div className="seg small">
          <button className={s.weightUnit === 'lb' ? 'sel' : ''} onClick={() => saveNutrition({ weightUnit: 'lb' })}>Pounds (lb)</button>
          <button className={s.weightUnit === 'kg' ? 'sel' : ''} onClick={() => saveNutrition({ weightUnit: 'kg' })}>Kilograms (kg)</button>
        </div>
        <p className="muted small" style={{ marginTop: -4 }}>Energy is shown in kcal. Macros are in grams, and protein targets go by your weight unit.</p>
        <label className="check-row" style={{ minHeight: 44 }}>
          <input type="checkbox" checked={!s.hideCalories} onChange={e => saveNutrition({ hideCalories: !e.target.checked })} />
          Show calories
        </label>
        <p className="muted small">Turn this off to see your foods and macros without calorie numbers.</p>
        <label className="check-row" style={{ minHeight: 44 }}>
          <input type="checkbox" checked={!s.hideWeight} onChange={e => saveNutrition({ hideWeight: !e.target.checked })} />
          Track weight
        </label>
        <p className="muted small">Weigh-ins, the energy estimate and the goal-based target. Off hides them; your weigh-ins stay saved.</p>
        {coach && s.goal && !s.hideWeight ? (
          <p className="muted small">Your daily target comes from your goal in the Body section on Your days.</p>
        ) : <>
        <label className="field">Daily calorie goal (optional)
          <input inputMode="numeric" value={goalText} placeholder="e.g. 2200"
            onChange={e => setGoal(e.target.value)} onBlur={saveGoal}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        </label>
        {goalBad && <div className="muted small" style={{ marginTop: -8, marginBottom: 8 }}>Enter a number from 500 to 10,000, or leave it blank.</div>}
        </>}
      </>}
    </div>
  );
}

/** First run, new installs only: one yes-or-no question. */
export function NutritionSetup() {
  const [saving, setSaving] = useState(false);
  const answer = async (yes: boolean) => {
    setSaving(true);
    await saveNutrition({ enabled: yes });
    setSaving(false);
  };
  return (
    <div className="setup full">
      <PageHead title="Also track calories and macros?"
        sub="ReacTrack can add up the calories, protein, fat and carbs of the foods you scan, alongside finding what you react to. You can change this any time in Your data." />
      <div className="sticky-actions stack">
        <button className="primary" disabled={saving} onClick={() => answer(true)}>Yes, track them too</button>
        <button className="secondary" disabled={saving} onClick={() => answer(false)}>No, just reactions</button>
      </div>
    </div>
  );
}

