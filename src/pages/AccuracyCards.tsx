// Results from the newer parts of the engine, drawn as pictures first:
// each food's chance of playing a part, when symptoms usually start, whether
// more of a food brings them on more often, the tests that would settle what
// is still unclear, and the chance of symptoms after a scanned product.
import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, noteUserWrite } from '../db';
import type { DoseSteps, ModelState, RiskPrediction, SymptomClass, TestSuggestion } from '../types';
import type { Threshold } from '../lib/threshold';
import { doseNote, servingUnit, stepWords, thirdsLabels } from '../lib/servings';
import { CLASS_LABEL } from '../types';
import { checkProductAllergies, type KnownAllergy } from '../lib/allergies';
import { planGuidedTests, testProgress, type GuidedTest } from '../lib/guided';
import { useEats, useReactions } from '../hooks';
import Icon, { type IconName } from '../components/Icon';

const CLASS_ICON: Record<SymptomClass, IconName> = { gi: 'gut', skin: 'skin', neuro: 'head', other: 'dots', loose: 'gut', hard: 'gut' };

const pct = (x: number) => `${Math.round(x * 100)}%`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Milk / dairy" -> "milk / dairy" mid-sentence, keeping acronyms like "MSG". */
const lowerName = (s: string) => /^[A-Z]{2}/.test(s) ? s : lower(s);
// what to call a food, or a total built up over the day, in a sentence
const LOAD_NAME: Record<string, string> = { 'load:histamine': 'histamine-rich foods', 'load:fodmap': 'high-FODMAP foods' };
const nameOf = (group: string, label: string) => LOAD_NAME[group] ?? lower(label);
const hours = (h: number) => (h < 1 ? `${Math.round(h * 60)} min` : `${Math.round(h * 10) / 10} h`);

/** Each food's chance of playing a part in each kind of symptom, as bars. */
export function ChancesCard({ model }: { model: ModelState }) {
  const classes = (model.likelihoods ?? []).filter(l => l.foods.some(f => f.p >= 0.05));
  if (!classes.length) {
    return <div className="card muted small">Once a kind of symptom has been logged a few times, each food's chance of playing a part shows here.</div>;
  }
  return <>
    {classes.map(l => (
      <div className="card appear" key={l.symptomClass}>
        <div className="card-head">
          <span className="card-icon symptom"><Icon name={CLASS_ICON[l.symptomClass]} size={20} /></span>
          <h3>{cap(CLASS_LABEL[l.symptomClass])}</h3>
        </div>
        <div className="chance-list" role="list">
          {l.foods.filter(f => f.p >= 0.05).slice(0, 6).map(f => (
            <div className="chance-row" role="listitem" key={f.group}
              aria-label={`${f.label}: ${pct(f.p)} chance it plays a part`}>
              <span className="cr-name">{f.label}</span>
              <span className="chance-bar"><i style={{ width: pct(f.p) }} className={f.p >= 0.8 ? 'hi' : f.p >= 0.4 ? 'mid' : ''} /></span>
              <b>{pct(f.p)}</b>
            </div>
          ))}
        </div>
        <details className="more">
          <summary>What do these mean?</summary>
          <div className="more-body small">
            Each bar is the chance that food plays a part in your {CLASS_LABEL[l.symptomClass]}, worked out from all
            {' '}{l.meals} meals at once, so foods you often eat together share the credit fairly. When ReacTrack
            gives 90%, about 9 in 10 such foods really do play a part in tests on made-up logs.
          </div>
        </details>
      </div>
    ))}
  </>;
}

