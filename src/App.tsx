import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, ensureMappingCurrent, setMeta } from './db';
import ScanPage from './pages/ScanPage';
import LogPage from './pages/LogPage';
import InsightsPage from './pages/InsightsPage';
import HistoryPage from './pages/HistoryPage';
import SettingsPage from './pages/SettingsPage';
import { useModel, useAllergySetupDone, useKnownAllergies } from './hooks';
import Icon, { type IconName } from './components/Icon';
import AllergySetup from './components/AllergySetup';
import { isNative } from './lib/platform';
import { parseReminder } from './lib/reminderSchedule';

// Scan sits in the middle, as the main action.
const TABS: { key: TabKey; label: string; icon: IconName }[] = [
  { key: 'log', label: 'Log', icon: 'log' },
  { key: 'insights', label: 'Results', icon: 'insights' },
  { key: 'scan', label: 'Scan', icon: 'scan' },
  { key: 'history', label: 'History', icon: 'history' },
  { key: 'settings', label: 'Settings', icon: 'settings' },
];
type TabKey = 'scan' | 'log' | 'insights' | 'history' | 'settings';

export default function App() {
  const [tab, setTab] = useState<TabKey>('scan');
  const model = useModel();
  const setupDone = useAllergySetupDone();
  const allergies = useKnownAllergies();
  // Re-derive stored products and meals if the ingredient mapping changed.
  useEffect(() => { ensureMappingCurrent().catch(e => console.error('remap failed', e)); }, []);
  // Native app: tapping a check-in reminder opens the Log tab.
  useEffect(() => {
    if (!isNative) return;
    let off: (() => void) | undefined, cancelled = false;
    import('./lib/reminders')
      .then(m => m.onReminderTapped(() => setTab('log')))
      .then(f => { if (cancelled) f(); else off = f; })
      .catch(e => console.error('reminder listener failed', e));
    return () => { cancelled = true; off?.(); };
  }, []);

  // First launch (and once for existing users): ask about known allergies.
  if (setupDone === false && allergies) {
    return (
      <main className="app-main" style={{ paddingBottom: 0 }}>
        <AllergySetup initial={allergies} firstRun onDone={() => setTab('scan')} />
      </main>
    );
  }

  return (
    <>
      <main className="app-main">
        {isNative && <ReminderSync />}
        <BackupReminder onOpen={() => setTab('settings')} />
        {tab === 'scan' && <ScanPage model={model} allergies={allergies} />}
        {tab === 'log' && <LogPage />}
        {tab === 'insights' && <InsightsPage model={model} allergies={allergies} onEditAllergies={() => setTab('settings')} />}
        {tab === 'history' && <HistoryPage />}
        {tab === 'settings' && <SettingsPage />}
      </main>
      <nav className="tabbar">
        {TABS.map(t => (
          <button key={t.key} aria-current={tab === t.key ? 'page' : undefined}
            className={`${tab === t.key ? 'active' : ''}${t.key === 'scan' ? ' scan-tab' : ''}`}
            onClick={() => setTab(t.key)}>
            <span className="tab-icon"><Icon name={t.icon} size={t.key === 'scan' ? 28 : 22} /></span>{t.label}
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
    <div className="card flat">
      <div style={{ marginBottom: 10 }}>
        {state.last ? 'It has been over two weeks since your last backup.' : "Your logs aren't backed up yet."}{' '}
        {isNative ? 'They live only on this phone.' : 'They live only in this browser.'}
      </div>
      <div className="row">
        <button className="tonal" onClick={onOpen}>Back up now</button>
        <button className="secondary" onClick={() => setMeta('backupSnoozeUntil', now + 7 * 86400_000)}>In a week</button>
      </div>
    </div>
  );
}

/** Keeps the scheduled check-in reminders in step with the setting and with
 * check-ins (a day you've checked in gets no reminder). Native app only. */
function ReminderSync() {
  const data = useLiveQuery(async () => {
    const [setting, checkins] = await Promise.all([db.meta.get('checkinReminder'), db.checkins.toArray()]);
    return { settings: parseReminder(setting?.value), days: checkins.map(c => c.day).sort() };
  }, []);
  const key = data ? JSON.stringify(data) : null;
  useEffect(() => {
    if (!data) return;
    import('./lib/reminders')
      .then(m => m.syncReminders(data.settings, new Set(data.days)))
      .catch(e => console.error('scheduling reminders failed', e));
  }, [key]);
  return null;
}
