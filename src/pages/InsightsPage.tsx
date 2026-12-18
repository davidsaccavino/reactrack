import { useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { ModelState, Suspect, GroupCheck, ClassCounts, SymptomClass, TestSuggestion } from '../types';
import { CLASS_LABEL } from '../types';
import { db } from '../db';
import { fmtGrams, useCheckins, useEats, useReactions } from '../hooks';
import { isNative } from '../lib/platform';
import { buildDoctorReport } from '../lib/doctorReport';
import { rateRatio, wilson, fmtTimes, pct, strengthOf, STRENGTH_LABEL, type Range } from '../lib/stats';
import { allergyName, checkProductAllergies, groupName, type KnownAllergy } from '../lib/allergies';
import { GROUP_LABEL } from '../lib/triggers';
import { PageHead } from '../components/Icon';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Milk / dairy" -> "milk / dairy" for use mid-sentence (keeps acronyms). */
const lower = (s: string) => /^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);

export default function InsightsPage({ model, allergies, onEditAllergies }: {
  model?: ModelState; allergies?: KnownAllergy[]; onEditAllergies: () => void;
}) {
  if (!model) return <div className="muted">Loading…</div>;
  const r = model.readiness;
  const shown = model.groups.filter(g => g.nExposed > 0).sort((a, b) => b.nExposed - a.nExposed);
  const diagnosed = (allergies ?? []).filter(a => a.kind === 'diagnosed');
  const suspected = (allergies ?? []).filter(a => a.kind === 'suspected');

  return (
    <div>
      <PageHead title="Your results" sub="Foods your logs link to symptoms. A link is a lead to test, not a diagnosis." />

      {!model.ready && <ReadinessCard r={r} />}

      {model.ready && model.suspects.length === 0 && (
        <div className="card">
          <h3>No links found yet</h3>
          <div className="muted">
            Across {model.nAnalysed} meals, no food is followed by symptoms more often than chance would explain.
            Keep logging: a real link usually shows up within a few weeks.
          </div>
        </div>
      )}

      {model.suspects.length > 0 && <>
        <h2>Foods linked to your symptoms</h2>
        {model.suspects.map((s, i) => <LinkCard key={i} s={s} nShuffles={model.nPermutations} />)}
        <TestSuggestions tests={model.tests ?? []} diagnosed={diagnosed} />
      </>}

      {(allergies ?? []).length > 0 && <>
        <h2>Allergies & sensitivities you told us about</h2>
        {suspected.map(a => {
          const check = model.checks.find(c => c.group === a.group);
          return <CheckCard key={a.id} allergy={a} check={check} model={model} />;
        })}
        {diagnosed.length > 0 && (
          <div className="card">
            <div className="link-head">
              <div className="link-title">{diagnosed.map(allergyName).join(', ')}</div>
              <span className="badge red">Diagnosed</span>
            </div>
            <div className="muted">
              Always flagged when you scan. These aren't tested against your logs, and you shouldn't eat them to test.
            </div>
          </div>
        )}
        <button className="text" onClick={onEditAllergies}>Edit your list</button>
      </>}

      <DoctorReportCard model={model} allergies={allergies ?? []} />

      <h2>Your logs</h2>
      <div className="card tight">
        <div className="stat-row"><span>Meals logged</span><b>{model.nEats}</b></div>
        <div className="stat-row"><span>Scanned meals on days that count</span><b>{model.nAnalysed}</b></div>
        <div className="stat-row"><span>Symptoms logged</span><b>{model.nReactions}</b></div>
        <div className="stat-row"><span>Days checked in</span><b>{model.nCheckinDays}</b></div>
      </div>
      {model.legacyDays > 0 && (
        <p className="section-note" style={{ marginTop: 0 }}>
          {model.legacyDays} day{model.legacyDays === 1 ? '' : 's'} from before you started checking in are
          counted as if every symptom was logged.
        </p>
      )}

      {shown.length > 0 && <>
        <h2>What you've eaten</h2>
        <div className="card tight">
          {shown.map(g => (
            <div className="stat-row" key={g.group}>
              <span>{g.label}</span>
              <span className="muted small" style={{ textAlign: 'right' }}>
                {g.nExposed} meal{g.nExposed === 1 ? '' : 's'}, {g.nExposedFollowed} followed by symptoms
              </span>
            </div>
          ))}
        </div>
      </>}
    </div>
  );
}

