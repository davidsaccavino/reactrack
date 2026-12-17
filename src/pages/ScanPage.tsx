import { useEffect, useRef, useState, useCallback } from 'react';
import { db, noteUserWrite } from '../db';
import { lookupProduct, productFromManualEntry, exposuresForPortion } from '../lib/off';
import { startScanner, type StopFn } from '../lib/scanner';
import { isNative } from '../lib/platform';
import { scoreProduct } from '../lib/inference';
import { fmtGrams, toLocalInput, fromLocalInput } from '../hooks';
import type { Product, ModelState, RiskAssessment } from '../types';

type Phase =
  | { kind: 'scanning' }
  | { kind: 'loading'; barcode: string }
  | { kind: 'notfound'; barcode: string; netError?: boolean }
  | { kind: 'result'; product: Product }
  | { kind: 'logged'; product: Product };

export default function ScanPage({ model }: { model?: ModelState }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'scanning' });
  const [manualCode, setManualCode] = useState('');
  const [camError, setCamError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stopRef = useRef<StopFn | null>(null);
  const busyRef = useRef(false);

  const handleBarcode = useCallback(async (code: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    stopRef.current?.();
    stopRef.current = null;
    setPhase({ kind: 'loading', barcode: code });
    try {
      const cached = await db.products.get(code);
      let product = cached ?? null;
      // refresh cache entries older than 30 days
      if (!product || Date.now() - product.fetchedAt > 30 * 86400_000) {
        try {
          const fresh = await lookupProduct(code);
          if (fresh) { product = fresh; await db.products.put(fresh); }
        } catch (e) {
          if (!product) throw e;
        }
      }
      setPhase(product ? { kind: 'result', product } : { kind: 'notfound', barcode: code });
    } catch {
      setPhase({ kind: 'notfound', barcode: code, netError: true });
    } finally {
      busyRef.current = false;
    }
  }, []);

  // Native app: the scanner is a separate ML Kit screen opened by a button.
  const [nativeMsg, setNativeMsg] = useState<string | null>(null);
  const [nativeBusy, setNativeBusy] = useState(false);
  const openNativeScanner = useCallback(async () => {
    setNativeBusy(true);
    setNativeMsg(null);
    try {
      const { scanNative } = await import('../lib/nativeScanner');
      const code = await scanNative(setNativeMsg);
      if (code) handleBarcode(code);
    } catch (e) {
      setNativeMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setNativeBusy(false);
    }
  }, [handleBarcode]);
  useEffect(() => {
    if (!isNative) return;
    let off: (() => void) | undefined, cancelled = false;
    import('../lib/nativeScanner')
      .then(m => m.onRestoredScan(handleBarcode))
      .then(f => { if (cancelled) f(); else off = f; })
      .catch(() => {});
    return () => { cancelled = true; off?.(); };
  }, [handleBarcode]);

  useEffect(() => {
    if (isNative || phase.kind !== 'scanning') return;
    let cancelled = false;
    setCamError(null);
    (async () => {
      if (!videoRef.current) return;
      const stop = await startScanner(videoRef.current, handleBarcode, setCamError);
      if (cancelled) stop(); else stopRef.current = stop;
    })();
    return () => { cancelled = true; stopRef.current?.(); stopRef.current = null; };
  }, [phase.kind, handleBarcode]);

  if (phase.kind === 'scanning' || phase.kind === 'loading') {
    return (
      <div>
        <h1>Scan a product</h1>
        {isNative ? (
          <button className="primary" style={{ marginBottom: 12 }}
            disabled={nativeBusy || phase.kind === 'loading'} onClick={openNativeScanner}>
            📷 Scan a barcode
          </button>
        ) : (
          <div className="scan-video-wrap">
            <video ref={videoRef} muted playsInline />
            <div className="scan-reticle" />
          </div>
        )}
        {phase.kind === 'loading' && <div className="notice">Looking up {phase.barcode}…</div>}
        {camError && <div className="notice">{camError}</div>}
        {nativeMsg && <div className="notice">{nativeMsg}</div>}
        <form
          onSubmit={e => { e.preventDefault(); if (manualCode.trim()) handleBarcode(manualCode.trim()); }}
          className="row"
        >
          <input
            inputMode="numeric" placeholder="…or type barcode digits"
            value={manualCode} onChange={e => setManualCode(e.target.value)}
          />
          <button className="secondary" style={{ maxWidth: 90 }} type="submit">Look up</button>
        </form>
      </div>
    );
  }

  if (phase.kind === 'notfound') {
    return <ManualEntry barcode={phase.barcode} netError={phase.netError}
      onCancel={() => setPhase({ kind: 'scanning' })}
      onSaved={p => setPhase({ kind: 'result', product: p })} />;
  }

  return (
    <ProductResult
      product={phase.product}
      model={model}
      justLogged={phase.kind === 'logged'}
      onLogged={() => setPhase({ kind: 'logged', product: phase.product })}
      onRescan={() => {
        setPhase({ kind: 'scanning' });
        if (isNative) void openNativeScanner();
      }}
    />
  );
}

