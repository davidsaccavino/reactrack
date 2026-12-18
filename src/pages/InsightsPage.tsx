import { useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { EatEvent, ModelState, Suspect, GroupCheck, ClassCounts, SymptomClass, TestSuggestion } from '../types';
import { CLASS_LABEL } from '../types';
import { db } from '../db';
import { fmtGrams, useCheckins, useEats, useNutrition, useReactions } from '../hooks';
import { patternName } from '../lib/mealPatterns';
import { isNative } from '../lib/platform';
import { buildDoctorReport } from '../lib/doctorReport';
import { rankLinks, rateRatio, strengthOf, STRENGTH_LEVEL, STRENGTH_MEANS, STRENGTH_MEANS_CHANCE, STRENGTH_WORD } from '../lib/stats';
import { DoseBars, ThresholdStep } from './AccuracyCards';
import { everyday, servingUnit } from '../lib/servings';
import { allergyName, checkProductAllergies, groupName, type KnownAllergy } from '../lib/allergies';
import { GROUP_LABEL } from '../lib/triggers';
import Icon, { ToneBadge, type IconName, type Tone } from '../components/Icon';
import { CompareDots, Rings, StrengthScale, TimesStrip, type RingPart } from '../components/viz';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Milk / dairy" -> "milk / dairy" for use mid-sentence (keeps acronyms). */
const lower = (s: string) => /^[A-Z]{2}/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);

/** Class of symptoms -> its icon. */
export const CLASS_ICON: Record<SymptomClass, IconName> = { gi: 'gut', skin: 'skin', neuro: 'head', other: 'dots' };

/**
 * The results part of the home screen: learning rings until there's enough
 * to go on, then each linked food as a picture, the user's own suspected
 * allergies checked against their logs, tests that would settle a tie, and
 * the doctor report.
 */
export default function ResultsSection({ model, allergies }: { model?: ModelState; allergies?: KnownAllergy[] }) {
  if (!model) return null;
  const diagnosed = (allergies ?? []).filter(a => a.kind === 'diagnosed');

  return (
    <>
      {!model.ready && <ReadinessCard r={model.readiness} />}

      {model.ready && model.suspects.length === 0 && !model.patterns?.length && (
        <div className="card appear">
          <div className="card-head">
            <span className="card-icon"><Icon name="sparkle" size={20} /></span>
            <h3>No links found yet</h3>
          </div>
          <div className="muted">
            Across {model.nAnalysed} meals, no food is followed by symptoms more often than chance would explain.
            A real link usually shows up within a few weeks.
          </div>
        </div>
      )}

      {model.suspects.length > 0 && <>
        <h2>Linked to your symptoms</h2>
        {rankLinks(model.suspects).map((s, i) => <LinkCard key={`${s.groups.join('+')}-${s.symptomClass}`} s={s} nShuffles={model.nPermutations} delay={i * 80} />)}
        <TestSuggestions tests={model.tests ?? []} diagnosed={diagnosed} />
      </>}

      {!!model.patterns?.length && <>
        <h2>Meal patterns</h2>
        {rankLinks(model.patterns).map((s, i) => <PatternCard key={`${s.groups.join('+')}-${s.symptomClass}`} s={s} delay={i * 80} />)}
      </>}

    </>
  );
}

/** The person's allergy list, always on the home screen: suspected ones with
 * what the logs say, diagnosed ones as always-flagged chips. */
export function AllergiesSection({ model, allergies, onEdit }: {
  model?: ModelState; allergies?: KnownAllergy[]; onEdit: () => void;
}) {
  if (!allergies) return null;
  const diagnosed = allergies.filter(a => a.kind === 'diagnosed');
  const suspected = allergies.filter(a => a.kind === 'suspected');
  return (
    <>
      {allergies.length === 0 && (
        <div className="card appear">
          <div className="muted" style={{ marginBottom: 10 }}>
            None listed. Add any you have, and ReacTrack flags them when you scan and checks the ones you're unsure of against your logs.
          </div>
          <button className="tonal" onClick={onEdit}>Add allergies</button>
        </div>
      )}
      {model && suspected.map(a => {
        const check = model.checks.find(c => c.group === a.group);
        return <CheckCard key={a.id} allergy={a} check={check} model={model} />;
      })}
      {diagnosed.length > 0 && (
        <div className="card appear">
          <div className="card-head">
            <span className="card-icon" style={{ background: 'var(--red-bg)', color: 'var(--on-red-bg)' }}><Icon name="shield" size={20} /></span>
            <h3>Diagnosed</h3>
            <ToneBadge tone="red">Always flagged</ToneBadge>
          </div>
          <div className="chips" style={{ marginBottom: 6 }}>
            {diagnosed.map(a => <span key={a.id} className="badge red">{allergyName(a)}</span>)}
          </div>
          <div className="muted small">Never tested against your logs. Don't eat them to test.</div>
        </div>
      )}
      {allergies.length > 0 && <button className="tonal" onClick={onEdit}>Edit your list</button>}
    </>
  );
}

