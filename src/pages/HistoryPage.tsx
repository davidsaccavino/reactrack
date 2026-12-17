import { db } from '../db';
import { useEats, useReactions, fmtTime } from '../hooks';
import { symptomDef } from '../types';
import Icon, { PageHead } from '../components/Icon';

export default function HistoryPage() {
  const eats = useEats() ?? [];
  const reactions = useReactions() ?? [];

  const items = [
    ...eats.map(e => ({ kind: 'eat' as const, t: e.timestamp, e })),
    ...reactions.map(r => ({ kind: 'reaction' as const, t: r.timestamp, r })),
  ].sort((a, b) => b.t - a.t);

  return (
    <div>
      <PageHead title="History" sub="Everything you've logged, newest first." />
      <div className="card tight">
        {items.map(it => it.kind === 'eat' ? (
          <div className="timeline-item" key={`e${it.e.id}`}>
            <div className="timeline-icon"><Icon name="meal" size={20} /></div>
            <div className="timeline-body">
              <div>{it.e.productName}</div>
              <div className="muted small">{fmtTime(it.t)} · {it.e.unscanned ? 'not scanned' : `${Math.round(it.e.portionGrams)} g`}</div>
            </div>
            <button className="timeline-del" aria-label="Delete" onClick={() => db.eats.delete(it.e.id!)}><Icon name="close" size={20} /></button>
          </div>
        ) : (
          <div className="timeline-item" key={`r${it.r.id}`}>
            <div className="timeline-icon reaction"><Icon name="bolt" size={20} /></div>
            <div className="timeline-body">
              <div>{symptomDef(it.r.symptom).label}
                <span className={`badge ${it.r.severity === 3 ? 'red' : it.r.severity === 2 ? 'amber' : 'gray'}`} style={{ marginLeft: 8 }}>
                  {it.r.severity === 1 ? 'mild' : it.r.severity === 2 ? 'moderate' : 'severe'}
                </span>
              </div>
              <div className="muted small">{fmtTime(it.t)}{it.r.notes ? ` · ${it.r.notes}` : ''}</div>
            </div>
            <button className="timeline-del" aria-label="Delete" onClick={() => db.reactions.delete(it.r.id!)}><Icon name="close" size={20} /></button>
          </div>
        ))}
        {items.length === 0 && <div className="muted small">Nothing logged yet.</div>}
      </div>
    </div>
  );
}
