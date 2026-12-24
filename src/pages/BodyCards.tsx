import { useState } from 'react';
import { noteUserWrite } from '../db';
import { deleteWeighIn, saveNutrition, saveWeight, useBody, type BodyData } from '../hooks';
import {
  ACTIVITY_LEVELS, MIN_FULL_DAYS, cmFromFeetInches, dayNumber, dayString, feetInches, fmtRate, fmtWeight, roundKcal, trendSeries, waterSwing,
  type BodyProfile, type Sex, type WeightEntry,
} from '../lib/energy';
import { fmtKcal, fromKg, toKg, type NutritionSettings } from '../lib/nutrition';
import {
  LIMIT_TEXT, MAX_GAIN_SHARE, MAX_LOSS_SHARE, goalKind, goalWeightProblem, minGoalKg, type Goal, type GoalKind,
} from '../lib/target';
import { projectFromModel, projectWeight, weeksByPlan } from '../lib/projection';
import { localDay } from '../lib/vizData';
import Icon from '../components/Icon';
import { PlusLocked } from '../components/PlusGate';
import { usePlus } from '../lib/paywall/usePlus';

const CHART_DAYS = 56;

/** Your days: weigh-ins, the weight trend and the expenditure estimate. */
export function BodySection({ settings, now }: { settings: NutritionSettings; now: number }) {
  const b = useBody(settings, now);
  const [editing, setEditing] = useState(false);
  // The energy estimate, goal-based target and projection are the calorie
  // coach, part of Plus in paywall builds. Weigh-ins and the trend stay free.
  const coach = usePlus().has('coach');
  if (!b) return null;
  const unit = settings.weightUnit;
  return (
    <div>
      {coach && b.target && <WeekSummary b={b} settings={settings} />}
      <WeighIn unit={unit} today={localDay(now)} last={b.weights[b.weights.length - 1]} />
      <div className="card">
        <div className="body-head">
          <div>
            <div className="muted small">Trend weight</div>
            <b className="body-big">{b.trend ? fmtWeight(b.trend.kg, unit) : '–'}</b>
          </div>
          {b.trend && <span className="muted small">{fmtRate(b.trend.slope, unit)}</span>}
        </div>
        {b.weights.length > 0 && <WeightChart weights={b.weights} today={b.today} unit={unit} outliers={b.trend?.outliers ?? []} />}
        <div className="muted small">
          {b.weights.length === 0 ? 'Weigh in a few times a week, ideally at the same time of day. Daily ups and downs from water and salt are smoothed into a trend.'
            : !b.trend ? 'Weigh in on at least 5 of the last 14 days to see a trend line.'
            : b.trend.outliers.length ? `${b.trend.outliers.length === 1 ? 'One weigh-in is' : `${b.trend.outliers.length} weigh-ins are`} far off the trend, so ${b.trend.outliers.length === 1 ? "it's" : "they're"} shown but left out of it.`
            : 'The line is a weighted trend over the last four weeks, with newer days counting more.'}
        </div>
      </div>
      {coach ? <>
      <div className="card">
        <div className="muted small">Energy you use a day</div>
        {!settings.body || editing ? (
          <BodyForm settings={settings} startKg={b.trend?.kg ?? b.weights[b.weights.length - 1]?.kg} onDone={() => setEditing(false)} />
        ) : settings.hideCalories ? <>
          <p className="muted small">Calories are hidden. Your estimate and targets still update from your weigh-ins and logs.</p>
          <button className="text-btn" onClick={() => setEditing(true)}>Edit height, age and activity</button>
        </> : b.estimate ? <>
          <b className="body-big">About {fmtKcal(roundKcal(b.estimate.kcal))} kcal</b>
          <div className="small">Likely between {fmtKcal(roundKcal(b.estimate.low))} and {fmtKcal(roundKcal(b.estimate.high))} kcal.</div>
          <p className="muted small">
            {b.estimate.steps.length === 0
              ? 'This starts from your height, age, weight and activity, less 10% for the food that logs usually leave out. After a week it begins to learn from your weigh-ins and the days you mark as fully logged.'
              : b.estimate.held ? `Log a few full days to update this. ${b.estimate.fullDays} of the last 28 days are marked as fully logged, and it needs ${MIN_FULL_DAYS}.`
              : `Worked out from your weight trend and ${b.estimate.fullDays} fully logged days in the last four weeks.`}
            {' '}This is energy as you log it, not a lab measurement: if your logs leave some food out, it comes out lower by the same share.
          </p>
          <button className="text-btn" onClick={() => setEditing(true)}>Edit height, age and activity</button>
        </> : (
          <p className="muted small">Add a weigh-in to start the estimate.</p>
        )}
      </div>
      {settings.body && b.weights.length > 0 && <GoalCard settings={settings} b={b} today={localDay(now)} />}
      {b.trend && <ProjectionCard settings={settings} b={b} />}
      </> : <PlusLocked feature="coach" />}
      {b.weights.length > 0 && <WeighInList weights={b.weights} unit={unit} />}
    </div>
  );
}