function ReadinessCard({ r }: { r: ModelState['readiness'] }) {
  const parts = [
    Math.min(r.days / r.daysNeeded, 1),
    Math.min(r.analysedMeals / r.mealsNeeded, 1),
    Math.min(r.reactions / r.reactionsNeeded, 1),
  ];
  const done = Math.round(100 * Math.min(...parts));
  return (
    <div className="card">
      <h3>Still learning ({done}%)</h3>
      <div className="muted">
        To tell a real link from chance, ReacTrack needs {r.daysNeeded} days of logs ({r.days} so far),{' '}
        {r.mealsNeeded} scanned meals ({r.analysedMeals}) and {r.reactionsNeeded} logged symptoms ({r.reactions}).
      </div>
      <div className="progressbar"><div style={{ width: `${done}%` }} /></div>
    </div>
  );
}

/** "about 2.5 times as often (likely between 1.7 and 3.6 times)" */
function ratioSentence(ratio: Range): string {
  const mid = `about ${fmtTimes(ratio.est)} times as often`;
  if (ratio.lo < 1) return `${mid}. The likely range runs from about the same up to ${fmtTimes(ratio.hi)} times as often`;
  return `${mid}, likely somewhere between ${fmtTimes(ratio.lo)} and ${fmtTimes(ratio.hi)} times`;
}

/** Two bars: how often symptoms followed meals with the food, and other meals, each with its likely range. */
function RateBars({ name, k, n, baseK, baseN }: { name: string; k: number; n: number; baseK: number; baseN: number }) {
  const a = wilson(k, n), b = wilson(baseK, baseN);
  const bar = (cls: string, label: string, count: string, r: Range) => (
    <div className={`rate-bar ${cls}`}>
      <div className="rb-label"><span>{label}</span><b>{count}</b></div>
      <div className="rb-track">
        <div className="rb-range" style={{ left: `${r.lo * 100}%`, width: `${Math.max(1, (r.hi - r.lo) * 100)}%` }} />
        <div className="rb-dot" style={{ left: `${r.est * 100}%` }} />
      </div>
    </div>
  );
  return (
    <div className="rate-bars">
      {bar('focus', `Meals with ${name}`, `${k} of ${n} (${pct(a.est)})`, a)}
      {bar('base', 'Your other meals', `${baseK} of ${baseN} (${pct(b.est)})`, b)}
      <div className="rb-axis"><span>0%</span><span>Shaded: likely range</span><span>100%</span></div>
    </div>
  );
}

function suspectName(s: Suspect) {
  return s.labels.map((l, i) => {
    const min = s.minGrams[s.groups[i]];
    return min != null ? `${l} (about ${fmtGrams(min)} or more)` : l;
  }).join(' + ');
}

function LinkCard({ s, nShuffles }: { s: Suspect; nShuffles: number }) {
  const name = suspectName(s);
  const ratio = rateRatio(s.nExposedFollowed, s.nExposed, s.nOtherFollowed, s.nOther);
  const strength = strengthOf(ratio, s.pValue);
  const sym = CLASS_LABEL[s.symptomClass];
  return (
    <div className="card">
      <div className="link-head">
        <div className="link-title">{name}</div>
        <span className={`badge ${strength === 'possible' ? 'amber' : 'red'}`}>{STRENGTH_LABEL[strength]}</span>
      </div>
      <div>
        {cap(sym)} followed meals with {lower(name)} {ratioSentence(ratio)}.
      </div>
      <RateBars name={lower(name)} k={s.nExposedFollowed} n={s.nExposed} baseK={s.nOtherFollowed} baseN={s.nOther} />
      {s.groups.length > 1 && (
        <div className="notice" style={{ marginTop: 10 }}>
          You have almost always eaten these together, so your logs can't tell which one it is.
        </div>
      )}
      <details className="more">
        <summary>What does this mean?</summary>
        <div className="more-body stack">
          <p>
            The range is a 95% confidence range: given how many meals you've logged, the real figure is very
            likely inside it. More meals make it narrower.
          </p>
          <p>
            Before naming a link, ReacTrack shifts your symptom days against your meal days ({nShuffles} times) to see
            how strong a pattern chance alone produces across all foods at once. This one was stronger than chance
            in at least 19 out of 20 of those. Because it's the strongest of many foods, its real size is more
            likely near the low end of the range.
          </p>
          <p>
            "Linked" doesn't mean it causes your symptoms. To test it, leave it out for two weeks and see whether
            symptoms ease, ideally with a doctor or dietitian. Don't test a food you've had a serious reaction to.
          </p>
        </div>
      </details>
    </div>
  );
}