/** When each kind of symptom usually starts after eating, on a 0-12 hour line. */
export function TimingCard({ model }: { model: ModelState }) {
  const t = model.timing ?? [];
  if (!t.length) {
    return <div className="card muted small">After a few symptoms of a kind follow a linked food, how long they take to start shows here.</div>;
  }
  const max = 12;
  const x = (h: number) => `${(Math.min(max, h) / max) * 100}%`;
  return (
    <div className="card appear">
      {t.map(tm => (
        <div className="timing-row" key={tm.symptomClass}
          aria-label={`${CLASS_LABEL[tm.symptomClass]}: usually ${hours(tm.lo)} to ${hours(tm.hi)} after eating`}>
          <div className="cr-label"><span><Icon name={CLASS_ICON[tm.symptomClass]} size={14} /> {cap(CLASS_LABEL[tm.symptomClass])}</span>
            <span>{hours(tm.lo)} to {hours(tm.hi)}</span></div>
          <div className="timing-line" aria-hidden="true">
            <i className="tl-band" style={{ left: x(tm.lo), width: `calc(${x(tm.hi)} - ${x(tm.lo)})` }} />
            <i className="tl-dot" style={{ left: x(tm.median) }} />
          </div>
        </div>
      ))}
      <div className="range-ticks" aria-hidden="true">
        {[0, 3, 6, 9, 12].map(h => <span key={h} style={{ left: x(h) }}>{h === 0 ? 'meal' : `${h} h`}</span>)}
      </div>
      <div className="muted small" style={{ marginTop: 18 }}>
        The dot is when they most often start. ReacTrack looks for the food in this window before each symptom.
      </div>
    </div>
  );
}

/** Symptom rate after smaller, middle and larger amounts of a linked food. */
export function DoseBars({ dose, groups }: { dose: DoseSteps; groups: string[] }) {
  const eats = useEats();
  const rates = dose.steps.map(s => s.followed / s.meals);
  const top = Math.max(...rates, 0.01);
  let names = ['Smaller', 'Middle', 'Larger'], caption = '', named = false;
  if (dose.basis === 'size') {
    names = ['Less than usual', 'Usual', 'More than usual'];
    caption = 'By the size you picked when logging';
    named = true;
  } else if (dose.cuts && eats) {
    const unit = servingUnit(groups, dose.cuts[1], eats);
    if (unit) { ({ labels: names, caption } = thirdsLabels(dose.cuts, unit)); named = true; }
  }
  const note = doseNote(dose, named ? names[2] : undefined);
  // colour the bars that carry the finding: all when they climb, the top one when only it stands out
  const lit = (i: number) => dose.rising || (dose.topOnly && i === 2);
  const meals = (n: number) => `${n} ${n === 1 ? 'meal' : 'meals'}`;
  return (
    <div className="dose" role="img"
      aria-label={`How often symptoms followed: ${rates.map((r, i) => `${names[i]}, ${pct(r)} of ${meals(dose.steps[i].meals)}`).join('; ')}${caption ? ` (${lower(caption)})` : ''}. ${note}`}>
      <div className="dose-bars" aria-hidden="true">
        {rates.map((r, i) => (
          <span key={i}><i style={{ height: `${Math.max(4, (r / top) * 100)}%` }} className={lit(i) ? 'up' : ''} /><b>{pct(r)}</b><em>{names[i]}</em><small>{meals(dose.steps[i].meals)}</small></span>
        ))}
      </div>
      {caption && <div className="dose-caption small" aria-hidden="true">{caption}</div>}
      <div className="muted small">{note}</div>
    </div>
  );
}

/** The amount from which symptoms start to follow a food, as a step: low chance under it, higher from it on. */
export function ThresholdStep({ th, groups, symptom }: { th: Threshold; groups: string[]; symptom: string }) {
  const eats = useEats();
  if (!eats) return null;
  const unit = servingUnit(groups, th.from, eats);
  if (!unit) return null;
  const words = stepWords(th.upTo, th.from, unit);
  // log amount axis from a third of the smallest to three times the largest amount shown
  const x0 = Math.log(Math.min(th.upTo, th.lo) / 3), x1 = Math.log(Math.max(th.from, th.hi) * 3);
  const X = (g: number) => 8 + (284 * (Math.log(g) - x0)) / (x1 - x0);
  const top = Math.max(th.above, 0.05);
  const Y = (p: number) => 58 - (50 * p) / top;
  const xs = X(th.grams);
  return (
    <div className="threshold" role="img"
      aria-label={`Symptoms start from ${words.head}. ${upper(words.below)}: ${pct(th.below)} of meals. ${upper(words.above)}: ${pct(th.above)}.`}>
      <div className="th-head"><Icon name="alert" size={16} /> Symptoms start from {words.head}</div>
      <svg viewBox="0 0 300 64" aria-hidden="true" preserveAspectRatio="none">
        <rect className="th-band" x={X(th.lo)} y={4} width={Math.max(2, X(th.hi) - X(th.lo))} height={56} rx={4} />
        <line className="th-axis" x1={8} x2={292} y1={60} y2={60} />
        <path className="th-step" d={`M8 ${Y(th.below)} H${xs} V${Y(th.above)} H292`} />
        <circle className="th-dot" cx={xs} cy={Y(th.above)} r={4} />
      </svg>
      <div className="th-labels" aria-hidden="true">
        <span><b>{pct(th.below)}</b> {words.below}</span>
        <span className="hi"><b>{pct(th.above)}</b> {words.above}</span>
      </div>
      <div className="muted small">How often {symptom} followed a meal, by how much of it was in the meal. The shaded part is where the switch most likely is.</div>
    </div>
  );
}