// ---------- product result + risk ----------

function ProductResult({ product, model, justLogged, onLogged, onRescan }: {
  product: Product; model?: ModelState; justLogged: boolean;
  onLogged: () => void; onRescan: () => void;
}) {
  const serving = product.servingGrams ?? 100;
  const [portion, setPortion] = useState(serving);
  const [when, setWhen] = useState(() => toLocalInput(Date.now()));
  const risk: RiskAssessment | null = model ? scoreProduct(model, product, portion) : null;

  const logEat = async () => {
    const t = fromLocalInput(when);
    await db.eats.add({
      barcode: product.barcode,
      productName: product.name,
      timestamp: Number.isFinite(t) ? Math.min(t, Date.now()) : Date.now(),
      portionGrams: portion,
      exposures: exposuresForPortion(product, portion),
    });
    await noteUserWrite();
    onLogged();
  };

  return (
    <div>
      <div className="card">
        <div className="prod-head">
          {product.imageUrl && <img className="prod-img" src={product.imageUrl} alt="" />}
          <div>
            <div style={{ fontWeight: 700 }}>{product.name}</div>
            {product.brand && <div className="muted">{product.brand}</div>}
            <div className="muted small">{product.barcode}</div>
          </div>
        </div>
        <Nutrients product={product} />
      </div>

      {risk && <RiskCard risk={risk} />}

      <div className="card">
        <label className="field">Portion eaten (grams)
          <input type="number" inputMode="decimal" value={portion}
            onChange={e => setPortion(Math.max(1, Number(e.target.value) || 0))} />
        </label>
        <div className="row" style={{ marginBottom: 10 }}>
          {[0.5, 1, 2].map(m => (
            <button key={m} className="secondary" onClick={() => setPortion(Math.round(serving * m))}>
              {m === 1 ? `1 serving (${serving} g)` : `${m}×`}
            </button>
          ))}
        </div>
        {!justLogged && (
          <label className="field">When did you eat it?
            <input type="datetime-local" value={when} max={toLocalInput(Date.now())}
              onChange={e => setWhen(e.target.value)} />
          </label>
        )}
        {justLogged
          ? <div className="notice">Logged. If symptoms show up later, add them in the Log tab — the model links them back by onset time.</div>
          : <button className="primary" onClick={logEat}>I ate this</button>}
      </div>

      <IngredientList product={product} portion={portion} />
      <button className="secondary" onClick={onRescan}>Scan another</button>
    </div>
  );
}

function Readiness({ r }: { r: RiskAssessment['readiness'] }) {
  const parts = [
    Math.min(r.days / r.daysNeeded, 1),
    Math.min(r.analysedMeals / r.mealsNeeded, 1),
    Math.min(r.reactions / r.reactionsNeeded, 1),
  ];
  const pct = Math.round(100 * Math.min(...parts));
  return (
    <>
      <div className="muted small">
        Before it can name a trigger it needs {r.daysNeeded} days of logs ({r.days} so far),{' '}
        {r.mealsNeeded} scanned meals ({r.analysedMeals}) and {r.reactionsNeeded} logged symptoms ({r.reactions}).
        Until then it can't tell a real pattern from chance.
      </div>
      <div className="progressbar"><div style={{ width: `${pct}%` }} /></div>
    </>
  );
}

