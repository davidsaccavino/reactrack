import { useState } from 'react';
import { db } from '../db';
import { SYMPTOMS, type SymptomKey } from '../types';
import { useEats, fmtTime, toLocalInput, fromLocalInput } from '../hooks';
import { exposuresForPortion } from '../lib/off';

export default function LogPage() {
  const [symptom, setSymptom] = useState<SymptomKey | null>(null);
  const [severity, setSeverity] = useState<1 | 2 | 3>(2);
  const [when, setWhen] = useState(() => toLocalInput(Date.now()));
  const [notes, setNotes] = useState('');
  const [saved, setSaved] = useState(false);
  const eats = useEats();

  const save = async () => {
    if (!symptom) return;
    await db.reactions.add({
      timestamp: fromLocalInput(when), symptom, severity,
      notes: notes.trim() || undefined,
    });
    setSaved(true);
    setSymptom(null); setNotes(''); setWhen(toLocalInput(Date.now()));
    setTimeout(() => setSaved(false), 2500);
  };

  const relog = async (eatId: number) => {
    const e = eats?.find(x => x.id === eatId);
    if (!e) return;
    const product = await db.products.get(e.barcode);
    await db.eats.add({
      barcode: e.barcode, productName: e.productName, timestamp: Date.now(),
      portionGrams: e.portionGrams,
      exposures: product ? exposuresForPortion(product, e.portionGrams) : e.exposures,
    });
  };

  const win = symptom ? SYMPTOMS.find(s => s.key === symptom)!.windowHours : null;

  return (
    <div>
      <h1>Log a reaction</h1>
      {saved && <div className="notice">Reaction saved — it's linked to whatever you ate in its onset window.</div>}
      <div className="symptom-grid">
        {SYMPTOMS.map(s => (
          <button key={s.key} className={symptom === s.key ? 'sel' : ''}
            onClick={() => setSymptom(s.key)}>{s.label}</button>
        ))}
      </div>
      <div className="sev-row">
        {([1, 2, 3] as const).map(sv => (
          <button key={sv} className={severity === sv ? 'sel' : ''} onClick={() => setSeverity(sv)}>
            {sv === 1 ? 'Mild' : sv === 2 ? 'Moderate' : 'Severe'}
          </button>
        ))}
      </div>
      <label className="field">When did it start?
        <input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} />
      </label>
      {win && <div className="muted small" style={{ marginBottom: 10 }}>
        Will be attributed to food eaten {win[0]}–{win[1]} h before onset.
      </div>}
      <label className="field">Notes (optional)
        <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="anything unusual" />
      </label>
      <button className="primary" disabled={!symptom} onClick={save}>Save reaction</button>

      <h2>Recent meals — tap to log again</h2>
      <div className="card tight">
        {(eats ?? []).slice(0, 8).map(e => (
          <div className="timeline-item" key={e.id}>
            <div className="timeline-icon">🍽️</div>
            <div className="timeline-body">
              <div>{e.productName}</div>
              <div className="muted small">{fmtTime(e.timestamp)} · {Math.round(e.portionGrams)} g</div>
            </div>
            <button className="timeline-del" title="Ate this again now" onClick={() => relog(e.id!)}>↻</button>
          </div>
        ))}
        {(eats ?? []).length === 0 && <div className="muted small">No meals logged yet — scan something first.</div>}
      </div>
    </div>
  );
}
