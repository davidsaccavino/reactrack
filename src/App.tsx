import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, ensureMappingCurrent, setMeta } from './db';
import ScanPage from './pages/ScanPage';
import { DataPage, DaysPage, HOME_PAGE, HomePage, PAGES, PAGE_OF, ResultsPage } from './pages/Home';
import { MealSheet, SymptomSheet } from './pages/LogSheets';
import { useModel, useAllergySetupDone, useKnownAllergies, useCheckins, useNutrition } from './hooks';
import { NutritionSetup } from './pages/NutritionCards';
import { shouldAskNutrition } from './lib/nutrition';
import Icon from './components/Icon';
import Sheet, { useSheetState } from './components/Sheet';
import { openTopic } from './components/Topic';
import Pager, { PageTabs } from './components/Pager';
import AllergySetup from './components/AllergySetup';
import { isNative } from './lib/platform';
import { parseReminder } from './lib/reminderSchedule';
import { checkinStreak } from './lib/vizData';
import { celebrate, haptic, onToast, type ToastMsg } from './lib/feel';
import { checkInDay } from './lib/checkin';
import { AUTO_BACKUP_KEY, lastBackupAt, parseAutoBackup } from './lib/autoBackupPlan';
import { localDay } from './lib/vizData';
import { useGlassMode } from './lib/glass';
import PlusScreen from './pages/PlusScreen';
import { PAYWALL_ENABLED } from './lib/paywall/config';
import { onOpenPlus, syncEntitlement } from './lib/paywall/usePlus';
import type { InterestSource } from './lib/paywall/events';

type SheetKey = 'scan' | 'symptom' | 'meal' | 'allergies' | 'plus';
const TITLES: Record<SheetKey, string | undefined> = {
  scan: 'Scan', symptom: 'Log a symptom', meal: 'Log a meal', allergies: undefined, plus: undefined,
};

/**
 * A home summary with pages you swipe to on either side, every page named in
 * the tabs under the top bar, and the three ways to log in the dock, which
 * open sheets that slide up over everything.
 */
