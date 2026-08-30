import { useRef, useState } from 'react';
import { db, exportAll, importAll, type ExportBundle } from '../db';

export default function SettingsPage() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');

  const doExport = async () => {
    const bundle = await exportAll();
    const blob = new Blob([JSON.stringify(bundle, null, 1)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `reactrack-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setMsg(`Exported ${bundle.eats.length} meals, ${bundle.reactions.length} reactions, ${bundle.products.length} products.`);
  };

  const doImport = async (f: File) => {
    try {
      const bundle = JSON.parse(await f.text()) as ExportBundle;
      await importAll(bundle, mode);
      setMsg(`Imported (${mode}): ${bundle.eats.length} meals, ${bundle.reactions.length} reactions.`);
    } catch (e) {
      setMsg(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const wipe = async () => {
    if (!confirm('Delete ALL local data? Export first if you want a backup.')) return;
    await Promise.all([db.products.clear(), db.eats.clear(), db.reactions.clear()]);
    setMsg('All data deleted.');
  };

  return (
    <div>
      <h1>Settings & data</h1>
      {msg && <div className="notice">{msg}</div>}

      <div className="card">
        <h2 style={{ marginTop: 0 }}>Backup</h2>
        <p className="muted small">
          Everything lives on this device (IndexedDB). Export regularly — clearing
          browser data clears your logs.
        </p>
        <button className="primary" onClick={doExport}>Export JSON</button>
        <div style={{ height: 10 }} />
        <div className="row" style={{ marginBottom: 10 }}>
          <button className={mode === 'merge' ? 'primary' : 'secondary'} onClick={() => setMode('merge')}>Merge</button>
          <button className={mode === 'replace' ? 'primary' : 'secondary'} onClick={() => setMode('replace')}>Replace</button>
        </div>
        <button className="secondary" onClick={() => fileRef.current?.click()}>Import JSON…</button>
        <input ref={fileRef} type="file" accept="application/json" hidden
          onChange={e => { const f = e.target.files?.[0]; if (f) doImport(f); e.target.value = ''; }} />
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>About the model</h2>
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
