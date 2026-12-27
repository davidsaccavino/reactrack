import { useState } from 'react';
import { db } from '../db';
import { useEats, useReactions, useBowels, fmtTime, eatDetail } from '../hooks';
import { stoolLabel, stoolSymptom } from '../lib/stool';
import { symptomDef } from '../types';
import Icon from '../components/Icon';

const FIRST = 8, STEP = 25;

/** Everything logged, newest first, grouped by day, with delete buttons.
 * Shows the latest few and opens further in place. */
export default function LogsList() {
  const eats = useEats() ?? [];
  const reactions = useReactions() ?? [];
  const bowels = useBowels() ?? [];
  const [shown, setShown] = useState(FIRST);

  const all = [
    ...eats.map(e => ({ kind: 'eat' as const, t: e.timestamp, e })),
    ...reactions.map(r => ({ kind: 'reaction' as const, t: r.timestamp, r })),
    ...bowels.map(b => ({ kind: 'bowel' as const, t: b.timestamp, b })),
  ].sort((a, b) => b.t - a.t);
  const items = all.slice(0, shown);
  const days: { label: string; items: typeof items }[] = [];
  for (const it of items) {
    const label = dayLabel(it.t);
    if (days[days.length - 1]?.label !== label) days.push({ label, items: [] });
    days[days.length - 1].items.push(it);
  }

  if (all.length === 0) return <div className="card muted small">Nothing logged yet. Use the buttons at the bottom to log a meal, a symptom or a bowel movement.</div>;
  return (
    <div>
      {days.map(d => <div key={d.label}>
        <div className="day-label">{d.label}</div>
        <div className="card tight">
          {d.items.map(it => it.kind === 'bowel' ? (
            <div className="timeline-item" key={`b${it.b.id}`}>
              <div className="timeline-icon reaction"><Icon name="gut" size={20} /></div>
              <div className="timeline-body">
                <div>Bowel movement
                  <span className="badge gray" style={{ marginLeft: 8 }}>
                    {stoolSymptom(it.b.form) === 'diarrhea' ? 'loose' : stoolSymptom(it.b.form) === 'constipation' ? 'hard' : 'typical'}
                  </span>
                </div>
                <div className="muted small">{fmtTime(it.t)} · type {it.b.form}, {stoolLabel(it.b.form).toLowerCase()}{it.b.urgent ? ' · had to rush' : ''}{it.b.notes ? ` · ${it.b.notes}` : ''}</div>
              </div>
              <button className="timeline-del" aria-label="Delete bowel movement" onClick={() => db.bowels.delete(it.b.id!)}><Icon name="close" size={20} /></button>
            </div>
          ) : it.kind === 'eat' ? (
            <div className="timeline-item" key={`e${it.e.id}`}>
              <div className="timeline-icon"><Icon name="meal" size={20} /></div>
              <div className="timeline-body">
                <div>{it.e.productName}</div>
                <div className="muted small">{fmtTime(it.t)} · {eatDetail(it.e)}</div>
              </div>
              <button className="timeline-del" aria-label={`Delete ${it.e.productName}`} onClick={() => db.eats.delete(it.e.id!)}><Icon name="close" size={20} /></button>
            </div>
          ) : (
            <div className="timeline-item" key={`r${it.r.id}`}>
              <div className="timeline-icon reaction"><Icon name="bolt" size={20} /></div>
              <div className="timeline-body">
                <div>{symptomDef(it.r.symptom).label}
                  <span className="badge gray" style={{ marginLeft: 8 }}>
                    {it.r.severity === 1 ? 'mild' : it.r.severity === 2 ? 'moderate' : 'severe'}
                  </span>
                </div>
                <div className="muted small">{fmtTime(it.t)}{it.r.overnight ? ' · woke up with it' : ''}{it.r.notes ? ` · ${it.r.notes}` : ''}</div>
              </div>
              <button className="timeline-del" aria-label={`Delete ${symptomDef(it.r.symptom).label}`} onClick={() => db.reactions.delete(it.r.id!)}><Icon name="close" size={20} /></button>
            </div>
          ))}
        </div>
      </div>)}
      {all.length > shown && (
        <button className="secondary more-btn" onClick={() => setShown(n => n + STEP)}>
          Show {Math.min(STEP, all.length - shown)} more of {all.length - shown} older
        </button>
      )}
    </div>
  );
}

function dayLabel(t: number): string {
  const d = new Date(t), now = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
