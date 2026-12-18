import { db } from '../db';
import { useEats, useReactions, fmtTime, eatDetail } from '../hooks';
import { symptomDef } from '../types';
import Icon from '../components/Icon';

export default function HistoryPage() {
  const eats = useEats() ?? [];
  const reactions = useReactions() ?? [];

  const items = [
    ...eats.map(e => ({ kind: 'eat' as const, t: e.timestamp, e })),
    ...reactions.map(r => ({ kind: 'reaction' as const, t: r.timestamp, r })),
  ].sort((a, b) => b.t - a.t);
  // group by day, newest first
  const days: { label: string; items: typeof items }[] = [];
  for (const it of items) {
    const label = dayLabel(it.t);
    if (days[days.length - 1]?.label !== label) days.push({ label, items: [] });
    days[days.length - 1].items.push(it);
  }

  return (
    <div>
      {days.map(d => <div key={d.label}>
      <div className="day-label">{d.label}</div>
      <div className="card tight">
        {d.items.map(it => it.kind === 'eat' ? (
          <div className="timeline-item" key={`e${it.e.id}`}>
            <div className="timeline-icon"><Icon name="meal" size={20} /></div>
            <div className="timeline-body">
              <div>{it.e.productName}</div>
              <div className="muted small">{fmtTime(it.t)} · {eatDetail(it.e)}</div>
            </div>
            <button className="timeline-del" aria-label="Delete" onClick={() => db.eats.delete(it.e.id!)}><Icon name="close" size={20} /></button>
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
              <div className="muted small">{fmtTime(it.t)}{it.r.notes ? ` · ${it.r.notes}` : ''}</div>
            </div>
            <button className="timeline-del" aria-label="Delete" onClick={() => db.reactions.delete(it.r.id!)}><Icon name="close" size={20} /></button>
          </div>
        ))}
      </div>
      </div>)}
      {items.length === 0 && <div className="card muted small">Nothing logged yet.</div>}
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
