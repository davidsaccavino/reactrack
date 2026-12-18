import { useRef, useState } from 'react';
import { db, noteUserWrite } from '../db';
import { SYMPTOMS, type SymptomKey } from '../types';
import { useEats, useReactions, useCheckins, useKnownAllergies, fmtTime, toLocalInput, fromLocalInput, eatDetail } from '../hooks';
import { COMMON_ALLERGIES, COMMON_SENSITIVITIES, groupName } from '../lib/allergies';
import { exposuresForPortion } from '../lib/off';
import { dayKey } from '../lib/inference';
import Icon, { PageHead } from '../components/Icon';

const DAY = 86400_000;
const clampNow = (t: number) => (Number.isFinite(t) ? Math.min(t, Date.now()) : Date.now());

export default function LogPage() {
  const [symptom, setSymptom] = useState<SymptomKey | null>(null);
  const [severity, setSeverity] = useState<1 | 2 | 3>(2);
  const [when, setWhen] = useState(() => toLocalInput(Date.now()));
  const [notes, setNotes] = useState('');
  const [saved, setSaved] = useState(false);
  const eats = useEats();
  const formRef = useRef<HTMLDivElement>(null);

  const save = async () => {
    if (!symptom) return;
    await db.reactions.add({
      timestamp: clampNow(fromLocalInput(when)), symptom, severity,
      notes: notes.trim() || undefined,
    });
    await noteUserWrite();
    setSaved(true);
    setSymptom(null); setNotes(''); setWhen(toLocalInput(Date.now()));
    setTimeout(() => setSaved(false), 2500);
  };

  const [mealWhen, setMealWhen] = useState(() => toLocalInput(Date.now()));
  const [mealNote, setMealNote] = useState('');
  const [mealSaved, setMealSaved] = useState('');
  const [place, setPlace] = useState<'home' | 'out'>('home');
  const [picked, setPicked] = useState<string[]>([]);
  const [listedAll, setListedAll] = useState(false); // "none of the other foods were in it"
  const allergies = useKnownAllergies();
  // the person's own allergies and sensitivities first, then the common ones
  const [moreChips, setMoreChips] = useState(false);
  const firstChips = [...new Set([
    ...(allergies ?? []).map(a => a.group).filter((g): g is string => !!g),
    ...COMMON_ALLERGIES,
  ])];
  const chipGroups = moreChips
    ? [...new Set([...firstChips, ...COMMON_SENSITIVITIES])]
    : [...new Set([...firstChips, ...picked])];

  const relog = async (eatId: number) => {
    const e = eats?.find(x => x.id === eatId);
    if (!e) return;
    const product = await db.products.get(e.barcode);
    await db.eats.add({
      barcode: e.barcode, productName: e.productName, timestamp: clampNow(fromLocalInput(mealWhen)),
      portionGrams: e.portionGrams, unscanned: e.unscanned || undefined,
      quick: e.quick || undefined, absent: e.absent,
      exposures: product && !e.unscanned && !e.quick ? exposuresForPortion(product, e.portionGrams) : e.exposures,
    });
    await noteUserWrite();
    setMealSaved(`Logged ${e.productName} at ${fmtTime(clampNow(fromLocalInput(mealWhen)))}.`);
    setTimeout(() => setMealSaved(''), 2500);
  };

  // With nothing ticked, a meal's ingredients are unknown: it never counts as
  // exposed or unexposed, but takes its share of the blame for a symptom that
  // follows it. A quick log names the foods the person knows were in it (no
  // amounts); with "nothing else" ticked, the other foods on the list count as
  // known to be absent.
  const logMeal = async () => {
    const t = clampNow(fromLocalInput(mealWhen));
    const name = mealNote.trim() || (place === 'out' ? 'Meal out' : 'Home-cooked meal');
    if (picked.length) {
      await db.eats.add({
        barcode: 'quick', productName: name, timestamp: t, portionGrams: 0,
        exposures: Object.fromEntries(picked.map(g => [g, 1])), quick: true,
        absent: listedAll ? chipGroups.filter(g => !picked.includes(g)) : undefined,
      });
    } else {
      await db.eats.add({
        barcode: 'unscanned', productName: name,
        timestamp: t, portionGrams: 0, exposures: {}, unscanned: true,
      });
    }
    await noteUserWrite();
    setMealNote(''); setPicked([]); setListedAll(false);
    setMealSaved(`Logged ${name} at ${fmtTime(t)}.`);
    setTimeout(() => setMealSaved(''), 2500);
  };
  const toggle = (g: string) => setPicked(x => x.includes(g) ? x.filter(y => y !== g) : [...x, g]);

  // recent foods, each once (the newest log of it)
  const recent: NonNullable<typeof eats> = [];
  const seen = new Set<string>();
  for (const e of eats ?? []) {
    const key = e.quick || e.unscanned ? `${e.barcode}|${e.productName}|${Object.keys(e.exposures).sort().join(',')}` : e.barcode;
    if (seen.has(key)) continue;
    seen.add(key); recent.push(e);
    if (recent.length >= 10) break;
  }

  const win = symptom ? SYMPTOMS.find(s => s.key === symptom)!.windowHours : null;

  return (
    <div>
      <PageHead title="Log" sub="Record symptoms when they happen, and meals you didn't scan." />
      <CheckInCard onLogSymptoms={() => formRef.current?.scrollIntoView({ behavior: 'smooth' })} />
      <div ref={formRef} />
      <h2>What did you feel?</h2>
      {saved && <div className="notice">Saved. ReacTrack links it to what you ate in the hours before.</div>}
      <div className="symptom-grid">
        {SYMPTOMS.map(s => (
          <button key={s.key} className={symptom === s.key ? 'sel' : ''}
            onClick={() => setSymptom(s.key)}>{s.label}</button>
        ))}
      </div>
      <div className="seg">
        {([1, 2, 3] as const).map(sv => (
          <button key={sv} className={severity === sv ? 'sel' : ''} onClick={() => setSeverity(sv)}>
            {sv === 1 ? 'Mild' : sv === 2 ? 'Moderate' : 'Severe'}
          </button>
        ))}
      </div>
      <label className="field">When did it start?
        <input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} />
      </label>
      {win && <div className="muted small" style={{ marginBottom: 12, marginTop: -6 }}>
        Linked to food eaten {win[0] < 1 ? `${Math.round(win[0] * 60)} min` : `${win[0]} h`} to {win[1]} h before it started.
      </div>}
      <label className="field">Notes (optional)
        <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="anything unusual" />
      </label>
      <button className="primary" disabled={!symptom} onClick={save}>Save symptom</button>

      <h2>Log a meal you didn't scan</h2>
      {mealSaved && <div className="notice">{mealSaved}</div>}
      <div className="card">
        <label className="field">When did you eat?
          <input type="datetime-local" value={mealWhen} max={toLocalInput(Date.now())}
            onChange={e => setMealWhen(e.target.value)} />
        </label>
        <div className="seg small">
          <button className={place === 'home' ? 'sel' : ''} onClick={() => setPlace('home')}>Cooked at home</button>
          <button className={place === 'out' ? 'sel' : ''} onClick={() => setPlace('out')}>Restaurant or takeout</button>
        </div>
        <label className="field">What was it? (optional)
          <input value={mealNote} onChange={e => setMealNote(e.target.value)}
            placeholder={place === 'out' ? 'e.g. takeout pad thai' : 'e.g. chicken stir-fry'} />
        </label>
        <div className="field-label">What was in it? Tap any you know</div>
        <div className="chips">
          {chipGroups.map(g => (
            <button key={g} className={`chip${picked.includes(g) ? ' sel' : ''}`} onClick={() => toggle(g)}>{groupName(g)}</button>
          ))}
          {!moreChips && <button className="text" onClick={() => setMoreChips(true)}>More foods</button>}
        </div>
        {picked.length > 0 && (
          <label className="check-row" style={{ marginBottom: 12 }}>
            <input type="checkbox" checked={listedAll} onChange={e => setListedAll(e.target.checked)} />
            <span>None of the other foods above were in it</span>
          </label>
        )}
        <button className="tonal" onClick={logMeal}>Log this meal</button>
        <div className="muted small" style={{ marginTop: 8 }}>
          {picked.length === 0
            ? <>With nothing tapped, its ingredients are unknown: it doesn't count for or against any food, but it
                keeps a symptom after it from being blamed only on the food you scanned.</>
            : listedAll
              ? <>It counts for the foods you tapped and against the other foods shown above. It doesn't count
                  toward amounts, which need a scanned label.</>
              : <>It counts for the foods you tapped. The other foods on the list are left unknown, since a
                  {place === 'out' ? ' restaurant' : ''} meal can hide ingredients like butter or garlic.</>}
        </div>
      </div>
      <h2>Ate one of these again?</h2>
      <p className="section-note">Tap to log it at the time above.</p>
      <div className="card tight">
        {recent.map(e => (
          <div className="timeline-item" key={e.id}>
            <div className="timeline-icon"><Icon name="meal" size={20} /></div>
            <div className="timeline-body">
              <div>{e.productName}</div>
              <div className="muted small">{fmtTime(e.timestamp)} · {eatDetail(e)}</div>
            </div>
            <button className="timeline-del" aria-label="Ate this again at the time above" title="Ate this again at the time above"
              onClick={() => relog(e.id!)}><Icon name="repeat" size={20} /></button>
          </div>
        ))}
        {(eats ?? []).length === 0 && <div className="muted small">No meals logged yet — scan something first.</div>}
      </div>
    </div>
  );
}