function ReadinessCard({ r }: { r: ModelState['readiness'] }) {
  const parts: RingPart[] = [
    { value: r.days / r.daysNeeded, color: 'var(--primary)', label: 'Days', count: `${Math.min(r.days, r.daysNeeded)}/${r.daysNeeded}` },
    { value: r.analysedMeals / r.mealsNeeded, color: 'var(--meal)', label: 'Scanned meals', count: `${Math.min(r.analysedMeals, r.mealsNeeded)}/${r.mealsNeeded}` },
    { value: r.reactions / r.reactionsNeeded, color: 'var(--symptom)', label: 'Symptoms', count: `${Math.min(r.reactions, r.reactionsNeeded)}/${r.reactionsNeeded}` },
  ];
  return (
    <div className="card appear">
      <div className="card-head">
        <span className="card-icon"><Icon name="sparkle" size={20} /></span>
        <h3>Learning your patterns</h3>
      </div>
      <Rings parts={parts} />
      <div className="muted small" style={{ marginTop: 12 }}>
        Close all three rings and ReacTrack can tell a real link from chance.
      </div>
    </div>
  );
}

/** "Milk / dairy (larger servings)": the engine found the link only above
 * the middle of the amounts this person usually eats, which "43 g" wouldn't say. */
function suspectName(s: Suspect) {
  return s.labels.map((l, i) => s.minGrams[s.groups[i]] != null ? `${l} (larger servings)` : l).join(' + ');
}

/** What "larger servings" means for this link, in grams, for the explainer. */
function servingNote(s: Suspect, eats?: EatEvent[]): string | null {
  const parts = s.labels.flatMap((l, i) => {
    const min = s.minGrams[s.groups[i]];
    if (min == null) return [];
    const unit = eats && servingUnit([s.groups[i]], min, eats);
    return [`${lower(l)}, about ${unit ? `${everyday(min, unit)} (${fmtGrams(min)})` : fmtGrams(min)} or more`];
  });
  return parts.length ? `"Larger servings" means more than you usually have: ${parts.join('; ')}. Half your servings are at least that much.` : null;
}

/** The grams behind "symptoms start from about…", for the explainer. */
function ThresholdNote({ s, sym }: { s: Suspect; sym: string }) {
  const eats = useEats();
  const th = s.threshold!;
  const unit = eats && servingUnit(s.groups, th.from, eats);
  if (!unit) return null;
  const food = lower(suspectName(s));
  return (
    <p>
      Where symptoms start: meals with up to {everyday(th.upTo, unit)} ({fmtGrams(th.upTo)} of {food}) were followed
      by {sym} {Math.round(th.below * 100)}% of the time ({th.nBelow} meals). From {everyday(th.from, unit)}
      ({fmtGrams(th.from)}) it was {Math.round(th.above * 100)}% ({th.nAbove} meals). The switch is most likely
      somewhere between {fmtGrams(th.lo)} and {fmtGrams(th.hi)}.
      {unit.fromProduct ? ` There's no everyday measure for ${food}, so amounts are in ${unit.many}, the product you've logged it in most.` : ''}
      {' '}Amounts are estimated from ingredient lists, so treat them as rough, and this isn't a safe amount: a
      smaller serving can still bring symptoms on.
    </p>
  );
}