/** This week: the target, what changed and why. Neutral wording, no praise or blame. */
function WeekSummary({ b, settings }: { b: BodyData; settings: NutritionSettings }) {
  const t = b.target!;
  const unit = settings.weightUnit;
  const prev = t.weeks.length > 1 ? t.weeks[t.weeks.length - 2] : undefined;
  const change = prev ? t.kcal - prev.kcal : 0;
  const weekAgo = b.today - 7;
  const full = b.days.filter(d => d.allLogged && d.counted > 0 && dayNumber(d.day) > weekAgo);
  const avg = full.length ? full.reduce((a, d) => a + d.kcal, 0) / full.length : undefined;
  const hide = settings.hideCalories;
  return (
    <div className="card">
      <div className="field-label">Your week</div>
      {!hide && <b className="body-big">{fmtKcal(t.kcal)} kcal a day</b>}
      <div className="small">Protein {t.protein} g · fat {t.fat} g · carbs {t.carbs} g</div>
      <ul className="week-list muted small">
        {!hide && prev && <li>{change === 0 ? 'Same target as last week.' : `${change > 0 ? 'Up' : 'Down'} ${fmtKcal(Math.abs(change))} kcal from last week, as the energy estimate moved.`}</li>}
        {b.trend && <li>Trend weight {fmtWeight(b.trend.kg, unit)}, {fmtRate(b.trend.slope, unit)}.</li>}
        {!hide && avg !== undefined && <li>{full.length} fully logged {full.length === 1 ? 'day' : 'days'} this week, averaging {fmtKcal(avg)} kcal.</li>}
        {t.limits.map(l => <li key={l}>{LIMIT_TEXT[l]}</li>)}
        <li>Next update {shortDay(dayString(t.nextUpdate))}.</li>
      </ul>
    </div>
  );
}

const RATES: Record<'lose' | 'gain', Record<'lb' | 'kg', number[]>> = {
  lose: { kg: [-0.25, -0.5, -0.75], lb: [-0.5, -1, -1.5] },
  gain: { kg: [0.1, 0.25], lb: [0.25, 0.5] },
};
const DEFAULT_RATE: Record<'lose' | 'gain', Record<'lb' | 'kg', number>> = { lose: { kg: -0.5, lb: -1 }, gain: { kg: 0.25, lb: 0.5 } };
const KINDS: { kind: GoalKind; label: string }[] = [{ kind: 'lose', label: 'Lose' }, { kind: 'maintain', label: 'Maintain' }, { kind: 'gain', label: 'Gain' }];
const PROTEIN_KG = [1.2, 1.6, 2.0];
const FAT_SHARES = [0.25, 0.3, 0.35];

