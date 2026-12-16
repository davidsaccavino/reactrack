import type { ModelState, Suspect } from '../types';
import { CLASS_LABEL } from '../types';
import { fmtGrams } from '../hooks';

const pct = (x: number) => `${Math.round(x * 100)}%`;

export default function InsightsPage({ model }: { model?: ModelState }) {
  if (!model) return <div className="muted">Loading…</div>;
  const r = model.readiness;
  const shown = model.groups.filter(g => g.nExposed > 0).sort((a, b) => b.nExposed - a.nExposed);

  return (
    <div>
      <h1>Your suspected triggers</h1>

      <div className="card tight">
        <div className="stat-row"><span className="muted">Meals logged</span><b>{model.nEats}</b></div>
        <div className="stat-row"><span className="muted">…scanned, on days that count</span><b>{model.nAnalysed}</b></div>
        <div className="stat-row"><span className="muted">Symptoms logged</span><b>{model.nReactions}</b></div>
        <div className="stat-row"><span className="muted">Days checked in</span><b>{model.nCheckinDays}</b></div>
      </div>

      {model.legacyDays > 0 && (
        <div className="muted small" style={{ margin: '4px 0 10px' }}>
          {model.legacyDays} day{model.legacyDays === 1 ? '' : 's'} from before you started checking in are
          counted as if every symptom was logged.
        </div>
      )}

      {!model.ready && (
        <div className="notice">
          Not enough data yet. Naming a trigger needs {r.daysNeeded} days of logs ({r.days} so far),{' '}
          {r.mealsNeeded} scanned meals on those days ({r.analysedMeals}) and {r.reactionsNeeded} logged
          symptoms ({r.reactions}). Fewer than that, and a pattern can't be told apart from chance.
        </div>
      )}

      {model.ready && model.suspects.length === 0 && (
        <div className="notice">
          Nothing stands out beyond chance yet. With {model.nAnalysed} meals checked, no ingredient group is
          followed by symptoms more often than a random reshuffle of your days would produce.
        </div>
      )}

      {model.suspects.length > 0 && <>
        <h2>Suspects</h2>
        {model.suspects.map((s, i) => <SuspectCard key={i} s={s} />)}
        <div className="muted small" style={{ marginBottom: 10 }}>
          Each suspect passed a check across every ingredient group at once: your symptom days were shifted
          against your meal days {model.nPermutations} times, and a pattern this strong came up by chance in
          fewer than 1 in 20 of them. A suspect is a lead to test (for example by leaving it out for two weeks),
          not a diagnosis.
        </div>
      </>}

      {shown.length > 0 && <>
        <h2>What you've eaten</h2>
        <div className="card tight">
          {shown.map(g => (
            <div className="stat-row" key={g.group}>
              <span>{g.label}</span>
              <span className="muted small">
                {g.nExposed} meal{g.nExposed === 1 ? '' : 's'}, {g.nExposedFollowed} followed by symptoms
              </span>
            </div>
          ))}
        </div>
      </>}

      {shown.length === 0 && <div className="muted">No scanned meals on checked-in days yet.</div>}
    </div>
  );
}

function SuspectCard({ s }: { s: Suspect }) {
  const name = s.labels.map((l, i) => {
    const min = s.minGrams[s.groups[i]];
    return min != null ? `${l} in larger amounts (about ${fmtGrams(min)} or more)` : l;
  }).join(' + ');
  const rate = s.nExposed ? s.nExposedFollowed / s.nExposed : 0;
  return (
    <div className="card tight">
      <div className="stat-row" style={{ borderBottom: 'none', paddingBottom: 2 }}>
        <b>{name}</b>
        <span className="badge high">{CLASS_LABEL[s.symptomClass]}</span>
      </div>
      <div className="muted small">
        {s.nExposedFollowed} of {s.nExposed} meals with it were followed by {CLASS_LABEL[s.symptomClass]} ({pct(rate)}),
        against {pct(s.rateOther)} of your other meals. Chance check: p = {s.pValue.toFixed(3)}.
        {s.groups.length > 1 && ' You have almost never eaten these apart, so your logs cannot tell which one it is.'}
      </div>
    </div>
  );
}
