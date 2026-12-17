import { useEffect, useRef, useState, useCallback } from 'react';
import { db, noteUserWrite } from '../db';
import { lookupProduct, productFromManualEntry, exposuresForPortion } from '../lib/off';
import { startScanner, type StopFn } from '../lib/scanner';
import { isNative } from '../lib/platform';
import { scoreProduct } from '../lib/inference';
import { GROUP_LABEL } from '../lib/triggers';
import { fmtGrams, toLocalInput, fromLocalInput } from '../hooks';
import type { Product, ModelState, RiskAssessment } from '../types';
import { allergyShort, checkProductAllergies, type AllergyCheckResult, type KnownAllergy } from '../lib/allergies';
import Icon, { PageHead } from '../components/Icon';

type Phase =
  | { kind: 'scanning' }
  | { kind: 'loading'; barcode: string }
  | { kind: 'notfound'; barcode: string; netError?: boolean }
  | { kind: 'result'; product: Product }
  | { kind: 'logged'; product: Product };

export default function ScanPage({ model, allergies }: { model?: ModelState; allergies?: KnownAllergy[] }) {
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
      // refresh cache entries older than 30 days, and ones saved before
      // "may contain" tags were kept
      if (!product || Date.now() - product.fetchedAt > 30 * 86400_000
        || (product.source === 'off' && product.traceTags === undefined)) {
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
        <PageHead title="Scan a product" sub="See what's in it, whether it has your allergies, and log it if you eat it." />
        {isNative ? (
          <div className="scan-hero">
            <div className="scan-hero-icon"><Icon name="scan" size={40} /></div>
            <p>Point your camera at the barcode.</p>
            <button className="primary" disabled={nativeBusy || phase.kind === 'loading'} onClick={openNativeScanner}>
              Scan a barcode
            </button>
          </div>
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
            inputMode="numeric" placeholder="Or type the barcode number"
            value={manualCode} onChange={e => setManualCode(e.target.value)}
          />
          <button className="secondary" style={{ maxWidth: 110 }} type="submit">Look up</button>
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
      allergies={allergies ?? []}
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

function ProductResult({ product, model, allergies, justLogged, onLogged, onRescan }: {
  product: Product; model?: ModelState; allergies: KnownAllergy[]; justLogged: boolean;
  onLogged: () => void; onRescan: () => void;
}) {
  const serving = product.servingGrams ?? 100;
  const [portion, setPortion] = useState(serving);
  const [when, setWhen] = useState(() => toLocalInput(Date.now()));
  const risk: RiskAssessment | null = model ? scoreProduct(model, product, portion) : null;
  const allergyCheck = allergies.length ? checkProductAllergies(product, portion, allergies) : null;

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
      <div className="prod-head" style={{ margin: '8px 2px 16px' }}>
        {product.imageUrl && <img className="prod-img" src={product.imageUrl} alt="" />}
        <div>
          <div className="prod-name">{product.name}</div>
          {product.brand && <div className="muted">{product.brand}</div>}
        </div>
      </div>

      {allergyCheck && <AllergyBanner check={allergyCheck} />}
      {risk && <RiskCard risk={risk} />}

      <div className="card">
        <h3>Did you eat it?</h3>
        <label className="field">How much (grams)
          <input type="number" inputMode="decimal" value={portion}
            onChange={e => setPortion(Math.max(1, Number(e.target.value) || 0))} />
        </label>
        <div className="row" style={{ marginBottom: 10 }}>
          {[0.5, 1, 2].map(m => (
            <button key={m} className="secondary" onClick={() => setPortion(Math.round(serving * m))}>
              {m === 1 ? `1 serving (${serving} g)` : m === 0.5 ? '½ serving' : '2 servings'}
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
          ? <div className="notice">Logged. If symptoms show up later, add them in the Log tab. ReacTrack links them back to what you ate.</div>
          : <button className="primary" onClick={logEat}>I ate this</button>}
      </div>

      <IngredientList product={product} portion={portion} />
      <button className="tonal" onClick={onRescan}><Icon name="scan" size={20} /> Scan another</button>
    </div>
  );
}

function AllergyBanner({ check }: { check: AllergyCheckResult }) {
  const fine = 'Always read the label too: product data can be missing or out of date.';
  if (check.level === 'gray') {
    return (
      <div className="banner gray">
        <span className="banner-icon"><Icon name="help" /></span>
        <div>
          <div className="banner-title">Can't check this product</div>
          <div className="banner-body">It has no ingredient list in Open Food Facts, so ReacTrack can't tell whether it has your allergies. Read the label yourself.</div>
        </div>
      </div>
    );
  }
  if (check.level === 'green') {
    return (
      <div className="banner green">
        <span className="banner-icon"><Icon name="check" /></span>
        <div>
          <div className="banner-title">None of your listed allergies found</div>
          <div className="banner-body">Based on its ingredient list and allergen info.</div>
          <div className="fine">{fine}</div>
        </div>
      </div>
    );
  }
  const first = check.hits[0];
  const title = check.level === 'red'
    ? `Contains ${check.hits.filter(h => h.allergy.kind === 'diagnosed' && h.how === 'contains').map(h => allergyShort(h.allergy).toLowerCase()).join(', ')}`
    : first.how === 'contains' ? `Contains ${allergyShort(first.allergy).toLowerCase()}` : `May contain ${allergyShort(first.allergy).toLowerCase()}`;
  return (
    <div className={`banner ${check.level}`}>
      <span className="banner-icon"><Icon name="alert" /></span>
      <div>
        <div className="banner-title">{title}</div>
        <ul className="banner-body">
          {check.hits.map(h => (
            <li key={`${h.allergy.id}-${h.how}`}>
              {h.how === 'contains' ? 'Contains' : 'May contain traces of'} {allergyShort(h.allergy).toLowerCase()}
              {h.how === 'contains' && h.grams != null && h.grams >= 0.05 ? ` (about ${fmtGrams(h.grams)})` : ''}
              {' · '}{h.allergy.kind === 'diagnosed' ? 'your diagnosed allergy' : 'you think this bothers you'}
            </li>
          ))}
        </ul>
        {!check.hasIngredientList && <div className="fine">There's no full ingredient list, so other allergens can't be ruled out.</div>}
        <div className="fine">{fine}</div>
      </div>
    </div>
  );
}

function RiskCard({ risk }: { risk: RiskAssessment }) {
  if (risk.status === 'insufficient-data') {
    const r = risk.readiness;
    const done = Math.round(100 * Math.min(r.days / r.daysNeeded, r.analysedMeals / r.mealsNeeded, r.reactions / r.reactionsNeeded, 1));
    return (
      <div className="card flat">
        <h3>From your logs</h3>
        <div className="muted small">
          ReacTrack is still learning which foods go with your symptoms ({done}% of the way). Keep scanning what you eat
          and logging symptoms.
        </div>
        <div className="progressbar"><div style={{ width: `${done}%` }} /></div>
      </div>
    );
  }
  const tone = risk.verdict === 'high' ? 'red' : risk.verdict === 'caution' ? 'amber' : 'gray';
  return (
    <div className="card">
      <div className="link-head">
        <h3 style={{ margin: 0 }}>From your logs</h3>
        <span className={`badge ${tone}`}>
          {risk.verdict === 'high' ? 'Linked to your symptoms' : risk.verdict === 'caution' ? 'Worth a look' : 'No links found'}
        </span>
      </div>
      <div style={{ fontWeight: 600 }}>{risk.headline}</div>
      {risk.detail && <div className="muted small" style={{ marginTop: 4 }}>{risk.detail}</div>}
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
    <div className="muted small" style={{ marginTop: 10 }}>
      Per 100 g: {items.map(([k, v]) => `${v}${k === 'kcal' ? '' : ' g'} ${k}`).join(' · ')}
    </div>
  );
}

function IngredientList({ product, portion }: { product: Product; portion: number }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card tight">
      <button className="text" style={{ width: '100%', textAlign: 'left' }} onClick={() => setOpen(o => !o)}>
        {open ? 'Hide' : 'Show'} ingredients ({product.ingredients.length})
      </button>
      {open && (
        <div>
          <Nutrients product={product} />
          <div className="muted small" style={{ margin: '6px 0 8px' }}>
            Amounts are rough estimates from the order on the label{product.ingredients.some(i => i.estimateSource === 'off')
              ? ' and Open Food Facts data' : ''}.
          </div>
          {product.ingredients.map(ing => (
            <div className="ing-row" key={`${ing.id}-${ing.rank}`}>
              <div className="ing-name">
                {ing.text}
                {ing.groups.length > 0 &&
                  <div className="ing-groups">{ing.groups.map(g => GROUP_LABEL[g] ?? g).join(', ')}</div>}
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
      <PageHead title={netError ? 'Lookup failed' : 'Product not found'} />
      <div className="notice">
        {netError
          ? `Couldn't reach Open Food Facts (offline?). You can retry, or enter the label by hand.`
          : `Barcode ${barcode} isn't in Open Food Facts yet. Type the product name and copy the ingredient
             list from the label, in order, and ReacTrack does the rest.`}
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
