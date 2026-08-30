import type { ModelState } from '../types';

export default function InsightsPage({ model }: { model?: ModelState }) {
  if (!model) return <div className="muted">Loading…</div>;

  const shown = model.groupStats.filter(s => s.nExposed > 0);
  const suspects = shown.filter(s => s.suspicion === 'high' || s.suspicion === 'possible');
  const rest = shown.filter(s => s.suspicion !== 'high' && s.suspicion !== 'possible');

  return (
    <div>
      <h1>Your suspected triggers</h1>

      <div className="card tight">
        <div className="stat-row">
          <span className="muted">Eating events logged</span><b>{model.nEvents}</b>
        </div>
        <div className="stat-row">
          <span className="muted">…followed by a reaction</span><b>{model.nReactedEvents}</b>
        </div>
        <div className="stat-row">
          <span className="muted">Baseline reaction rate</span>
          <b>{(model.baselineRate * 100).toFixed(0)}%</b>
        </div>
        <div className="stat-row">
          <span className="muted">Model status</span>
          <span className={`badge ${model.ready ? 'low' : 'gray'}`}>
            {model.ready ? 'ACTIVE' : 'LEARNING'}
          </span>
        </div>
      </div>

      {!model.ready && (
        <div className="notice">
          The model activates at 10+ eating events with at least 3 reaction-linked and
          3 clean ones. Until then, keep scanning and logging — every clean meal is
          evidence too.
        </div>
      )}

      {suspects.length > 0 && <>
        <h2>Suspects</h2>
        {suspects.map(s => <StatCard key={s.group} s={s} />)}
      </>}

      {rest.length > 0 && <>
        <h2>Everything you've been exposed to</h2>
        {rest.map(s => <StatCard key={s.group} s={s} />)}
      </>}

      {shown.length === 0 && <div className="muted">No exposures recorded yet.</div>}
    </div>
  );
}

function StatCard({ s }: { s: import('../types').GroupStats }) {
  return (
    <div className="card tight">
      <div className="stat-row" style={{ borderBottom: 'none', paddingBottom: 2 }}>
        <b>{s.label}</b>
        <span className={`badge ${s.suspicion}`}>{s.suspicion.toUpperCase()}</span>
      </div>
      <div className="muted small">
        Reacted after {s.nExposedReacted}/{s.nExposed} exposures
        ({(s.pExposed * 100).toFixed(0)}%, 95% CI {(s.ciLow * 100).toFixed(0)}–{(s.ciHigh * 100).toFixed(0)}%)
        vs {(s.baseline * 100).toFixed(0)}% when not exposed
        {s.relativeRisk >= 1.05 || s.relativeRisk <= 0.95
          ? ` — ${s.relativeRisk.toFixed(1)}× relative risk` : ''}
        {Math.abs(s.lrWeight) > 0.05
          ? ` · model weight ${s.lrWeight > 0 ? '+' : ''}${s.lrWeight.toFixed(2)}` : ''}
      </div>
    </div>
  );
}