const STARTED_KEY = 'guidedTests';
const NO_TESTS: TestSuggestion[] = [];
// The test as it stood when the person started it, so a started "go without"
// test stays on screen (and keeps counting) even if new logs move it out of the plan.
const STARTED_TESTS_KEY = 'guidedTestsStarted';

/**
 * Every test in one place: tests the person has started first, then the ones
 * ReacTrack suggests (guided tests, then eating a co-eaten food apart from a
 * suspect, then telling apart two foods that always come together).
 */
export function GuidedTestsCard({ model, allergies }: { model: ModelState; allergies?: KnownAllergy[] }) {
  const eats = useEats();
  const reactions = useReactions();
  const started = useLiveQuery(async () => ((await db.meta.get(STARTED_KEY))?.value ?? {}) as Record<string, number>, []);
  const snapshots = useLiveQuery(async () => ((await db.meta.get(STARTED_TESTS_KEY))?.value ?? {}) as Record<string, GuidedTest>, []);
  const diagnosed = (allergies ?? []).filter(a => a.kind === 'diagnosed');
  const avoid = diagnosed.map(a => a.group).filter((g): g is string => !!g);
  const plan = useMemo(() => (eats && reactions ? planGuidedTests(model, eats, reactions, avoid) : []),
    [model, eats, reactions, avoid.join('|')]);
  const others = useSafeTestSuggestions(model.suspects.length ? model.tests ?? NO_TESTS : NO_TESTS, diagnosed);
  if (!eats || !reactions || !started || !snapshots || !others) return null;

  // A started "go without" test stays even if new logs move it out of the plan;
  // leaving a food out is always safe. An "eat" test only shows while the plan
  // still offers it, so its safety checks (allergy list, severe reactions,
  // linked foods) keep applying.
  const active = Object.keys(started)
    .map(id => plan.find(t => t.id === id) ?? (snapshots[id]?.kind === 'skip' ? snapshots[id] : undefined))
    .filter((t): t is GuidedTest => !!t)
    .sort((a, b) => started[a.id] - started[b.id]);
  const suggested = plan.filter(t => !started[t.id]);
  if (!active.length && !suggested.length && !others.length) {
    return <div className="card muted small">Nothing needs a test right now. When a food's chance is in the middle, a short test that would settle it shows here.</div>;
  }
  const save = async (next: Record<string, number>, nextSnaps: Record<string, GuidedTest>) => {
    await db.meta.put({ key: STARTED_KEY, value: next });
    await db.meta.put({ key: STARTED_TESTS_KEY, value: nextSnaps });
    await noteUserWrite();
  };
  const start = (t: GuidedTest) => save({ ...started, [t.id]: Date.now() }, { ...snapshots, [t.id]: t });
  const stop = (t: GuidedTest) => {
    const n = { ...started }, sn = { ...snapshots };
    delete n[t.id]; delete sn[t.id];
    save(n, sn);
  };
  const item = (t: GuidedTest) => <GuidedTestItem key={t.id} t={t} startedAt={started[t.id]} eats={eats}
    onStart={() => start(t)} onStop={() => stop(t)} />;
  const more = suggested.length + others.length;
  return <>
    {active.length > 0 && <h2 style={{ marginTop: 4 }}>{active.length === 1 ? 'Your test' : 'Your tests'}</h2>}
    {active.map(item)}
    {active.length > 0 && more > 0 && <h2>More you could try</h2>}
    {suggested.map(item)}
    {others.map((t, i) => <TestCard key={`${t.kind}:${t.symptomClass}:${t.suspectGroups.join('+')}:${t.barcode ?? i}`} t={t} />)}
  </>;
}