function RiskCard({ risk }: { risk: RiskAssessment }) {
  if (risk.status === 'insufficient-data') {
    return (
      <div className="card">
        <div style={{ fontWeight: 700 }}>Not enough data yet</div>
        <Readiness r={risk.readiness} />
      </div>
    );
  }
  return (
    <div className={`card verdict-card ${risk.verdict}`}>
      <div className="verdict-title">{risk.headline}</div>
      {risk.detail && <div className="muted small">{risk.detail}</div>}
      {risk.matches.length > 0 && (
        <div style={{ marginTop: 8 }}>
          {risk.matches.map(m => (
            <span key={m.group} className={`badge ${risk.verdict === 'high' ? 'high' : 'caution'}`}
              style={{ marginRight: 6 }}>
              {m.label} · {fmtGrams(m.grams)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Nutrients({ product }: { product: Product }) {
  const n = product.nutriments;
  const items = [
    ['kcal', n.energyKcal100g], ['fat', n.fat100g], ['carbs', n.carbs100g],
    ['sugar', n.sugars100g], ['fiber', n.fiber100g], ['protein', n.protein100g], ['salt', n.salt100g],
  ].filter(([, v]) => v != null) as [string, number][];
  if (items.length === 0) return null;
  return (
    <div className="muted small">
      per 100 g: {items.map(([k, v]) => `${v}${k === 'kcal' ? '' : ' g'} ${k}`).join(' · ')}
    </div>
  );
}

function IngredientList({ product, portion }: { product: Product; portion: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card tight">
      <button className="secondary" style={{ border: 'none', background: 'none', textAlign: 'left', padding: '4px 0' }}
        onClick={() => setOpen(o => !o)}>
        {open ? '▾' : '▸'} Ingredients & estimated amounts ({product.ingredients.length})
      </button>
      {open && (
        <div>
          <div className="muted small" style={{ margin: '4px 0 8px' }}>
            Amounts estimated from label order{product.ingredients.some(i => i.estimateSource === 'off')
              ? ' + Open Food Facts data' : ' (rank model with anchor ingredients)'} — treat as rough.
          </div>
          {product.ingredients.map(ing => (
            <div className="ing-row" key={`${ing.id}-${ing.rank}`}>
              <div className="ing-name">
                {ing.text}
                {ing.groups.length > 0 &&
                  <div className="ing-groups">{ing.groups.join(', ')}</div>}
              </div>
              <div className="ing-mass">
                {(ing.massFrac * 100).toFixed(1)}% · {fmtGrams(ing.massFrac * portion)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- manual entry fallback ----------

function ManualEntry({ barcode, netError, onCancel, onSaved }: {
  barcode: string; netError?: boolean; onCancel: () => void; onSaved: (p: Product) => void;
}) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  return (
    <div>
      <h1>{netError ? 'Lookup failed' : 'Not in Open Food Facts'}</h1>
      <div className="notice">
        {netError
          ? `Couldn't reach Open Food Facts (offline?). You can retry, or enter the label by hand.`
          : `Barcode ${barcode} wasn't found. Type the product name and copy the ingredient
             list from the label (in order) — the estimator handles the rest.`}
      </div>
      <div className="card">
        <label className="field">Product name
          <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Store-brand granola" />
        </label>
        <label className="field">Ingredients, copied from the label in order
          <textarea rows={5} value={text} onChange={e => setText(e.target.value)}
            placeholder="whole grain oats, sugar, canola oil, honey, salt, natural flavor" />
        </label>
        <div className="row">
          <button className="secondary" onClick={onCancel}>Cancel</button>
          <button className="primary" disabled={!text.trim()} onClick={async () => {
            const p = productFromManualEntry(barcode, name.trim(), text.trim());
            await db.products.put(p);
            await noteUserWrite();
            onSaved(p);
          }}>Save product</button>
        </div>
      </div>
    </div>
  );
}