export default function App() {
  const model = useModel();
  const setupDone = useAllergySetupDone();
  const allergies = useKnownAllergies();
  const nutrition = useNutrition();
  // Any logs at all: an install from before nutrition tracking, which stays off.
  const hasLogs = useLiveQuery(async () => (await db.eats.count()) + (await db.reactions.count()) + (await db.checkins.count()) > 0, []);
  const { sheet, open, close, closing } = useSheetState<SheetKey>();
  const [page, setPage] = useState(HOME_PAGE);
  useGlassMode();
  const topRef = useRef<HTMLElement>(null);
  const dockRef = useRef<HTMLElement>(null);
  useBarHeights(topRef, dockRef);
  // Re-derive stored products and meals if the ingredient mapping changed.
  useEffect(() => { ensureMappingCurrent().catch(e => console.error('remap failed', e)); }, []);
  const closeRef = useRef(close);
  const openRef = useRef(open);
  useEffect(() => { closeRef.current = close; openRef.current = open; });
  // Paywall builds only: check the subscription, and open the price screen
  // when a locked feature asks for it.
  const [plusSource, setPlusSource] = useState<InterestSource>('menu');
  useEffect(() => {
    if (!PAYWALL_ENABLED) return;
    void syncEntitlement();
    return onOpenPlus(src => { haptic(); setPlusSource(src); openRef.current('plus'); });
  }, []);
  // Native app: tapping a check-in reminder goes home, where the check-in is.
  // Its buttons open the symptom or meal sheet, or confirm the day at once.
  useEffect(() => {
    if (!isNative) return;
    let off: (() => void) | undefined, cancelled = false;
    import('./lib/reminders')
      .then(m => m.onReminderTapped(async (action, at) => {
        closeRef.current();
        setPage(HOME_PAGE);
        if (action === 'symptom' || action === 'meal') {
          setTimeout(() => openRef.current(action), 350);
        } else if (action === 'checkin') {
          const day = localDay(at);
          const undo = await checkInDay(day);
          celebrate(null, day === localDay(Date.now()) ? 'Checked in for today' : 'Checked in', undo);
        }
      }))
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

  // First launch on a new install only: track calories too? One question.
  if (setupDone && nutrition && hasLogs !== undefined && shouldAskNutrition(nutrition, hasLogs)) {
    return (
      <>
        <Aurora />
        <main className="app-main" style={{ paddingTop: 'calc(16px + env(safe-area-inset-top))', paddingBottom: 0 }}>
          <NutritionSetup />
        </main>
      </>
    );
  }

  const go = (k: SheetKey) => { haptic(); open(k); };
  const pick = (i: number) => { if (i !== page) haptic(); setPage(i); };
  // A tile or a nudge: swipe to the topic's page, then open the topic there.
  const jump = (topic: string) => {
    haptic();
    setPage(PAGE_OF[topic] ?? HOME_PAGE);
    setTimeout(() => openTopic(topic), 60);
  };

  return (
    <>
      <Aurora />
      <header ref={topRef} className="topbar blur">
        <div className="topbar-row">
          <span className="wordmark">ReacTrack</span>
          <span style={{ flex: 1 }} />
          <StreakChip />
        </div>
        <PageTabs index={page} labels={[...PAGES]} onPick={pick} />
      </header>
      {isNative && <ReminderSync />}
      <Pager index={page} onIndex={i => { haptic(); setPage(i); }} labels={[...PAGES]}>
        {[
          <DaysPage key="days" model={model} allergies={allergies} />,
          <HomePage key="home" model={model} allergies={allergies} onJump={jump}
            banner={<BackupReminder onOpen={() => jump('backup')} />}
            onLogSymptom={() => go('symptom')} onLogMeal={() => go('meal')} onScan={() => go('scan')} />,
          <ResultsPage key="results" model={model} allergies={allergies} onEditAllergies={() => go('allergies')} />,
          <DataPage key="data" model={model} allergies={allergies} />,
        ]}
      </Pager>
      <nav ref={dockRef} className="dock blur" aria-label="Log">
        <button className="dock-sym" onClick={() => go('symptom')}><Icon name="bolt" size={26} />Symptom</button>
        <button className="dock-scan" aria-label="Scan a product" onClick={() => go('scan')}><Icon name="scan" size={32} /></button>
        <button className="dock-meal" onClick={() => go('meal')}><Icon name="meal" size={26} />Meal</button>
      </nav>
      {sheet && (
        <Sheet key={sheet} title={TITLES[sheet]} onClose={close} closing={closing}>
          {sheet === 'scan' && <ScanPage model={model} allergies={allergies} />}
          {sheet === 'symptom' && <SymptomSheet onDone={close} />}
          {sheet === 'meal' && <MealSheet onDone={close} onScan={() => open('scan')} nutrition={!!nutrition?.enabled} />}
          {sheet === 'allergies' && allergies && <AllergySetup initial={allergies} onDone={close} />}
          {sheet === 'plus' && <PlusScreen source={plusSource} onDone={close} />}
        </Sheet>
      )}
      <Toasts />
    </>
  );
}

/**
 * Publish the top bar's and dock's real heights as --top-h and --dock-h, so
 * pages and toasts clear them even when large text makes them taller.
 */
function useBarHeights(top: RefObject<HTMLElement | null>, dock: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    const measure = () => {
      if (top.current) root.setProperty('--top-h', `${top.current.offsetHeight}px`);
      if (dock.current) root.setProperty('--dock-h', `${dock.current.offsetHeight}px`);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    if (top.current) ro.observe(top.current);
    if (dock.current) ro.observe(dock.current);
    return () => ro.disconnect();
  });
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

/** The newest message above the dock. One with Undo stays up longer, so
 * there's time to reach the button. */
function Toasts() {
  const [item, setItem] = useState<(ToastMsg & { id: number; undone?: boolean }) | null>(null);
  useEffect(() => onToast(msg => {
    const id = Date.now() + Math.random();
    setItem({ ...msg, id });
    setTimeout(() => setItem(x => (x?.id === id ? null : x)), msg.undo ? 5500 : 2700);
  }), []);
  if (!item) return null;
  const undo = async () => {
    if (!item.undo || item.undone) return;
    haptic();
    setItem({ ...item, undone: true, text: 'Undone' });
    await item.undo();
    const id = item.id;
    setTimeout(() => setItem(x => (x?.id === id ? null : x)), 1200);
  };
  return (
    <div key={item.id} className={`toast${item.undo ? ' has-undo' : ''}`} role="status">
      <Icon name={item.undone ? 'repeat' : 'check'} size={18} />
      <span className="toast-text">{item.text}</span>
      {item.undo && !item.undone && <button className="toast-undo" onClick={undo}>Undo</button>}
    </div>
  );
}

const BACKUP_EVERY = 14 * 86400_000;

/** Nudges toward an export once there's something worth losing. */
function BackupReminder({ onOpen }: { onOpen: () => void }) {
  const state = useLiveQuery(async () => {
    const [n, last, snooze, auto] = await Promise.all([
      db.eats.count().then(async e => e + await db.reactions.count()),
      db.meta.get('lastExportAt'), db.meta.get('backupSnoozeUntil'), db.meta.get(AUTO_BACKUP_KEY),
    ]);
    const autoState = parseAutoBackup(auto?.value, isNative);
    return {
      n, last: lastBackupAt(last?.value as number | undefined, autoState),
      snooze: snooze?.value as number | undefined,
    };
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
