import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, exportAll, importAll, markExported, parseBundle, setMeta } from '../db';
import { persistState, requestPersistence, type PersistState } from '../lib/storage';
import { fmtTime, useKnownAllergies } from '../hooks';
import { isNative } from '../lib/platform';
import { DEFAULT_REMINDER, parseReminder, type ReminderSettings } from '../lib/reminderSchedule';
import { allergyName } from '../lib/allergies';
import AllergySetup from '../components/AllergySetup';
import { GLASS_KEY, parseGlassMode, type GlassMode } from '../lib/glass';

const PERSIST_TEXT: Record<PersistState, string> = {
  persisted: 'Your browser has agreed to keep this data unless you clear it yourself.',
  'not-persisted': 'Your browser may delete this data when space runs low or, on iPhone, after a week without opening the app. Installing the app to your home screen usually stops that. Keep an export as a backup.',
  unsupported: 'This browser cannot promise to keep the data. Keep an export as a backup.',
};

export default function SettingsPage() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [persist, setPersist] = useState<PersistState | null>(null);
  const allergies = useKnownAllergies();
  const [editing, setEditing] = useState(false);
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

  const wipe = async () => {
    if (!confirm('Delete ALL local data? Export first if you want a backup.')) return;
    await Promise.all([db.products.clear(), db.eats.clear(), db.reactions.clear(), db.checkins.clear(),
      db.meta.delete('knownAllergies')]);
    setMsg('All data deleted.');
  };

  if (editing && allergies) {
    return <AllergySetup initial={allergies} onDone={() => setEditing(false)} />;
  }

  return (
    <div>
      {msg && <div className="notice">{msg}</div>}

      <div className="card">
        <h3>Your allergies & sensitivities</h3>
        {allergies && allergies.length > 0 ? (
          <div className="chips">
            {allergies.map(a => (
              <span key={a.id} className={`badge ${a.kind === 'diagnosed' ? 'red' : 'amber'}`}>
                {allergyName(a)} · {a.kind === 'diagnosed' ? 'diagnosed' : 'I think so'}
              </span>
            ))}
          </div>
        ) : <p className="muted">None listed. Add any you have and ReacTrack flags them when you scan.</p>}
        <button className="tonal" onClick={() => setEditing(true)}>Edit</button>
      </div>

      <div className="card">
        <h3>Backup</h3>
        {isNative ? (
          <p className="muted small">
            Everything lives on this phone, in the app's private storage, with a second
            copy the app restores from if the first is ever cleared. Uninstalling the app
            deletes both, so keep an export. To bring over logs from the web version,
            export them there and import the file here.{' '}
            {lastExport ? `Last export: ${fmtTime(lastExport)}.` : 'Not exported yet.'}
          </p>
        ) : (
          <>
            <p className="muted small">
              Everything lives on this device (IndexedDB). Export regularly — clearing
              browser data clears your logs.
            </p>
            <p className="muted small">
              {persist ? PERSIST_TEXT[persist] : '…'}{' '}
              {lastExport ? `Last export: ${fmtTime(lastExport)}.` : 'Not exported yet.'}
            </p>
          </>
        )}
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

      {isNative && <ReminderCard />}

      <LookCard />

      <div className="card">
        <h3>About ReacTrack</h3>
        <p className="muted small">
          Trained entirely on-device from your own logs; nothing is uploaded anywhere.
          Product data comes from Open Food Facts. Ingredient amounts are estimated
          from label order with anchor ingredients (salt, leavening, preservatives)
          as calibration points — rough by design.
        </p>
        <p className="muted small">
          This is a pattern-finding tool, not a diagnosis. Correlations here can be
          confounded (stress, sleep, combinations). Suspected severe allergies —
          hives, swelling, trouble breathing — belong with an allergist, and this
          app must not be your safety mechanism for those.
        </p>
      </div>

      <button className="danger" onClick={wipe}>Delete all data</button>
    </div>
  );
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Native app: daily end-of-day check-in reminder. */
function ReminderCard() {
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
      <h3>Daily check-in reminder</h3>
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
function LookCard() {
  const mode = parseGlassMode(useLiveQuery(() => db.meta.get(GLASS_KEY), [])?.value);
  const opts: [GlassMode, string][] = [['auto', 'Automatic'], ['on', 'Glass'], ['off', 'Solid']];
  return (
    <div className="card">
      <h3>Look</h3>
      <div className="seg small">
        {opts.map(([k, label]) => (
          <button key={k} className={mode === k ? 'sel' : ''} onClick={() => setMeta(GLASS_KEY, k)}>{label}</button>
        ))}
      </div>
      <p className="muted small" style={{ margin: 0 }}>{GLASS_TEXT[mode]}</p>
    </div>
  );
}