function GuidedTestItem({ t, startedAt, eats, onStart, onStop }: {
  t: GuidedTest; startedAt?: number; eats: NonNullable<ReturnType<typeof useEats>>; onStart: () => void; onStop: () => void;
}) {
  const sym = CLASS_LABEL[t.symptomClass as SymptomClass];
  const prog = startedAt ? testProgress(t, startedAt, eats) : null;
  const title = t.kind === 'eat'
    ? `Have ${t.foodName} on its own ${t.meals} times`
    : `Go without ${nameOf(t.group, t.label)} for ${t.days} days`;
  const settles = t.tests.map((g, i) => nameOf(g, t.testLabels[i])).join(', ');
  return (
    <div className="card appear">
      <div className="card-head">
        <span className={`card-icon${t.kind === 'eat' ? ' meal' : ''}`}><Icon name={t.kind === 'eat' ? 'meal' : 'shield'} size={20} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h3 style={{ margin: 0 }}>{title}</h3>
          <div className="muted small">Settles {settles}</div>
        </div>
      </div>
      <div className="outcome" role="img"
        aria-label={`If it plays a part, about ${pct(t.ifInvolved)}; if not, about ${pct(t.ifNot)}`}>
        <div className="cr-label"><span>If it plays a part</span><span>{pct(t.ifInvolved)}</span></div>
        <span className="chance-bar"><i className="hi" style={{ width: pct(t.ifInvolved) }} /></span>
        <div className="cr-label"><span>If it doesn't</span><span>{pct(t.ifNot)}</span></div>
        <span className="chance-bar"><i style={{ width: pct(t.ifNot) }} /></span>
        <div className="muted small">
          {t.kind === 'eat' ? `Chance of ${sym} after each of these meals.` : `Chance of ${sym} on a given day.`}
        </div>
      </div>
      {prog ? <>
        <div className="cr-label" style={{ marginTop: 10 }}>
          <span>{t.kind === 'eat' ? 'Done on its own' : 'Days so far'}</span><span>{prog.done} of {prog.target}</span>
        </div>
        <span className="hero-bar"><i style={{ width: `${(prog.done / prog.target) * 100}%` }} /></span>
        {prog.slips > 0 && <div className="muted small" style={{ marginTop: 6 }}>
          {t.kind === 'eat' ? `${prog.slips} time${prog.slips === 1 ? '' : 's'} with other food nearby didn't count.`
            : `It was in ${prog.slips} meal${prog.slips === 1 ? '' : 's'} since you started.`}
        </div>}
        <div className="row" style={{ marginTop: 10 }}>
          {prog.finished ? <span className="small"><Icon name="check" size={16} /> Done. Your results now include it.</span> : null}
          <button className="secondary" onClick={onStop}>{prog.finished ? 'Clear' : 'Stop test'}</button>
        </div>
      </> : (
        <div className="row" style={{ marginTop: 10 }}>
          <button className="primary" onClick={onStart}>Start</button>
        </div>
      )}
      <details className="more">
        <summary>How this works</summary>
        <div className="more-body small">
          {t.kind === 'eat'
            ? `Have it with nothing else within an hour either side, at least two hours apart, and log it and anything you feel as usual. `
            : `Leave it out completely and keep logging as usual, including check-ins. `}
          ReacTrack picked this because, of everything you've logged, it would tell the most about what's still unclear.
          It never suggests eating something linked to a strong or serious reaction, or anything on your allergy list.
          Stop if you feel unwell.
        </div>
      </details>
    </div>
  );
}

/** Chance of each kind of symptom after this portion, with its likely range and the usual chance marked. */
export function PredictionBars({ predictions }: { predictions: RiskPrediction[] }) {
  return (
    <div className="pred">
      {predictions.map(p => (
        <div key={p.symptomClass} className="pred-row"
          aria-label={`${CLASS_LABEL[p.symptomClass]}: about ${pct(p.mid)} after this, likely ${pct(p.lo)} to ${pct(p.hi)}; usually ${pct(p.usual)}`}>
          <div className="cr-label">
            <span><Icon name={CLASS_ICON[p.symptomClass]} size={14} /> {cap(CLASS_LABEL[p.symptomClass])}</span>
            <span><b>{pct(p.mid)}</b> after this</span>
          </div>
          <div className="pred-line" aria-hidden="true">
            <i className="pl-band" style={{ left: pct(p.lo), width: pct(Math.max(0.01, p.hi - p.lo)) }} />
            <i className="pl-dot" style={{ left: pct(p.mid) }} />
            <i className="pl-usual" style={{ left: pct(p.usual) }} />
          </div>
          <div className="muted small">Likely {pct(p.lo)} to {pct(p.hi)}. Usually {pct(p.usual)} after a meal without the foods linked to it.</div>
        </div>
      ))}
    </div>
  );
}