function LinkCard({ s, nShuffles, delay }: { s: Suspect; nShuffles: number; delay: number }) {
  const name = suspectName(s);
  const ratio = rateRatio(s.nExposedFollowed, s.nExposed, s.nOtherFollowed, s.nOther);
  const strength = strengthOf(ratio, s.pValue, s.probability);
  const sym = CLASS_LABEL[s.symptomClass];
  const eats = useEats();
  return (
    <div className="card appear" style={{ animationDelay: `${delay}ms` }}>
      <div className="card-head">
        <span className="card-icon symptom"><Icon name={CLASS_ICON[s.symptomClass]} size={20} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="link-title">{name}</div>
          <div className="muted small">{cap(sym)} after eating it</div>
        </div>
        <StrengthScale level={STRENGTH_LEVEL[strength]} word={STRENGTH_WORD[strength]} />
      </div>
      <TimesStrip ratio={ratio} />
      <div style={{ height: 12 }} />
      <CompareDots label={`With ${lower(name)}`} k={s.nExposedFollowed} n={s.nExposed} tone="focus" />
      <CompareDots label="Your other meals" k={s.nOtherFollowed} n={s.nOther} tone="base" />
      <div className="viz-legend" style={{ marginTop: 0 }}>
        <span><i style={{ background: 'var(--symptom)' }} />Symptoms followed</span>
        <span><i style={{ border: '1.5px solid var(--outline)' }} />No symptoms</span>
      </div>
      {s.threshold && <ThresholdStep th={s.threshold} groups={s.groups} symptom={sym} />}
      {s.dose && <DoseBars dose={s.dose} groups={s.groups} />}
      {s.groups.length > 1 && (
        <div className="notice" style={{ marginTop: 10 }}>
          You've almost always eaten these together, so your logs can't tell which one it is.
        </div>
      )}
      <details className="more">
        <summary>What does this mean?</summary>
        <div className="more-body stack">
          {s.threshold && <ThresholdNote s={s} sym={sym} />}
          <p>
            Each dot is a meal. A filled dot means {sym} followed it. The big number is how many times as often that
            happened after meals with {lower(name)} than after your other meals. The shaded band is the likely range
            (95% confidence): given how many meals you've logged, the real figure is very likely inside it. More meals
            make it narrower.
          </p>
          <p>
            Before naming a link, ReacTrack shifts your symptom days against your meal days ({nShuffles} times) to see
            how strong a pattern chance alone produces across all foods at once. This one was stronger than chance
            in at least 19 out of 20 of those. Because it's the strongest of many foods, its real size is more
            likely near the low end of the range.
          </p>
          <p>
            {s.probability != null
              ? <>Link strength {STRENGTH_WORD[strength]} means {STRENGTH_MEANS_CHANCE[strength]}. Weak, Medium and Strong all
                  passed the chance check above; the strength says how sure ReacTrack is that this food, and not
                  something eaten with it, plays a part. It weighs all your foods at once.</>
              : <>Link strength {STRENGTH_WORD[strength]} means {STRENGTH_MEANS[strength]}. Weak, Medium and Strong all
                  passed the chance check above; the strength says how big the difference is.</>}
          </p>
          {servingNote(s, eats) && <p>{servingNote(s, eats)}</p>}
          <p>
            "Linked" doesn't mean it causes your symptoms. To test it, leave it out for two weeks and see whether
            symptoms ease, ideally with a doctor or dietitian. Don't test a food you've had a serious reaction to.
          </p>
        </div>
      </details>
    </div>
  );
}

/** A meal pattern ("meals with about 40 g of fat or more"), worded as a pattern, never a diagnosis. */
function PatternCard({ s, delay }: { s: Suspect; delay: number }) {
  const hideCalories = !!useNutrition()?.hideCalories;
  const name = patternName(s, hideCalories);
  const ratio = rateRatio(s.nExposedFollowed, s.nExposed, s.nOtherFollowed, s.nOther);
  const strength = strengthOf(ratio, s.pValue, s.probability);
  const sym = CLASS_LABEL[s.symptomClass];
  return (
    <div className="card appear" style={{ animationDelay: `${delay}ms` }}>
      <div className="card-head">
        <span className="card-icon symptom"><Icon name={CLASS_ICON[s.symptomClass]} size={20} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="link-title">{name}</div>
          <div className="muted small">{cap(sym)} after meals like these</div>
        </div>
        <StrengthScale level={STRENGTH_LEVEL[strength]} word={STRENGTH_WORD[strength]} />
      </div>
      <TimesStrip ratio={ratio} />
      <div style={{ height: 12 }} />
      <CompareDots label="Meals like these" k={s.nExposedFollowed} n={s.nExposed} tone="focus" />
      <CompareDots label="Your other meals" k={s.nOtherFollowed} n={s.nOther} tone="base" />
      <div className="viz-legend" style={{ marginTop: 0 }}>
        <span><i style={{ background: 'var(--symptom)' }} />Symptoms followed</span>
        <span><i style={{ border: '1.5px solid var(--outline)' }} />No symptoms</span>
      </div>
      <details className="more">
        <summary>What does this mean?</summary>
        <div className="more-body stack">
          <p>
            This is a pattern in your logs, worked out from the calories and macros of what you logged: {sym} followed
            meals like these more often than your other meals, more than chance would explain. It's about the meal as a
            whole, so no single food in it is named, and ReacTrack checked your foods with this pattern taken into
            account.
          </p>
          <p>
            It isn't a diagnosis. Smaller meals, or spreading the same food over the day, is one way to see whether
            symptoms ease. If they keep happening, mention the pattern to your doctor.
          </p>
        </div>
      </details>
    </div>
  );
}