function GoalCard({ settings, b, today }: { settings: NutritionSettings; b: BodyData; today: string }) {
  const unit = settings.weightUnit;
  const g = settings.goal;
  const kind = g ? goalKind(g) : undefined;
  const trendKg = b.trend?.kg ?? b.weights[b.weights.length - 1].kg;
  const heightCm = settings.body!.heightCm;
  const save = (patch: Partial<Goal>, reset = false) => {
    const base: Goal = g ?? { rateKgPerWeek: 0, proteinPerKg: 1.6, fatShare: 0.3, since: today };
    const next: Goal = { ...base, ...patch, ...(reset || !g ? { since: today } : {}) };
    if (next.goalKg === undefined) delete next.goalKg;
    void saveNutrition({ goal: next });
  };
  const pickKind = (k: GoalKind) => {
    if (k === kind) return;
    const rate = k === 'maintain' ? 0 : toKg(DEFAULT_RATE[k][unit], unit);
    // Keep the goal weight only if it still makes sense for the new kind of goal.
    const keep = g?.goalKg !== undefined && (k === 'maintain' || goalWeightProblem(k, g.goalKg, trendKg, heightCm) === null);
    save({ rateKgPerWeek: rate, goalKg: keep ? g!.goalKg : undefined }, true);
  };
  const rates = kind === 'lose' || kind === 'gain' ? RATES[kind][unit] : [];
  const rateKg = (r: number) => toKg(r, unit);
  const sel = g ? rates.find(r => Math.abs(rateKg(r) - g.rateKgPerWeek) < 0.01) : undefined;
  const capped = g && g.rateKgPerWeek < -MAX_LOSS_SHARE * trendKg;
  const reached = g?.goalKg !== undefined && kind !== 'maintain' ? b.target?.reachedDay : undefined;
  return (
    <div className="card">
      <div className="field-label">Goal</div>
      {!g && <p className="muted small">Pick a goal and ReacTrack sets a daily target from your energy estimate, updated once a week.</p>}
      <div className="seg" role="group" aria-label="Goal">
        {KINDS.map(k => (
          <button key={k.kind} className={kind === k.kind ? 'sel' : ''} aria-pressed={kind === k.kind} onClick={() => pickKind(k.kind)}>{k.label}</button>
        ))}
      </div>
      {rates.length > 0 && <>
        <div className="field-label">How fast</div>
        <div className="choice-list">
          {rates.map(r => (
            <button key={r} className={`choice${sel === r ? ' sel' : ''}`} aria-pressed={sel === r} onClick={() => save({ rateKgPerWeek: rateKg(r) }, true)}>
              <b>{`${r < 0 ? 'Lose' : 'Gain'} about ${Math.abs(r)} ${unit} a week`}</b>
            </button>
          ))}
        </div>
      </>}
      {capped && <p className="muted small">{LIMIT_TEXT.loss_rate}</p>}
      {g && kind && <GoalWeightField key={`${kind}-${g.goalKg ?? ''}`} kind={kind} goalKg={g.goalKg} trendKg={trendKg} heightCm={heightCm} unit={unit}
        onSave={kg => save({ goalKg: kg })} />}
      {reached !== undefined && (
        <p className="small">You reached your goal weight around {shortDay(dayString(reached))}. The target now keeps your weight steady there. Set a new goal weight to keep going.</p>
      )}
      {g && <>
        <div className="field-label">Protein</div>
        <div className="seg small">
          {PROTEIN_KG.map(p => (
            <button key={p} className={Math.abs(g.proteinPerKg - p) < 0.01 ? 'sel' : ''} onClick={() => save({ proteinPerKg: p })}>
              {unit === 'lb' ? `${(Math.round(p * 0.45359237 * 100) / 100).toFixed(2)} g/lb` : `${p} g/kg`}
            </button>
          ))}
        </div>
        <div className="field-label">Fat, as a share of calories</div>
        <div className="seg small">
          {FAT_SHARES.map(f => (
            <button key={f} className={Math.abs(g.fatShare - f) < 0.001 ? 'sel' : ''} onClick={() => save({ fatShare: f })}>{Math.round(f * 100)}%</button>
          ))}
        </div>
        <p className="muted small">Carbs fill the rest. The target moves at most 250 kcal a week and never goes below your estimated resting energy.</p>
        <div className="row-actions">
          <button className="secondary" onClick={() => save({}, true)}>Reset to this week's number</button>
          <button className="secondary" onClick={() => saveNutrition({ goal: undefined })}>Remove goal</button>
        </div>
      </>}
    </div>
  );
}