const VERDICT_BADGE: Record<GroupCheck['verdict'], [string, string]> = {
  supported: ['amber', 'Your logs support this'],
  unlikely: ['green', 'No sign in your logs'],
  unclear: ['gray', 'Not clear yet'],
  'too-few': ['gray', 'Not enough meals yet'],
  'not-ready': ['gray', 'Still learning'],
};

function CheckCard({ allergy, check, model }: { allergy: KnownAllergy; check?: GroupCheck; model: ModelState }) {
  const title = allergyName(allergy);
  const short = lower(allergy.group ? (GROUP_LABEL[allergy.group] ?? groupName(allergy.group)) : title);
  // Free-text entries that map to no ingredient group can only be flagged, not checked.
  if (!allergy.group || !check) {
    return (
      <div className="card">
        <div className="link-head"><div className="link-title">{title}</div><span className="badge gray">Flagged only</span></div>
        <div className="muted">
          Flagged when a label mentions it. ReacTrack can't check it against your logs because it doesn't
          match one of the ingredient groups it tracks.
        </div>
      </div>
    );
  }
  const [tone, badge] = VERDICT_BADGE[check.verdict];
  const others = model.suspects.filter(s => !s.groups.includes(check.group));
  const elsewhere = others.length > 0 && check.verdict !== 'supported'
    ? <div className="notice" style={{ marginTop: 10 }}>
        Your symptoms track something else: {others.map(s => `${lower(suspectName(s))} (${CLASS_LABEL[s.symptomClass]})`).join('; ')}.
      </div>
    : null;
  const best: ClassCounts | undefined = check.best;
  const sym = (c: SymptomClass) => CLASS_LABEL[c];

  let body: ReactNode;
  if (check.verdict === 'not-ready' || check.verdict === 'too-few') {
    body = <div className="muted">
      {check.verdict === 'not-ready'
        ? 'ReacTrack needs a few more weeks of logs before it can check this. '
        : 'ReacTrack needs at least 5 scanned meals with it, on days you checked in, to check this. '}
      So far: {check.nExposed} meal{check.nExposed === 1 ? '' : 's'} with {short}.
    </div>;
  } else if (best) {
    const ratio = rateRatio(best.nExposedFollowed, best.nExposed, best.nOtherFollowed, best.nOther);
    const lead = check.verdict === 'supported'
      ? <>{cap(sym(best.symptomClass))} followed meals with {short} {ratioSentence(ratio)}.</>
      : check.verdict === 'unlikely'
        ? <>Symptoms after meals with {short} came about as often as after your other meals. If it does affect you,
            the effect looks small. This isn't proof it's fine for you.</>
        : <>Your logs can't say yet whether {short} goes with your symptoms. Keep logging and the picture gets clearer.</>;
    body = <>
      <div>{lead}</div>
      <RateBars name={short} k={best.nExposedFollowed} n={best.nExposed} baseK={best.nOtherFollowed} baseN={best.nOther} />
      {best.adjustedFor && (
        <div className="muted small">
          {best.adjustedFor.map(lower).join(' and ')} {best.adjustedFor.length === 1 ? 'already goes' : 'already go'} with
          your {sym(best.symptomClass)}, so meals with and without {best.adjustedFor.length === 1 ? 'it' : 'them'} are
          compared separately.
        </div>
      )}
      {check.verdict === 'unlikely' && check.classes.length > 1 && (
        <div className="muted small">Checked against {check.classes.map(c => sym(c.symptomClass)).join(', ')}; the bars show {sym(best.symptomClass)}.</div>
      )}
    </>;
  }

  return (
    <div className="card">
      <div className="link-head">
        <div className="link-title">{title}</div>
        <span className={`badge ${tone}`}>{badge}</span>
      </div>
      {body}
      {elsewhere}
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
function TestSuggestions({ tests, diagnosed }: { tests: TestSuggestion[]; diagnosed: KnownAllergy[] }) {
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
  const diagnosedGroups = new Set(diagnosed.map(a => a.group).filter(Boolean));
  const shown = tests.filter(t => t.kind === 'apart'
    ? !!t.barcode && !!safeBarcodes?.has(t.barcode)
    : !t.severe && !t.suspectGroups.some(g => diagnosedGroups.has(g)));
  if (shown.length === 0) return null;
  return <>
    <h3 style={{ margin: '16px 0 8px' }}>Tests that would make this clearer</h3>
    {shown.map((t, i) => <TestCard key={i} t={t} />)}
  </>;
}

function TestCard({ t }: { t: TestSuggestion }) {
  const suspect = t.suspectLabels.map(lower).join(' + ');
  const sym = CLASS_LABEL[t.symptomClass];
  if (t.kind === 'apart') {
    const food = t.foodName ?? 'this food';
    const withText = t.withFoods?.length ? t.withFoods.join(' or ') : `food with ${suspect}`;
    return (
      <div className="card">
        <div className="link-head">
          <div className="link-title">Try {food} without {withText}</div>
          <span className="badge accent">Test</span>
        </div>
        <div>
          You had {food} at the same meal as {suspect} {t.nTogether} time{t.nTogether === 1 ? '' : 's'}
          {t.nApart ? `, and without it only ${t.nApart}` : ', and never without it'}. ReacTrack counts your {sym} toward{' '}
          {suspect}, but it can't fully rule out {food}. Eat it a few times this week at meals with no {suspect}{' '}
          and log as usual. If no {sym} follow, that points away from {food}.
        </div>
      </div>
    );
  }
  const [a, b] = t.suspectLabels.map(lower);
  return (
    <div className="card">
      <div className="link-head">
        <div className="link-title">Find out which: {t.suspectLabels.join(' or ')}</div>
        <span className="badge accent">Test</span>
      </div>
      <div>
        You've almost always eaten {a} and {b} together, so your logs can't tell which one goes with your {sym}.
        If neither has given you a serious reaction, have a meal with {a} but no {b}, then a few days later one with{' '}
        {b} but no {a}, and log both. A doctor or dietitian can help plan this.
      </div>
    </div>
  );
}

/** One-page PDF of suspects, ranges and a symptom timeline, made on the device. */
function DoctorReportCard({ model, allergies }: { model: ModelState; allergies: KnownAllergy[] }) {
  const eats = useEats();
  const reactions = useReactions();
  const checkins = useCheckins();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (model.nEats === 0 && model.nReactions === 0) return null;
  const make = async () => {
    if (!eats || !reactions || !checkins) return;
    setBusy(true); setMsg(null);
    try {
      const bytes = buildDoctorReport({ model, eats, reactions, checkins, allergies });
      const fileName = `reactrack-report-${new Date().toISOString().slice(0, 10)}.pdf`;
      if (isNative) {
        const { shareBinary } = await import('../lib/nativeStore');
        await shareBinary(fileName, bytes, 'ReacTrack report');
      } else {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        const a = document.createElement('a');
        a.href = url; a.download = fileName; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (e) {
      setMsg(`Report not made: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return <>
    <h2>For your doctor</h2>
    <div className="card">
      <div className="muted">
        A one-page PDF with the foods your logs link to symptoms, their likely ranges, your allergy list and a
        timeline of your symptoms. It's made on this {isNative ? 'phone' : 'device'}; nothing is uploaded.
      </div>
      <button className="tonal" style={{ marginTop: 12 }} disabled={busy || !eats || !reactions || !checkins} onClick={make}>
        {busy ? 'Making the report…' : isNative ? 'Make and share the report' : 'Download the report'}
      </button>
      {msg && <div className="notice" style={{ marginTop: 10 }}>{msg}</div>}
    </div>
  </>;
}