/** End-of-day check-in. A day only counts as a day without symptoms once
 * you've said you logged everything that day; days you didn't check in
 * are left out of the analysis instead of being read as symptom-free. */
function CheckInCard({ onLogSymptoms }: { onLogSymptoms: () => void }) {
  const checkins = useCheckins();
  const reactions = useReactions();
  if (!checkins || !reactions) return null;
  const now = new Date();
  const today = dayKey(now.getTime());
  const yesterday = dayKey(now.getTime() - DAY);
  const have = new Set(checkins.map(c => c.day));
  const day = !have.has(yesterday) && checkins.length + reactions.length > 0 ? yesterday
    : now.getHours() >= 17 && !have.has(today) ? today : null;
  if (!day) return null;
  const label = day === today ? 'today' : 'yesterday';
  const nOnDay = reactions.filter(r => dayKey(r.timestamp) === day).length;
  const confirm = async () => {
    await db.checkins.put({ day, status: nOnDay > 0 ? 'some' : 'none', at: Date.now() });
    await noteUserWrite();
  };
  return (
    <div className="card" style={{ background: 'var(--primary-container)', color: 'var(--on-primary-container)', borderColor: 'transparent' }}>
      <h3>Daily check-in: did you log all of {label}'s symptoms?</h3>
      <div className="small" style={{ marginBottom: 12 }}>
        {nOnDay === 0 ? `You haven't logged any for ${label}.` : `You've logged ${nOnDay} for ${label}.`}{' '}
        Only days you confirm count, so a day you skip isn't mistaken for a day without symptoms.
      </div>
      <div className="stack">
        <button className="primary" onClick={confirm}>
          {nOnDay === 0 ? `No symptoms ${label}` : 'Yes, all logged'}
        </button>
        <button className="secondary" style={{ color: 'inherit' }} onClick={onLogSymptoms}>Log a symptom first</button>
      </div>
    </div>
  );
}