/** The goal weight: optional. Losing needs a weight below the trend, gaining one above it. */
function GoalWeightField({ kind, goalKg, trendKg, heightCm, unit, onSave }: {
  kind: GoalKind; goalKg?: number; trendKg: number; heightCm: number; unit: 'lb' | 'kg'; onSave: (kg: number | undefined) => void;
}) {
  const shown = (kg: number) => String(Math.round(fromKg(kg, unit) * 10) / 10);
  const [text, setText] = useState(goalKg !== undefined ? shown(goalKg) : '');
  const v = Number(text.replace(',', '.'));
  const kg = text.trim() !== '' && Number.isFinite(v) && v > 0 ? toKg(v, unit) : NaN;
  const holding = kind === 'maintain';
  const problem = Number.isFinite(kg) ? (holding ? (kg >= 20 && kg <= 400 ? null : 'range') : goalWeightProblem(kind, kg, trendKg, heightCm)) : null;
  const changed = Number.isFinite(kg) && (goalKg === undefined || Math.abs(kg - goalKg) > 0.01);
  const msg: Record<string, string> = {
    range: `Enter a weight between ${unit === 'lb' ? '45 and 880 lb' : '20 and 400 kg'}.`,
    not_below: `To lose, pick a weight below your trend weight of ${fmtWeight(trendKg, unit)}.`,
    not_above: `To gain, pick a weight above your trend weight of ${fmtWeight(trendKg, unit)}.`,
    too_low: `That's below the weight usually considered healthy for your height (a BMI of 18.5, about ${fmtWeight(minGoalKg(heightCm), unit)}), so ReacTrack won't aim below it.`,
  };
  return (
    <div>
      <div className="weigh-row">
        <label className="field grow">{holding ? `Weight to hold (${unit}, optional)` : `Goal weight (${unit}, optional)`}
          <input inputMode="decimal" value={text} placeholder={shown(trendKg)} onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && changed && !problem) onSave(kg); }} />
        </label>
      </div>
      {problem && <div className="muted small" style={{ marginTop: -8, marginBottom: 8 }}>{msg[problem]}</div>}
      <p className="muted small">
        {holding
          ? 'Leave this empty to keep your weight steady wherever it is. With a weight set, the target nudges you gently back if your trend drifts more than about 1 kg (2 lb) from it.'
          : 'With a goal weight, the target eases off as you get close, then keeps your weight steady once you reach it.'}
      </p>
      {(changed || goalKg !== undefined) && (
        <div className="row-actions">
          {changed && <button className="secondary" disabled={!!problem} onClick={() => onSave(kg)}>{goalKg === undefined ? 'Set goal weight' : 'Update goal weight'}</button>}
          {goalKg !== undefined && <button className="secondary" onClick={() => onSave(undefined)}>Clear goal weight</button>}
        </div>
      )}
    </div>
  );
}