/**
 * Ways to tell apart foods the logs can't separate. An "apart" suggestion is a
 * food that is nearly always eaten at the same sitting as a suspect: eating it
 * without the suspect shows whether it plays a part. It's only shown when the
 * food's label is free of every diagnosed allergy (and the engine already
 * checked it has no suspect group). An "aliased" suggestion (two groups that
 * always come together) means eating one of the suspects, so it's left out
 * when either is diagnosed or a symptom of that kind was logged as severe.
 */
function useSafeTestSuggestions(tests: TestSuggestion[], diagnosed: KnownAllergy[]): TestSuggestion[] | undefined {
  const safeBarcodes = useLiveQuery(async () => {
    const ok = new Set<string>();
    for (const t of tests) {
      if (t.kind !== 'apart' || !t.barcode) continue;
      const p = await db.products.get(t.barcode);
      if (!p) continue;
      const r = checkProductAllergies(p, 0, diagnosed);
      if (r.hits.length === 0 && (diagnosed.length === 0 || r.level === 'green')) ok.add(t.barcode);
    }
    return ok;
  }, [tests, diagnosed.map(a => `${a.group}:${a.text}`).join('|')]);
  if (!safeBarcodes) return undefined;
  const diagnosedGroups = new Set(diagnosed.map(a => a.group).filter(Boolean));
  return tests.filter(t => t.kind === 'apart'
    ? !!t.barcode && safeBarcodes.has(t.barcode)
    : !t.severe && !t.suspectGroups.some(g => diagnosedGroups.has(g)));
}

function TestCard({ t }: { t: TestSuggestion }) {
  const suspect = t.suspectLabels.map(lowerName).join(' + ');
  const sym = CLASS_LABEL[t.symptomClass];
  if (t.kind === 'apart') {
    const food = t.foodName ?? 'this food';
    const withText = t.withFoods?.length ? t.withFoods.join(' or ') : `food with ${suspect}`;
    return (
      <div className="card appear">
        <div className="card-head">
          <span className="card-icon"><Icon name="sparkle" size={20} /></span>
          <h3>Try {food} without {withText}</h3>
        </div>
        <TogetherApart together={t.nTogether ?? 0} apart={t.nApart ?? 0} />
        <div className="small">
          You had {food} at the same meal as {suspect} {t.nTogether} time{t.nTogether === 1 ? '' : 's'}
          {t.nApart ? `, and without it only ${t.nApart}` : ', and never without it'}. ReacTrack counts your {sym} toward{' '}
          {suspect}, but it can't fully rule out {food}. Eat it a few times this week at meals with no {suspect}{' '}
          and log as usual. If no {sym} follow, that points away from {food}.
        </div>
      </div>
    );
  }
  const [a, b] = t.suspectLabels.map(lowerName);
  return (
    <div className="card appear">
      <div className="card-head">
        <span className="card-icon"><Icon name="sparkle" size={20} /></span>
        <h3>Find out which: {t.suspectLabels.join(' or ')}</h3>
      </div>
      <div className="small">
        You've almost always eaten {a} and {b} together, so your logs can't tell which one goes with your {sym}.
        If neither has given you a serious reaction, have a meal with {a} but no {b}, then a few days later one with{' '}
        {b} but no {a}, and log both. A doctor or dietitian can help plan this.
      </div>
    </div>
  );
}

/** Meals with the food at the same sitting as the suspect vs. on its own, as dots. */
function TogetherApart({ together, apart }: { together: number; apart: number }) {
  const row = (label: string, n: number, color: string) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
      <span className="muted small" style={{ width: 92, flex: 'none' }}>{label}</span>
      <div className="dots" style={{ flex: 1 }}>
        {Array.from({ length: Math.min(n, 24) }, (_, i) => <i key={i} style={{ background: color, borderColor: color }} />)}
        {n === 0 && <span className="muted small">never</span>}
      </div>
      <b className="num small">{n}</b>
    </div>
  );
  return <div style={{ margin: '4px 0 10px' }}>
    {row('Together', together, 'var(--symptom)')}
    {row('On its own', apart, 'var(--meal)')}
  </div>;
}
