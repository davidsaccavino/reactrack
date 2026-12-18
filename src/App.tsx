import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, ensureMappingCurrent, setMeta } from './db';
import ScanPage from './pages/ScanPage';
import Home from './pages/Home';
import { MealSheet, SymptomSheet } from './pages/LogSheets';
import HistoryPage from './pages/HistoryPage';
import SettingsPage from './pages/SettingsPage';
import { useModel, useAllergySetupDone, useKnownAllergies, useCheckins } from './hooks';
import Icon from './components/Icon';
import Sheet, { useSheetState } from './components/Sheet';
import AllergySetup from './components/AllergySetup';
import { isNative } from './lib/platform';
import { parseReminder } from './lib/reminderSchedule';
import { checkinStreak } from './lib/vizData';
import { haptic, onToast } from './lib/feel';
import { useGlassMode } from './lib/glass';

type SheetKey = 'scan' | 'symptom' | 'meal' | 'history' | 'settings' | 'allergies';
const TITLES: Record<SheetKey, string | undefined> = {
  scan: 'Scan', symptom: 'Log a symptom', meal: 'Log a meal', history: 'History', settings: 'Settings', allergies: undefined,
};

/**
 * One screen: the home feed, with logging and everything else in sheets that
 * slide up over it. The dock holds the three ways to log.
 */
export default function App() {
  const model = useModel();
  const setupDone = useAllergySetupDone();
  const allergies = useKnownAllergies();
  const { sheet, open, close, closing } = useSheetState<SheetKey>();
  useGlassMode();
  // Re-derive stored products and meals if the ingredient mapping changed.
  useEffect(() => { ensureMappingCurrent().catch(e => console.error('remap failed', e)); }, []);
  // Native app: tapping a check-in reminder goes home, where the check-in is.
  const closeRef = useRef(close);
  useEffect(() => { closeRef.current = close; });
  useEffect(() => {
    if (!isNative) return;
    let off: (() => void) | undefined, cancelled = false;
    import('./lib/reminders')
      .then(m => m.onReminderTapped(() => closeRef.current()))
      .then(f => { if (cancelled) f(); else off = f; })
      .catch(e => console.error('reminder listener failed', e));
    return () => { cancelled = true; off?.(); };
  }, []);

  // First launch (and once for existing users): ask about known allergies.
  if (setupDone === false && allergies) {
    return (
      <>
        <Aurora />
        <main className="app-main" style={{ paddingTop: 'calc(16px + env(safe-area-inset-top))', paddingBottom: 0 }}>
          <AllergySetup initial={allergies} firstRun onDone={() => { /* the saved answer swaps in the home screen */ }} />
        </main>
      </>
    );
  }

  const go = (k: SheetKey) => { haptic(); open(k); };

  return (
    <>
      <Aurora />
      <header className="topbar blur">
        <span className="wordmark">ReacTrack</span>
        <span style={{ flex: 1 }} />
        <StreakChip />
        <button className="icon-btn" aria-label="History" onClick={() => go('history')}><Icon name="history" size={20} /></button>
        <button className="icon-btn" aria-label="Settings" onClick={() => go('settings')}><Icon name="settings" size={20} /></button>
      </header>
      <main className="app-main">
        {isNative && <ReminderSync />}
        <BackupReminder onOpen={() => go('settings')} />
        <Home model={model} allergies={allergies}
          onEditAllergies={() => go('allergies')} onLogSymptom={() => go('symptom')}
          onLogMeal={() => go('meal')} onScan={() => go('scan')} />
      </main>
      <nav className="dock blur" aria-label="Log">
        <button className="dock-sym" onClick={() => go('symptom')}><Icon name="bolt" size={26} />Symptom</button>
        <button className="dock-scan" aria-label="Scan a product" onClick={() => go('scan')}><Icon name="scan" size={32} /></button>
        <button className="dock-meal" onClick={() => go('meal')}><Icon name="meal" size={26} />Meal</button>
      </nav>
      {sheet && (
        <Sheet key={sheet} title={TITLES[sheet]} onClose={close} closing={closing}>
          {sheet === 'scan' && <ScanPage model={model} allergies={allergies} />}
          {sheet === 'symptom' && <SymptomSheet onDone={close} />}
          {sheet === 'meal' && <MealSheet onDone={close} onScan={() => open('scan')} />}
          {sheet === 'history' && <HistoryPage />}
          {sheet === 'settings' && <SettingsPage />}
          {sheet === 'allergies' && allergies && <AllergySetup initial={allergies} onDone={close} />}
        </Sheet>
      )}
      <Toasts />
    </>
  );
}

/** The soft color fields behind the glass. */
function Aurora() {
  return <div className="aurora" aria-hidden="true"><i /><i /><i /><i /></div>;
}

/** Check-in streak; it bounces when it grows. */
function StreakChip() {
  const checkins = useCheckins();
  const n = checkins ? checkinStreak(checkins.map(c => c.day), Date.now()) : 0;
  const prev = useRef(n);
  const [bump, setBump] = useState(false);
  useEffect(() => {
    const grew = n > prev.current;
    prev.current = n;
    if (!grew) return;
    setBump(true);
    const t = setTimeout(() => setBump(false), 700);
    return () => clearTimeout(t);
  }, [n]);
  if (n < 1) return null;
  return (
    <span className={`streak${bump ? ' bump' : ''}`} role="img" aria-label={`${n}-day check-in streak`}>
      <Icon name="flame" size={18} />{n}
    </span>
  );
}

function Toasts() {
  const [items, setItems] = useState<{ id: number; text: string }[]>([]);
  useEffect(() => onToast(text => {
    const id = Date.now() + Math.random();
    setItems(xs => [...xs.slice(-1), { id, text }]);
    setTimeout(() => setItems(xs => xs.filter(x => x.id !== id)), 2700);
  }), []);
  return <>{items.map(t => (
    <div key={t.id} className="toast" role="status"><Icon name="check" size={18} />{t.text}</div>
  ))}</>;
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
    <div className="card flat appear">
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