/** Where the trend is headed: weight in 4 and 12 weeks, and when it reaches the goal weight. */
function ProjectionCard({ settings, b }: { settings: NutritionSettings; b: BodyData }) {
  const unit = settings.weightUnit;
  const trend = b.trend!;
  const g = settings.goal;
  const kind = g ? goalKind(g) : undefined;
  const goalKg = g?.goalKg !== undefined && kind !== 'maintain' ? g.goalKg : undefined;
  // From the energy model when there is an estimate, else the trend line carried forward.
  const p = b.estimate ? projectFromModel(b.estimate.filter, b.today, waterSwing(b.weights, b.today), goalKg) : projectWeight(trend, b.today, goalKg);
  const model = p.basis === 'model';
  const dir = kind === 'lose' ? -1 : kind === 'gain' ? 1 : 0;
  // Once the trend would pass the goal weight, the target holds it there instead.
  const pastGoal = (kg: number) => goalKg !== undefined && b.target && dir !== 0 && (kg - goalKg) * dir > 0;
  const pg = p.goal;
  // If the person eats to the target: the goal rate (inside the rate caps), easing off near the end.
  const planRate = g && b.target ? Math.max(-MAX_LOSS_SHARE * trend.kg, Math.min(MAX_GAIN_SHARE * trend.kg, g.rateKgPerWeek)) : 0;
  const planWeeks = goalKg !== undefined && b.target && planRate !== 0 && b.target.reachedDay === undefined && pg?.pace !== 'reached'
    ? weeksByPlan(goalKg - trend.kg, planRate) : undefined;
  const goalW = goalKg !== undefined ? fmtWeight(goalKg, unit) : '';
  return (
    <div className="card">
      <div className="field-label">Where you're headed</div>
      <div className="small">{model
        ? `If you keep eating about as you have been (${fmtRate(p.ratePerWeek / 7, unit)} for now), your trend weight would be about:`
        : `At your current pace (${fmtRate(trend.slope, unit)}), your trend weight would be about:`}</div>
      <div className="proj-list">
        {p.points.map(pt => (
          <div key={pt.weeks} className="proj-row">
            <span className="muted small">In {pt.weeks} weeks, {shortDay(dayString(pt.day))}</span>
            {pastGoal(pt.kg) ? (
              <span><b>{goalW}</b><span className="muted small">your goal weight, where the target keeps you</span></span>
            ) : (
              <span><b>{fmtWeight(pt.kg, unit)}</b><span className="muted small">likely {fmtWeight(pt.low, unit)} to {fmtWeight(pt.high, unit)}</span></span>
            )}
          </div>
        ))}
      </div>
      {pg && <p className="small">
        {pg.pace === 'reached' ? `You're at your goal weight of ${goalW}.`
          : pg.pace === 'away' ? `Your trend isn't moving toward ${goalW} yet. A new target takes a week or two to show on the scale.`
          : pg.pace === 'slow' ? `At this pace, ${goalW} is more than a year away.`
          : pg.pace === 'levels_off' ? `Eating as you have been, your weight would likely level off${p.levelOff !== undefined ? ` around ${fmtWeight(p.levelOff, unit)}` : ''}, before reaching ${goalW}.`
          : pg.late !== undefined ? `At this pace you'd reach ${goalW} around ${shortDay(dayString(pg.day!))}, likely between ${shortDay(dayString(pg.early!))} and ${shortDay(dayString(pg.late))}.`
          : `At this pace you'd reach ${goalW} around ${shortDay(dayString(pg.day!))}. It could take a good deal longer, but likely not before ${shortDay(dayString(pg.early!))}.`}
      </p>}
      {planWeeks !== undefined && Number.isFinite(planWeeks) && planWeeks <= 104 && (
        <p className="small">Eating to your target ({fmtRate(planRate / 7, unit)}, easing off near the end), you'd get there around {shortDay(dayString(b.today + Math.round(planWeeks * 7)))}.</p>
      )}
      <p className="muted small">{model
        ? 'This uses your energy estimate and what you usually eat. The pace slows as your weight changes, because a lighter body uses less energy and a heavier one more.'
        : 'This carries your trend line forward. Add your height, age and activity for a projection that allows for the pace slowing.'}
        {' '}About 4 times in 5, the trend you see later lands inside these ranges. Dates are rougher than weights.</p>
    </div>
  );
}

