import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, exportAll, importAll, markExported, parseBundle, saveSleepTimes, setMeta } from '../db';
import { persistState, requestPersistence, type PersistState } from '../lib/storage';
import { fmtTime, forgetBody, useSleepTimes } from '../hooks';
import { hhmmToMinutes, minutesToHHMM } from '../lib/customSymptoms';
import { isNative, platform } from '../lib/platform';
import { DEFAULT_REMINDER, parseReminder, type ReminderSettings } from '../lib/reminderSchedule';
import { GLASS_KEY, parseGlassMode, type GlassMode } from '../lib/glass';
import { AUTO_BACKUP_KEY, parseAutoBackup } from '../lib/autoBackupPlan';
import { HEALTH_CONNECT_KEY, HEALTH_CONNECT_STORE_URL, parseHealthConnect, type HealthConnectProblem } from '../lib/healthConnect';

const PERSIST_TEXT: Record<PersistState, string> = {
  persisted: 'Your browser has agreed to keep this data unless you clear it yourself.',
  'not-persisted': 'Your browser may delete this data when space runs low or, on iPhone, after a week without opening the app. Installing the app to your home screen usually stops that. Keep an export as a backup.',
  unsupported: 'This browser cannot promise to keep the data. Keep an export as a backup.',
};

/** Backup: export, import, and whether the data is safe. */
export function BackupCard() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [persist, setPersist] = useState<PersistState | null>(null);
  const lastExport = useLiveQuery(() => db.meta.get('lastExportAt'), [])?.value as number | undefined;
  useEffect(() => { if (!isNative) persistState().then(setPersist); }, []);

  const doExport = async () => {
    const bundle = await exportAll();
    const json = JSON.stringify(bundle, null, 1);
    const fileName = `reactrack-export-${new Date().toISOString().slice(0, 10)}.json`;
    if (isNative) {
      // Web views can't download files: hand the file to the share sheet instead.
      try {
        const { shareExport } = await import('../lib/nativeStore');
        await shareExport(fileName, json);
      } catch (e) {
        setMsg(`Export not saved: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    } else {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    }
    await markExported();
    setMsg(`Exported ${bundle.eats.length} meals, ${bundle.reactions.length} symptoms, ${bundle.checkins.length} check-ins, ${bundle.products.length} products.`);
  };

  const doImport = async (f: File) => {
    try {
      const raw: unknown = JSON.parse(await f.text());
      const bundle = parseBundle(raw);
      await importAll(raw, mode);
      setMsg(`Imported (${mode}): ${bundle.eats.length} meals, ${bundle.reactions.length} symptoms, ${bundle.checkins.length} check-ins.`);
    } catch (e) {
      setMsg(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="card">
      {msg && <div className="notice">{msg}</div>}
      {isNative && <AutoBackup onMsg={setMsg} />}
      <p className="muted small">
        {isNative
          ? <>Everything lives on this phone, in the app's private storage, with a second copy the app restores from
              if the first is ever cleared. If Google or iCloud backup is on for this phone, that copy goes there too.
              To restore, or to bring over logs from the web version, import a backup file below.</>
          : <>Everything lives on this device. Clearing browser data clears your logs, so export regularly.{' '}
              {persist ? PERSIST_TEXT[persist] : ''}</>}{' '}
        <b>{lastExport ? `Last export: ${fmtTime(lastExport)}.` : 'Not exported yet.'}</b>
      </p>
      {persist === 'not-persisted' && (
        <button className="secondary" style={{ marginBottom: 10 }}
          onClick={async () => setPersist(await requestPersistence())}>Ask the browser to keep my data</button>
      )}
      <button className="primary" onClick={doExport}>Export a backup</button>
      <div style={{ height: 18 }} />
      <div className="muted small" style={{ marginBottom: 6 }}>When importing a backup:</div>
      <div className="seg">
        <button className={mode === 'merge' ? 'sel' : ''} onClick={() => setMode('merge')}>Add to my logs</button>
        <button className={mode === 'replace' ? 'sel' : ''} onClick={() => setMode('replace')}>Replace my logs</button>
      </div>
      <button className="secondary" onClick={() => fileRef.current?.click()}>Import a backup…</button>
      <input ref={fileRef} type="file" accept="application/json" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) doImport(f); e.target.value = ''; }} />
    </div>
  );
}

const AUTO_WHERE = platform === 'ios'
  ? 'the Files app, under On My iPhone > ReacTrack'
  : 'the Documents > ReacTrack folder on this phone';

/** Native app: the automatic backup file, on by default. */
function AutoBackup({ onMsg }: { onMsg: (m: string) => void }) {
  const raw = useLiveQuery(() => db.meta.get(AUTO_BACKUP_KEY), []);
  const s = parseAutoBackup(raw?.value, true);
  const run = async (ask: boolean) => {
    const { runAutoBackup } = await import('../lib/autoBackup');
    const r = await runAutoBackup({ force: true, ask });
    onMsg(r.error ? `Backup not saved: ${r.error}.` : `Backup saved to ${AUTO_WHERE}.`);
  };
  const toggle = async (on: boolean) => {
    const { setAutoBackupEnabled } = await import('../lib/autoBackup');
    await setAutoBackupEnabled(on);
  };
  return (
    <div style={{ marginBottom: 14 }}>
      <label className="check-row" style={{ marginBottom: 6 }}>
        <input type="checkbox" checked={s.enabled} onChange={e => toggle(e.target.checked)} />
        <b>Back up automatically</b>
      </label>
      <p className="muted small">
        {s.enabled
          ? <>When your logs change, ReacTrack saves a copy to {AUTO_WHERE} (at most every six hours, keeping the
              newest seven). {s.lastAt ? <b>Last saved {fmtTime(s.lastAt)}.</b> : <b>No copy saved yet.</b>}</>
          : <>Off. Only the copies you export yourself are kept outside the app.</>}
      </p>
      {s.enabled && s.needsPermission && (
        <button className="tonal" style={{ marginBottom: 8 }} onClick={() => run(true)}>Allow saving to Documents</button>
      )}
      {s.enabled && s.error && !s.needsPermission && (
        <div className="notice">The last automatic backup didn't save: {s.error}.</div>
      )}
      {s.enabled && <button className="secondary" onClick={() => run(false)}>Back up now</button>}
    </div>
  );
}

/** What the app is and isn't, and the delete-everything button. */
const PRIVACY_URL = 'https://github.com/davidsaccavino/reactrack/blob/main/docs/PRIVACY.md';

export function AboutCard() {
  const [msg, setMsg] = useState<string | null>(null);
  const wipe = async () => {
    if (!confirm('Delete ALL local data? Export first if you want a backup.')) return;
    await Promise.all([db.products.clear(), db.eats.clear(), db.reactions.clear(), db.checkins.clear(),
      db.recipes.clear(), db.weights.clear(), db.bowels.clear(), db.meta.delete('knownAllergies'), db.meta.delete(HEALTH_CONNECT_KEY), forgetBody()]);
    setMsg(isNative
      ? 'All data deleted from the app. Automatic backup files in the ReacTrack folder stay until you delete them there.'
      : 'All data deleted.');
  };
  return (
    <div className="card">
      <p className="muted small">
        Trained entirely on-device from your own logs; nothing is uploaded anywhere.
        Product data comes from Open Food Facts. Generic foods and their nutrients
        come from USDA FoodData Central (public domain). Ingredient amounts are estimated
        from label order with anchor ingredients (salt, leavening, preservatives)
        as calibration points, so they're rough by design.
      </p>
      <p className="muted small">
        ReacTrack is not a medical device and does not diagnose, treat, cure or
        prevent any disease or condition. It finds patterns in your logs. Correlations here can be
        confounded (stress, sleep, combinations). Suspected severe allergies
        (hives, swelling, trouble breathing) belong with an allergist, and this
        app must not be your safety mechanism for those.
      </p>
      <p className="muted small">
        <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">Privacy policy</a>
      </p>
      {msg && <div className="notice">{msg}</div>}
      <button className="danger" onClick={wipe}>Delete all data</button>
    </div>
  );
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Native app: daily end-of-day check-in reminder. */
export function ReminderCard() {
  const stored = useLiveQuery(() => db.meta.get('checkinReminder'), []);
  const settings: ReminderSettings = stored === undefined ? DEFAULT_REMINDER : parseReminder(stored.value);
  const [note, setNote] = useState<string | null>(null);
  const saveSettings = (next: ReminderSettings) => db.meta.put({ key: 'checkinReminder', value: next });

  const toggle = async (enabled: boolean) => {
    setNote(null);
    if (enabled) {
      const { requestReminderPermission } = await import('../lib/reminders');
      const perm = await requestReminderPermission();
      if (perm !== 'granted') {
        setNote('Notifications are turned off for ReacTrack. Turn them on in your phone\'s settings, then try again.');
        return;
      }
    }
    await saveSettings({ ...settings, enabled });
  };

  return (
    <div className="card">
      <p className="muted small">
        A notification at the time you pick, on days you haven't checked in yet.
        Only checked-in days count in the analysis.
      </p>
      {note && <div className="notice">{note}</div>}
      <label className="row" style={{ alignItems: 'center', gap: 12, marginBottom: 12, minHeight: 44 }}>
        <input type="checkbox" checked={settings.enabled} style={{ flex: 'none' }}
          onChange={e => { void toggle(e.target.checked); }} />
        Remind me
      </label>
      <input type="time" value={`${pad2(settings.hour)}:${pad2(settings.minute)}`}
        onChange={e => {
          const [h, m] = e.target.value.split(':').map(Number);
          if (Number.isInteger(h) && Number.isInteger(m)) void saveSettings({ ...settings, hour: h, minute: m });
        }} />
    </div>
  );
}

const GLASS_TEXT: Record<GlassMode, string> = {
  auto: 'Frosted glass is on unless this phone looks too slow for it.',
  on: 'Frosted glass is always on.',
  off: 'Solid panels: smoother on older phones and easier to read.',
};

/** Frosted glass on, off, or automatic. */
export function LookCard() {
  const mode = parseGlassMode(useLiveQuery(() => db.meta.get(GLASS_KEY), [])?.value);
  const opts: [GlassMode, string][] = [['auto', 'Automatic'], ['on', 'Glass'], ['off', 'Solid']];
  return (
    <div className="card">
      <div className="seg small">
        {opts.map(([k, label]) => (
          <button key={k} className={mode === k ? 'sel' : ''} onClick={() => setMeta(GLASS_KEY, k)}>{label}</button>
        ))}
      </div>
      <p className="muted small" style={{ margin: 0 }}>{GLASS_TEXT[mode]}</p>
    </div>
  );
}

const HC_PROBLEM: Record<HealthConnectProblem, string> = {
  notInstalled: 'Health Connect isn\'t on this phone. It comes with Android 14 and later; on older phones it\'s a free app from Google Play.',
  needsUpdate: 'Health Connect needs an update before ReacTrack can read from it. Update it from Google Play, then try again.',
  denied: 'ReacTrack doesn\'t have permission to read your weight. If no permission screen appeared, allow Weight for ReacTrack in Health Connect\'s settings, then try again.',
  failed: 'Reading from Health Connect didn\'t work.',
};

/** Android: bring weigh-ins in from Health Connect. Off until turned on. */
export function HealthConnectCard() {
  const s = parseHealthConnect(useLiveQuery(() => db.meta.get(HEALTH_CONNECT_KEY), [])?.value);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (f: (m: typeof import('../lib/healthConnectSync')) => Promise<unknown>) => {
    setBusy(true); setMsg(null);
    try { await f(await import('../lib/healthConnectSync')); }
    catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const toggle = (on: boolean) => run(m => (on ? m.connectHealthConnect() : m.disconnectHealthConnect()));
  const removeImported = () => run(async m => {
    if (!confirm('Remove every weigh-in that came from Health Connect? Weigh-ins you typed in stay.')) return;
    const n = await m.removeImportedWeighIns();
    setMsg(n ? `Removed ${n} weigh-in${n === 1 ? '' : 's'} from Health Connect.` : 'No weigh-ins from Health Connect to remove.');
  });
  return (
    <div className="card">
      <label className="check-row" style={{ marginBottom: 6 }}>
        <input type="checkbox" checked={s.enabled} disabled={busy} onChange={e => { void toggle(e.target.checked); }} />
        <b>Bring in weight from Health Connect</b>
      </label>
      <p className="muted small">
        {s.enabled
          ? <>Weigh-ins from your scale or other apps come in when you open ReacTrack. The earliest reading each day
              counts, and a weigh-in you typed in yourself always wins. Deleting an imported weigh-in keeps it out.{' '}
              {s.lastSyncAt ? <b>Last checked {fmtTime(s.lastSyncAt)}{s.lastAdded ? `, last brought in ${s.lastAdded}` : ''}.</b> : null}</>
          : <>Off. When it's on, ReacTrack reads your weight, and nothing else, from Health Connect, so a smart scale
              or another app can fill in your weigh-ins. Nothing is written to Health Connect or sent anywhere.</>}
      </p>
      {s.problem && (
        <div className="notice">{HC_PROBLEM[s.problem]}{s.problem === 'failed' && s.error ? ` (${s.error})` : ''}</div>
      )}
      {msg && <div className="notice">{msg}</div>}
      <div className="row-actions">
        {s.enabled && <button className="secondary" disabled={busy} onClick={() => run(m => m.syncHealthConnect())}>Sync now</button>}
        {s.problem === 'notInstalled' || s.problem === 'needsUpdate'
          // A link outside the app opens in Google Play (Capacitor hands it to Android).
          ? <button className="secondary" onClick={() => { window.location.href = HEALTH_CONNECT_STORE_URL; }}>Open Google Play</button>
          : <button className="secondary" disabled={busy} onClick={() => run(m => m.openHealthConnectSettings())}>Health Connect settings</button>}
      </div>
      <button className="text-btn" disabled={busy} onClick={removeImported}>Remove weigh-ins from Health Connect</button>
    </div>
  );
}

/**
 * The person's usual bedtime and waking time. Off until set: with them,
 * meals eaten within 3 hours of bed are checked as a pattern of their own,
 * and a symptom marked "I woke up with it" looks back over the whole night.
 */
export function SleepCard() {
  const sleep = useSleepTimes();
  const [bed, setBed] = useState('23:00');
  const [wake, setWake] = useState('07:00');
  if (sleep === undefined) return null;
  const set = (b: string, w: string) => {
    const bm = hhmmToMinutes(b), wm = hhmmToMinutes(w);
    if (bm !== undefined && wm !== undefined && bm !== wm) void saveSleepTimes({ bed: bm, wake: wm });
  };
  return (
    <div className="card">
      <p className="muted small">
        Your usual bedtime lets ReacTrack check whether symptoms such as heartburn follow meals eaten within 3 hours of bed.
        Symptoms you mark "I woke up with it" are then linked to food from the evening before, across the night.
      </p>
      {sleep ? <>
        <div className="row" style={{ gap: 12, marginBottom: 12 }}>
          <label className="field" style={{ flex: 1 }}>Usually in bed by
            <input type="time" value={minutesToHHMM(sleep.bed)} onChange={e => set(e.target.value, minutesToHHMM(sleep.wake))} />
          </label>
          <label className="field" style={{ flex: 1 }}>Usually up at
            <input type="time" value={minutesToHHMM(sleep.wake)} onChange={e => set(minutesToHHMM(sleep.bed), e.target.value)} />
          </label>
        </div>
        <button className="tonal" onClick={() => void saveSleepTimes(undefined)}>Turn off</button>
      </> : <>
        <div className="row" style={{ gap: 12, marginBottom: 12 }}>
          <label className="field" style={{ flex: 1 }}>Usually in bed by
            <input type="time" value={bed} onChange={e => setBed(e.target.value)} />
          </label>
          <label className="field" style={{ flex: 1 }}>Usually up at
            <input type="time" value={wake} onChange={e => setWake(e.target.value)} />
          </label>
        </div>
        <button className="primary" onClick={() => set(bed, wake)}>Save sleep times</button>
      </>}
    </div>
  );
}