const VERDICT_BADGE: Record<GroupCheck['verdict'], [Tone, string]> = {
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
      <div className="card appear">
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
    const need = 5;
    body = <>
      <div className="muted small" style={{ marginBottom: 8 }}>
        {check.verdict === 'not-ready'
          ? 'Needs a few more weeks of logs before it can be checked.'
          : `Needs ${need} scanned meals with ${short}, on days you checked in.`}
      </div>
      <div className="dots focus" role="img" aria-label={`${check.nExposed} of ${need} meals with ${short} so far`}>
        {Array.from({ length: Math.max(need, check.nExposed) }, (_, i) => (
          <i key={i} className={i < check.nExposed ? 'hit' : ''} style={i < check.nExposed ? { background: 'var(--meal)', borderColor: 'var(--meal)' } : undefined} />
        ))}
      </div>
    </>;
  } else if (best) {
    const ratio = rateRatio(best.nExposedFollowed, best.nExposed, best.nOtherFollowed, best.nOther);
    const lead = check.verdict === 'supported'
      ? null
      : check.verdict === 'unlikely'
        ? <>About as often as after your other meals. If it affects you, the effect looks small. This isn't proof it's fine for you.</>
        : <>Too close to call yet. Keep logging and the picture gets clearer.</>;
    body = <>
      <div className="muted small" style={{ marginBottom: 6 }}>{cap(sym(best.symptomClass))} after meals with {short}</div>
      {check.verdict === 'supported' && <TimesStrip ratio={ratio} />}
      {lead && <div className="small" style={{ marginBottom: 10 }}>{lead}</div>}
      <div style={{ height: 6 }} />
      <CompareDots label={`With ${short}`} k={best.nExposedFollowed} n={best.nExposed} tone="focus" />
      <CompareDots label="Your other meals" k={best.nOtherFollowed} n={best.nOther} tone="base" />
      {best.adjustedFor && (
        <div className="muted small">
          {cap(best.adjustedFor.map(lower).join(' and '))} {best.adjustedFor.length === 1 ? 'already goes' : 'already go'} with
          your {sym(best.symptomClass)}, so meals with and without {best.adjustedFor.length === 1 ? 'it' : 'them'} are
          compared separately.
        </div>
      )}
      {check.verdict === 'unlikely' && check.classes.length > 1 && (
        <div className="muted small">Checked against {check.classes.map(c => sym(c.symptomClass)).join(', ')}; the dots show {sym(best.symptomClass)}.</div>
      )}
    </>;
  }

  return (
    <div className="card appear">
      <div className="link-head">
        <div className="link-title">{title}</div>
        <ToneBadge tone={tone}>{badge}</ToneBadge>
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
    <h2>Tests that would make this clearer</h2>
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
  const [a, b] = t.suspectLabels.map(lower);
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

/** One-page PDF of suspects, ranges and a symptom timeline, made on the device. */
export function DoctorReportCard({ model, allergies }: { model: ModelState; allergies: KnownAllergy[] }) {
  const eats = useEats();
  const reactions = useReactions();
  const checkins = useCheckins();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const empty = model.nEats === 0 && model.nReactions === 0;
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
  return (
    <div className="card appear">
      <div className="card-head">
        <span className="card-icon"><Icon name="file" size={20} /></span>
        <h3>Report for your doctor</h3>
      </div>
      <div className="muted small">
        {empty ? 'Available once you have logged some meals and symptoms. ' : ''}
        Linked foods with their ranges, your allergy list, a symptom timeline and patterns worth
        discussing with your doctor. Made on this {isNative ? 'phone' : 'device'}; nothing is uploaded.
      </div>
      <button className="tonal" style={{ marginTop: 12 }} disabled={empty || busy || !eats || !reactions || !checkins} onClick={make}>
        {busy ? 'Making the report…' : isNative ? 'Make and share the report' : 'Download the report'}
      </button>
      {msg && <div className="notice" style={{ marginTop: 10 }}>{msg}</div>}
    </div>
  );
}