function WeighIn({ unit, today, last }: { unit: 'lb' | 'kg'; today: string; last?: WeightEntry }) {
  const [text, setText] = useState('');
  const [day, setDay] = useState(today);
  const [saved, setSaved] = useState<string | null>(null);
  const v = Number(text.replace(',', '.'));
  const kg = Number.isFinite(v) && v > 0 ? toKg(v, unit) : NaN;
  const ok = kg >= 20 && kg <= 400 && day <= today;
  const save = async () => {
    if (!ok) return;
    await saveWeight(day, kg);
    await noteUserWrite();
    setSaved(`Saved ${fmtWeight(kg, unit)}${day === today ? '' : ` for ${shortDay(day)}`}.`);
    setText('');
  };
  return (
    <div className="card">
      <div className="weigh-row">
        <label className="field grow">Weigh-in ({unit})
          <input inputMode="decimal" value={text} placeholder={last ? String(Math.round(fromKg(last.kg, unit) * 10) / 10) : unit === 'lb' ? 'e.g. 172.4' : 'e.g. 78.2'}
            onChange={e => { setText(e.target.value); setSaved(null); }}
            onKeyDown={e => { if (e.key === 'Enter') void save(); }} />
        </label>
        <label className="field">Day
          <input type="date" value={day} max={today} onChange={e => setDay(e.target.value || today)} />
        </label>
      </div>
      <button className="primary" disabled={!ok} onClick={save}>Save weigh-in</button>
      {saved && <div className="muted small" style={{ marginTop: 8 }}>{saved}</div>}
      {text.trim() !== '' && !ok && <div className="muted small" style={{ marginTop: 8 }}>Enter a weight between {unit === 'lb' ? '45 and 880 lb' : '20 and 400 kg'}.</div>}
    </div>
  );
}

function WeightChart({ weights, today, unit, outliers }: { weights: WeightEntry[]; today: number; unit: 'lb' | 'kg'; outliers: string[] }) {
  const from = today - CHART_DAYS + 1;
  const pts = weights.filter(w => dayNumber(w.day) >= from);
  const line = trendSeries(weights, from, today);
  if (!pts.length) return null;
  const vals = [...pts.map(p => p.kg), ...line.map(p => p.kg)];
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(0.5, (hi - lo) * 0.15);
  lo -= pad; hi += pad;
  const W = 320, H = 130, L = 4, R = 4, T = 8, B = 18;
  const x = (d: number) => L + ((d - from) / (CHART_DAYS - 1)) * (W - L - R);
  const y = (kg: number) => T + (1 - (kg - lo) / (hi - lo)) * (H - T - B);
  const off = new Set(outliers);
  const path = line.map((p, i) => `${i ? 'L' : 'M'}${x(p.day).toFixed(1)},${y(p.kg).toFixed(1)}`).join(' ');
  const first = pts[0], lastP = pts[pts.length - 1];
  const label = `Weight over the last ${CHART_DAYS} days: ${pts.length} weigh-ins from ${fmtWeight(first.kg, unit)} to ${fmtWeight(lastP.kg, unit)}`
    + (line.length ? `, trend now ${fmtWeight(line[line.length - 1].kg, unit)}.` : '.');
  return (
    <svg className="weight-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <line x1={L} x2={W - R} y1={H - B} y2={H - B} className="wc-axis" />
      {pts.map(p => (
        <circle key={p.day} cx={x(dayNumber(p.day))} cy={y(p.kg)} r={3} className={off.has(p.day) ? 'wc-dot off' : 'wc-dot'} />
      ))}
      {path && <path d={path} className="wc-line" />}
      <text x={L} y={H - 4} className="wc-label">{shortDay(dayString(from))}</text>
      <text x={W - R} y={H - 4} className="wc-label" textAnchor="end">Today</text>
      <text x={W - R} y={T + 8} className="wc-label" textAnchor="end">{fmtWeight(hi - pad, unit)}</text>
    </svg>
  );
}

function WeighInList({ weights, unit }: { weights: WeightEntry[]; unit: 'lb' | 'kg' }) {
  const [shown, setShown] = useState(5);
  const recent = [...weights].reverse();
  return (
    <div className="card tight">
      <div className="field-label">Weigh-ins</div>
      {recent.slice(0, shown).map(w => (
        <div key={w.day} className="weigh-item">
          <span>{shortDay(w.day)}</span>
          <b>{fmtWeight(w.kg, unit)}{w.source === 'healthConnect' && <span className="muted small"> · Health Connect</span>}</b>
          <button className="icon-btn" aria-label={`Delete the weigh-in on ${shortDay(w.day)}`} onClick={() => void deleteWeighIn(w)}>
            <Icon name="close" size={16} />
          </button>
        </div>
      ))}
      {recent.length > shown && <button className="text-btn" onClick={() => setShown(n => n + 20)}>Show more</button>}
    </div>
  );
}

