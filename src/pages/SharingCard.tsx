import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { metaStore } from '../lib/pooled/metaStore';
import type { ModelState } from '../types';
import { APP_VERSION } from '../lib/appInfo';
import { buildSummary } from '../lib/pooled/summary';
import { POOLED_SHARING, SHARING_KEY, optIn, optOut, parseSharing } from '../lib/pooled/sharing';
import { CONSENT_AGREE, CONSENT_DECLINE, CONSENT_SECTIONS, CONSENT_TITLE } from '../lib/pooled/consentText';
import { fmtTime } from '../hooks';

const STATUS: Record<string, string> = {
  sent: 'Your latest summary was sent',
  'no-server': 'Nothing has been sent: there is no server to send to yet',
  'too-early': 'Nothing has been sent yet: a summary is made after six weeks of logs',
  failed: 'The last summary didn\'t go through; ReacTrack will try again',
};

/** Opt-in pooled sharing: its own screen, separate from every other setting. Off by default. */
export function SharingCard({ model }: { model?: ModelState }) {
  const st = parseSharing(useLiveQuery(() => db.meta.get(SHARING_KEY), [])?.value);
  const [reading, setReading] = useState(false);
  const [preview, setPreview] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const summary = preview && model ? buildSummary(model, '0'.repeat(32), APP_VERSION) : null;

  if (reading) {
    return (
      <div className="card">
        <h3 style={{ marginTop: 0 }}>{CONSENT_TITLE}</h3>
        {CONSENT_SECTIONS.map(s => (
          <div key={s.h}>
            <b className="small">{s.h}</b>
            {s.p.map((p, i) => <p className="small" key={i}>{p}</p>)}
          </div>
        ))}
        <button className="primary" onClick={async () => { await optIn(metaStore); setReading(false); setMsg('Thanks. You can stop at any time here.'); }}>
          {CONSENT_AGREE}
        </button>
        <button className="secondary" style={{ marginTop: 8 }} onClick={() => setReading(false)}>{CONSENT_DECLINE}</button>
      </div>
    );
  }

  return (
    <div className="card">
      <p className="small">
        {st.optedIn
          ? <>You're sharing weekly summaries. {st.lastResult ? STATUS[st.lastResult] : 'Nothing has been sent yet'}
            {st.lastSentAt ? <> ({fmtTime(st.lastSentAt)})</> : null}.</>
          : <>Off. Your results are worked out on your phone either way. You can choose to share a short,
            rounded summary of them so new users get results sooner.</>}
      </p>
      {!POOLED_SHARING.endpoint && <p className="muted small">This version has no server to send summaries to, so nothing leaves your phone.</p>}
      {msg && <div className="notice">{msg}</div>}
      {!st.optedIn && <button className="primary" onClick={() => { setMsg(null); setReading(true); }}>Read about sharing…</button>}
      {st.optedIn && <>
        <button className="secondary" onClick={async () => { await optOut(metaStore, false); setMsg('Sharing is off. Nothing more will be sent.'); }}>Stop sharing</button>
        <button className="danger" style={{ marginTop: 8 }} onClick={async () => {
          await optOut(metaStore, true);
          setMsg(st.lastSentAt ? 'Sharing is off, and ReacTrack will ask the server to delete what was sent.' : 'Sharing is off. Nothing had been sent.');
        }}>Stop and delete what was sent</button>
      </>}
      {!st.optedIn && (st.pendingDelete?.length ?? 0) > 0 && (
        <p className="muted small">A request to delete what was sent is waiting to go through.</p>
      )}
      <details className="more" onToggle={e => setPreview((e.target as HTMLDetailsElement).open)}>
        <summary>See exactly what would be sent</summary>
        <div className="more-body small">
          {summary
            ? <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11, maxHeight: 240, overflow: 'auto' }}>{JSON.stringify(summary, null, 1)}</pre>
            : 'Nothing yet: a summary is made once you have about six weeks of logs and 60 meals.'}
          {summary && <p>The id shown here is zeros; the real one is random.</p>}
        </div>
      </details>
    </div>
  );
}
