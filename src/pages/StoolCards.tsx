// Bowel movements on the 7-type scale: the last four weeks by type and by
// week, and, under a food linked to gut symptoms, how often loose or hard
// stools followed it. Counts only: what they mean is for a doctor to say.
import { useBowels, useEats } from '../hooks';
import { STOOL_FORMS, stoolAfter, stoolSummary, type StoolAfter } from '../lib/stool';
import { isGutClass, type Suspect } from '../types';
import StoolPicture from '../components/StoolPicture';

const WEEKS = 4;
const shortDay = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** One line for the topic header. */
export function StoolTopicSummary({ now }: { now: number }) {
  const bowels = useBowels();
  const s = bowels && stoolSummary(bowels, now, { maxDays: WEEKS * 7, weeks: WEEKS });
  if (!s) return <>None logged in the last four weeks</>;
  return <>{s.total} in four weeks · {s.hard} hard, {s.loose} loose</>;
}

export function StoolSummaryCard({ now }: { now: number }) {
  const bowels = useBowels();
  if (!bowels) return null;
  const s = stoolSummary(bowels, now, { maxDays: WEEKS * 7, weeks: WEEKS });
  if (!s) return <div className="card muted small">Log a bowel movement from the symptom button and the 7 types show here, counted by week.</div>;
  const most = Math.max(1, ...s.byType);
  return (
    <div className="card">
      <div className="small" style={{ marginBottom: 10 }}>
        {s.total} logged over {s.days} days, about {s.perDay.toFixed(1)} a day. {s.hard} hard (types 1 and 2), {s.typical} typical, {s.loose} loose (types 6 and 7){s.urgent ? `, ${s.urgent} had to rush` : ''}.
      </div>
      <div className="stool-bars">
        {STOOL_FORMS.map(f => {
          const n = s.byType[f.form - 1];
          return (
            <div className="stool-bar-row" key={f.form}>
              <StoolPicture form={f.form} width={44} />
              <div style={{ minWidth: 0 }}>
                <div className="small">Type {f.form}: {f.label.toLowerCase()}</div>
                <div className="stool-bar" aria-hidden="true"><i className={f.hint} style={{ width: `${(100 * n) / most}%` }} /></div>
              </div>
              <div className="small stool-bar-n">{n}</div>
            </div>
          );
        })}
      </div>
      <table className="stool-weeks small">
        <caption className="muted" style={{ textAlign: 'left', marginBottom: 4 }}>By week</caption>
        <thead><tr><th scope="col">Week of</th><th scope="col">Hard</th><th scope="col">Typical</th><th scope="col">Loose</th></tr></thead>
        <tbody>
          {s.weeks.map(w => (
            <tr key={w.start}><th scope="row">{shortDay(w.start)}</th><td>{w.hard}</td><td>{w.typical}</td><td>{w.loose}</td></tr>
          ))}
        </tbody>
      </table>
      <div className="muted small" style={{ marginTop: 8 }}>
        Hard and loose ones count as gut symptoms when ReacTrack looks for links. The doctor report has the last three months of these counts.
      </div>
    </div>
  );
}

/** Sentences for a food linked to gut symptoms, from the logged stools. */
export function stoolAfterText(st: StoolAfter): string[] {
  const out: string[] = [];
  const one = (kind: string, r: StoolAfter['loose']) => {
    if (!r.with.n || !(r.with.k + r.without.k)) return;
    out.push(`${kind} stools followed ${r.with.k} of ${r.with.n} meals with it, against ${r.without.k} of ${r.without.n} of your other meals.`);
  };
  one('Loose', st.loose);
  one('Hard', st.hard);
  return out;
}

export function StoolAfterNote({ s }: { s: Suspect }) {
  const eats = useEats();
  const bowels = useBowels();
  if (!isGutClass(s.symptomClass) || !eats || !bowels?.length) return null;
  const st = stoolAfter(eats, bowels, s.groups, s.minGrams);
  const lines = st ? stoolAfterText(st) : [];
  if (!lines.length) return null;
  return <div className="muted small" style={{ marginTop: 8 }}>{lines.join(' ')}</div>;
}