function BodyForm({ settings, startKg, onDone }: { settings: NutritionSettings; startKg?: number; onDone: () => void }) {
  const b = settings.body;
  const imperial = settings.weightUnit === 'lb';
  const fi = b ? feetInches(b.heightCm) : undefined;
  const [sex, setSex] = useState<Sex | undefined>(b?.sex);
  const [cm, setCm] = useState(b ? String(Math.round(b.heightCm)) : '');
  const [ft, setFt] = useState(fi ? String(fi.ft) : '');
  const [inch, setInch] = useState(fi ? String(fi.inch) : '');
  const [year, setYear] = useState(b ? String(b.birthYear) : '');
  const [activity, setActivity] = useState<number | undefined>(b?.activity);
  const heightCm = imperial ? cmFromFeetInches(Number(ft) || 0, Number(inch) || 0) : Number(cm);
  const thisYear = new Date().getFullYear();
  const y = Number(year);
  const profile: BodyProfile | null = sex && heightCm >= 100 && heightCm <= 250 && y >= thisYear - 110 && y <= thisYear - 14 && activity
    ? { sex, heightCm: Math.round(heightCm * 10) / 10, birthYear: y, activity } : null;
  return (
    <div className="body-form">
      <p className="muted small">
        The estimate starts from a standard formula for resting energy (Mifflin-St Jeor) using these, then learns from your own weigh-ins and logs.
        {startKg ? '' : ' It also needs one weigh-in.'}
      </p>
      <div className="field-label">The formula's sex setting</div>
      <div className="seg small">
        <button className={sex === 'female' ? 'sel' : ''} onClick={() => setSex('female')}>Female</button>
        <button className={sex === 'male' ? 'sel' : ''} onClick={() => setSex('male')}>Male</button>
      </div>
      {imperial ? (
        <div className="weigh-row">
          <label className="field grow">Height (feet)<input inputMode="numeric" value={ft} onChange={e => setFt(e.target.value)} /></label>
          <label className="field grow">Inches<input inputMode="numeric" value={inch} onChange={e => setInch(e.target.value)} /></label>
        </div>
      ) : (
        <label className="field">Height (cm)<input inputMode="numeric" value={cm} onChange={e => setCm(e.target.value)} /></label>
      )}
      <label className="field">Year you were born<input inputMode="numeric" value={year} placeholder="e.g. 1990" onChange={e => setYear(e.target.value)} /></label>
      <div className="field-label">How active you are</div>
      <div className="choice-list">
        {ACTIVITY_LEVELS.map(a => (
          <button key={a.value} className={`choice${activity === a.value ? ' sel' : ''}`} onClick={() => setActivity(a.value)}>
            <b>{a.label}</b><span className="muted small">{a.sub}</span>
          </button>
        ))}
      </div>
      <div className="row-actions">
        <button className="primary" disabled={!profile}
          onClick={async () => { if (profile) { await saveNutrition({ body: profile }); onDone(); } }}>Save</button>
        {b && <button className="secondary" onClick={onDone}>Cancel</button>}
      </div>
    </div>
  );
}

/** The Body section's header line. */
export function BodySummary({ settings, now }: { settings: NutritionSettings; now: number }) {
  const b = useBody(settings, now);
  if (!b) return <>…</>;
  if (!b.weights.length) return <>No weigh-ins yet</>;
  const parts = [b.trend ? `Trend ${fmtWeight(b.trend.kg, settings.weightUnit)}` : `Last ${fmtWeight(b.weights[b.weights.length - 1].kg, settings.weightUnit)}`];
  if (b.target && !settings.hideCalories) parts.push(`target ${fmtKcal(b.target.kcal)} kcal`);
  else if (b.estimate && !settings.hideCalories) parts.push(`uses about ${fmtKcal(roundKcal(b.estimate.kcal))} kcal a day`);
  return <>{parts.join(', ')}</>;
}

function shortDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { month: 'short', day: 'numeric' });
}
