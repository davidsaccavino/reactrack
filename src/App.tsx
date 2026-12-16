import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, ensureMappingCurrent, setMeta } from './db';
import ScanPage from './pages/ScanPage';
import LogPage from './pages/LogPage';
import InsightsPage from './pages/InsightsPage';
import HistoryPage from './pages/HistoryPage';
import SettingsPage from './pages/SettingsPage';
import { useModel } from './hooks';

const TABS = [
  { key: 'scan', label: 'Scan', icon: '📷' },
  { key: 'log', label: 'Log', icon: '📝' },
  { key: 'insights', label: 'Insights', icon: '🔎' },
  { key: 'history', label: 'History', icon: '🕘' },
  { key: 'settings', label: 'Data', icon: '⚙️' },
] as const;
type TabKey = typeof TABS[number]['key'];

export default function App() {
  const [tab, setTab] = useState<TabKey>('scan');
  const model = useModel();
  // Re-derive stored products and meals if the ingredient mapping changed.
  useEffect(() => { ensureMappingCurrent().catch(e => console.error('remap failed', e)); }, []);

  return (
    <>
      <main className="app-main">
        <BackupReminder onOpen={() => setTab('settings')} />
        {tab === 'scan' && <ScanPage model={model} />}
        {tab === 'log' && <LogPage />}
        {tab === 'insights' && <InsightsPage model={model} />}
        {tab === 'history' && <HistoryPage />}
        {tab === 'settings' && <SettingsPage />}
      </main>
      <nav className="tabbar">
        {TABS.map(t => (
          <button key={t.key} className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)}>
            <span className="ticon">{t.icon}</span>{t.label}
          </button>
        ))}
      </nav>
    </>
  );
}

const BACKUP_EVERY = 14 * 86400_000;

/** Nudges toward an export once there's something worth losing. */
function BackupReminder({ onOpen }: { onOpen: () => void }) {
  const state = useLiveQuery(async () => {
    const [n, last, snooze] = await Promise.all([
      db.eats.count().then(async e => e + await db.reactions.count()),
      db.meta.get('lastExportAt'), db.meta.get('backupSnoozeUntil'),
    ]);
    return { n, last: last?.value as number | undefined, snooze: snooze?.value as number | undefined };
  }, []);
  if (!state || state.n < 10) return null;
  const now = Date.now();
  if (state.snooze && now < state.snooze) return null;
  if (state.last && now - state.last < BACKUP_EVERY) return null;
  return (
    <div className="notice">
      {state.last ? 'It has been over two weeks since your last backup.' : "Your logs aren't backed up yet."}{' '}
      They live only in this browser.
      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" onClick={onOpen}>Back up now</button>
        <button className="secondary" onClick={() => setMeta('backupSnoozeUntil', now + 7 * 86400_000)}>In a week</button>
      </div>
    </div>
  );
}
