import { useRef, useState } from 'react';
import { db, noteUserWrite } from '../db';
import { SYMPTOMS, type SymptomKey } from '../types';
import { useEats, useReactions, useCheckins, fmtTime, toLocalInput, fromLocalInput } from '../hooks';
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

  const relog = async (eatId: number) => {
    const e = eats?.find(x => x.id === eatId);
    if (!e) return;
    const product = await db.products.get(e.barcode);
    await db.eats.add({
      barcode: e.barcode, productName: e.productName, timestamp: clampNow(fromLocalInput(mealWhen)),
      portionGrams: e.portionGrams, unscanned: e.unscanned || undefined,
      exposures: product && !e.unscanned ? exposuresForPortion(product, e.portionGrams) : e.exposures,
    });
    await noteUserWrite();
    setMealSaved(`Logged ${e.productName} at ${fmtTime(clampNow(fromLocalInput(mealWhen)))}.`);
    setTimeout(() => setMealSaved(''), 2500);
  };

  // A meal with unknown ingredients: it never counts as exposed or unexposed,
  // but it takes its share of the blame for a symptom that follows it.
  const logUnscanned = async () => {
    const t = clampNow(fromLocalInput(mealWhen));
    await db.eats.add({
      barcode: 'unscanned', productName: mealNote.trim() || 'Meal I didn\'t scan',
      timestamp: t, portionGrams: 0, exposures: {}, unscanned: true,
    });
    await noteUserWrite();
    setMealNote('');
    setMealSaved(`Logged an unscanned meal at ${fmtTime(t)}.`);
    setTimeout(() => setMealSaved(''), 2500);
  };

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
        <label className="field">What was it? (optional)
          <input value={mealNote} onChange={e => setMealNote(e.target.value)} placeholder="e.g. takeout pad thai" />
        </label>
        <button className="tonal" onClick={logUnscanned}>Log this meal</button>
        <div className="muted small" style={{ marginTop: 8 }}>
          Its ingredients are unknown, so it doesn't count for or against any food. It keeps a symptom
          after it from being blamed only on the food you scanned.
        </div>
      </div>
      <h2>Ate one of these again?</h2>
      <p className="section-note">Tap to log it at the time above.</p>
      <div className="card tight">
        {(eats ?? []).slice(0, 8).map(e => (
          <div className="timeline-item" key={e.id}>
            <div className="timeline-icon"><Icon name="meal" size={20} /></div>
            <div className="timeline-body">
              <div>{e.productName}</div>
              <div className="muted small">{fmtTime(e.timestamp)} · {Math.round(e.portionGrams)} g</div>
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
