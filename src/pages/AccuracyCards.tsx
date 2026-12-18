// Results from the newer parts of the engine, drawn as pictures first:
// each food's chance of playing a part, when symptoms usually start, whether
// more of a food brings them on more often, the tests that would settle what
// is still unclear, and the chance of symptoms after a scanned product.
import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, noteUserWrite } from '../db';
import type { DoseSteps, ModelState, RiskPrediction, SymptomClass } from '../types';
import type { Threshold } from '../lib/threshold';
import { everyday, servingUnit, thirdsLabels } from '../lib/servings';
import { CLASS_LABEL } from '../types';
import type { KnownAllergy } from '../lib/allergies';
import { planGuidedTests, testProgress, type GuidedTest } from '../lib/guided';
import { useEats, useReactions } from '../hooks';
import Icon, { type IconName } from '../components/Icon';

const CLASS_ICON: Record<SymptomClass, IconName> = { gi: 'gut', skin: 'skin', neuro: 'head', other: 'dots' };

const pct = (x: number) => `${Math.round(x * 100)}%`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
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
  let names = ['Smaller', 'Middle', 'Larger'], caption = '';
  if (dose.basis === 'size') {
    names = ['Less than usual', 'Usual', 'More than usual'];
    caption = 'By the size you picked when logging';
  } else if (dose.cuts && eats) {
    const unit = servingUnit(groups, dose.cuts[1], eats);
    if (unit) ({ labels: names, caption } = thirdsLabels(dose.cuts, unit));
  }
  return (
    <div className="dose" role="img"
      aria-label={`How often symptoms followed: ${rates.map((r, i) => `${names[i]}, ${pct(r)}`).join('; ')}${caption ? ` (${lower(caption)})` : ''}${dose.rising ? '. More of it, more often.' : ''}`}>
      <div className="dose-bars" aria-hidden="true">
        {rates.map((r, i) => (
          <span key={i}><i style={{ height: `${Math.max(4, (r / top) * 100)}%` }} className={dose.rising ? 'up' : ''} /><b>{pct(r)}</b><em>{names[i]}</em></span>
        ))}
      </div>
      {caption && <div className="dose-caption small" aria-hidden="true">{caption}</div>}
      <div className="muted small">{dose.rising ? 'More of it, more often: a sign the link is real.' : 'How often symptoms followed smaller and larger amounts.'}</div>
    </div>
  );
}

/** The amount from which symptoms start to follow a food, as a step: low chance under it, higher from it on. */
export function ThresholdStep({ th, groups, symptom }: { th: Threshold; groups: string[]; symptom: string }) {
  const eats = useEats();
  if (!eats) return null;
  const unit = servingUnit(groups, th.from, eats);
  if (!unit) return null;
  const upTo = everyday(th.upTo, unit), from = everyday(th.from, unit);
  // log amount axis from a third of the smallest to three times the largest amount shown
  const x0 = Math.log(Math.min(th.upTo, th.lo) / 3), x1 = Math.log(Math.max(th.from, th.hi) * 3);
  const X = (g: number) => 8 + (284 * (Math.log(g) - x0)) / (x1 - x0);
  const top = Math.max(th.above, 0.05);
  const Y = (p: number) => 58 - (50 * p) / top;
  const xs = X(th.grams);
  return (
    <div className="threshold" role="img"
      aria-label={`Symptoms start from about ${from}. Up to ${upTo}: ${pct(th.below)} of meals. From ${from}: ${pct(th.above)}.`}>
      <div className="th-head"><Icon name="alert" size={16} /> Symptoms start from about {from}</div>
      <svg viewBox="0 0 300 64" aria-hidden="true" preserveAspectRatio="none">
        <rect className="th-band" x={X(th.lo)} y={4} width={Math.max(2, X(th.hi) - X(th.lo))} height={56} rx={4} />
        <line className="th-axis" x1={8} x2={292} y1={60} y2={60} />
        <path className="th-step" d={`M8 ${Y(th.below)} H${xs} V${Y(th.above)} H292`} />
        <circle className="th-dot" cx={xs} cy={Y(th.above)} r={4} />
      </svg>
      <div className="th-labels" aria-hidden="true">
        <span><b>{pct(th.below)}</b> up to {upTo}</span>
        <span className="hi"><b>{pct(th.above)}</b> from {from}</span>
      </div>
      <div className="muted small">How often {symptom} followed a meal, by how much of it was in the meal. The shaded part is where the switch most likely is.</div>
    </div>
  );
}

const STARTED_KEY = 'guidedTests';

/** Tests that would settle what is still unclear, with progress once started. */
export function GuidedTestsCard({ model, allergies }: { model: ModelState; allergies?: KnownAllergy[] }) {
  const eats = useEats();
  const reactions = useReactions();
  const started = useLiveQuery(async () => ((await db.meta.get(STARTED_KEY))?.value ?? {}) as Record<string, number>, []);
  const avoid = (allergies ?? []).filter(a => a.kind === 'diagnosed').map(a => a.group).filter((g): g is string => !!g);
  const plan = useMemo(() => (eats && reactions ? planGuidedTests(model, eats, reactions, avoid) : []),
    [model, eats, reactions, avoid.join('|')]);
  if (!eats || !reactions || !started) return null;
  if (!plan.length) {
    return <div className="card muted small">Nothing needs a test right now. When a food's chance is in the middle, a short test that would settle it shows here.</div>;
  }
  const save = async (next: Record<string, number>) => { await db.meta.put({ key: STARTED_KEY, value: next }); await noteUserWrite(); };
  return <>
    {plan.map(t => <GuidedTestItem key={t.id} t={t} startedAt={started[t.id]} eats={eats}
      onStart={() => save({ ...started, [t.id]: Date.now() })}
      onStop={() => { const n = { ...started }; delete n[t.id]; save(n); }} />)}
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
