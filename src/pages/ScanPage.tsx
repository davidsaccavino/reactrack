import { useEffect, useRef, useState, useCallback } from 'react';
import { db, noteUserWrite } from '../db';
import { lookupProduct, productFromManualEntry, exposuresForPortion, hasIngredientList, withLabelText } from '../lib/off';
import { startScanner, type StopFn } from '../lib/scanner';
import { isNative } from '../lib/platform';
import { scoreProduct } from '../lib/inference';
import { GROUP_LABEL } from '../lib/triggers';
import { fmtGrams, toLocalInput, fromLocalInput } from '../hooks';
import { fmtNutrient, fmtShare } from '../lib/format';
import type { Product, ModelState, RiskAssessment } from '../types';
import { CLASS_LABEL } from '../types';
import { checkProductAllergies, type KnownAllergy } from '../lib/allergies';
import { scanSummary, type ScanSummary } from '../lib/scanSummary';
import Icon, { TONE_ICON, ToneBadge } from '../components/Icon';
import { PredictionBars } from './AccuracyCards';
import { scanLimits } from '../lib/scanLimits';
import { everyday } from '../lib/servings';
import { celebrate, haptic } from '../lib/feel';
import { undoAdd } from '../lib/checkin';
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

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
          let fresh = await lookupProduct(code);
          // keep a list the person added from the label while Open Food Facts still has none
          if (fresh && cached?.source === 'manual' && cached.ingredientsText && !hasIngredientList(fresh))
            fresh = withLabelText(fresh, cached.ingredientsText);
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
        <p className="muted" style={{ margin: '-6px 2px 14px' }}>See what's in it, whether it has your allergies, and log it if you eat it.</p>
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
      onProductChanged={p => setPhase({ kind: 'result', product: p })}
      onRescan={() => {
        setPhase({ kind: 'scanning' });
        if (isNative) void openNativeScanner();
      }}
    />
  );
}

// ---------- product result + risk ----------

function ProductResult({ product, model, allergies, justLogged, onLogged, onRescan, onProductChanged }: {
  product: Product; model?: ModelState; allergies: KnownAllergy[]; justLogged: boolean;
  onLogged: () => void; onRescan: () => void; onProductChanged: (p: Product) => void;
}) {
  const serving = product.servingGrams ?? 100;
  const [portion, setPortion] = useState(serving);
  const [when, setWhen] = useState(() => toLocalInput(Date.now()));
  const risk: RiskAssessment | null = model ? scoreProduct(model, product, portion) : null;
  const allergyCheck = allergies.length ? checkProductAllergies(product, portion, allergies) : null;
  const summary = scanSummary(allergyCheck, risk);
  const limits = model ? scanLimits(model, product).filter(l => l.servings <= 6) : [];
  const limitGrams = limits.length ? limits[0].productGrams : Infinity;
  const perServing = { one: 'serving', many: 'servings', grams: serving };
  const ateBtn = useRef<HTMLButtonElement>(null);

  const logEat = async () => {
    const t = fromLocalInput(when);
    const id = await db.eats.add({
      barcode: product.barcode,
      productName: product.name,
      timestamp: Number.isFinite(t) ? Math.min(t, Date.now()) : Date.now(),
      portionGrams: portion,
      exposures: exposuresForPortion(product, portion),
    });
    await noteUserWrite();
    celebrate(ateBtn.current, `Logged ${product.name}`, undoAdd('eats', id));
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

      {summary && <ScanBanner summary={summary} />}
      {!hasIngredientList(product) && !justLogged && (
        <AddLabelCard onSave={async text => {
          const p = withLabelText(product, text);
          await db.products.put(p);
          await noteUserWrite();
          onProductChanged(p);
        }} />
      )}
      {risk && <RiskCard risk={risk} />}
      {risk?.predictions && (
        <div className="card appear">
          <h3>Chance of symptoms after this much</h3>
          <PredictionBars predictions={risk.predictions} />
        </div>
      )}

      <div className="card">
        <h3>Did you eat it?</h3>
        <label className="field">How much (grams)
          <input type="number" inputMode="decimal" value={portion}
            onChange={e => setPortion(Math.max(1, Number(e.target.value) || 0))} />
        </label>
        <div className="portion-pick">
          {[0.5, 1, 2].map(m => {
            const g = Math.round(serving * m);
            const over = g >= limitGrams;
            return (
              <button key={m} className={`${portion === g ? 'sel' : ''}${over ? ' over' : ''}`}
                aria-label={`${m === 1 ? '1 serving' : m === 0.5 ? 'Half a serving' : '2 servings'}${over ? ', past where symptoms start for you' : ''}`}
                onClick={() => { haptic(); setPortion(g); }}>
                <span className="pp-plate" style={{ transform: `scale(${0.55 + 0.3 * Math.sqrt(m)})` }} />
                {m === 1 ? `1 serving${product.servingText ? ` · ${product.servingText}` : ` (${serving} g)`}` : m === 0.5 ? '½ serving' : '2 servings'}
                {over && <span className="pp-warn" aria-hidden="true"><Icon name="alert" size={14} /></span>}
              </button>
            );
          })}
        </div>
        {limits.map(l => (
          <div key={l.symptomClass + l.label} className="threshold-note small">
            <Icon name="alert" size={16} />
            <span>
              {cap(CLASS_LABEL[l.symptomClass])} tend to follow from about <b>{everyday(l.productGrams, perServing)}</b> of
              this, because of the {l.label.toLowerCase()} in it: {Math.round(l.above * 100)}% of the time from that
              much, {Math.round(l.below * 100)}% under it.{portion >= l.productGrams ? ' The amount above is past that.' : ''}
            </span>
          </div>
        ))}
        {!justLogged && (
          <label className="field">When did you eat it?
            <input type="datetime-local" value={when} max={toLocalInput(Date.now())}
              onChange={e => setWhen(e.target.value)} />
          </label>
        )}
        {justLogged
          ? <button className="primary done" disabled><span className="check-pop"><Icon name="check" /></span>Logged</button>
          : <button ref={ateBtn} className="primary" onClick={logEat}>I ate this</button>}
        {justLogged && (
          <div className="muted small" style={{ marginTop: 8 }}>
            If symptoms show up later, tap Symptom at the bottom of the home screen. ReacTrack links them back to what you ate.
          </div>
        )}
      </div>

      <IngredientList product={product} portion={portion} />
      <button className="tonal" onClick={onRescan}><Icon name="scan" size={20} /> Scan another</button>
    </div>
  );
}

function ScanBanner({ summary }: { summary: ScanSummary }) {
  const icon = TONE_ICON[summary.level];
  return (
    <div className={`banner ${summary.level} pop`} role="status">
      <span className="banner-icon"><Icon name={icon} /></span>
      <div>
        <div className="banner-title">{summary.title}</div>
        {summary.body && <div className="banner-body">{summary.body}</div>}
        {summary.lines.length > 0 && (
          <ul className="banner-body">{summary.lines.map(l => <li key={l}>{l}</li>)}</ul>
        )}
        {summary.noList && summary.level !== 'gray' && (
          <div className="fine">There's no full ingredient list, so other allergens can't be ruled out.</div>
        )}
        {summary.level !== 'gray' && <div className="fine">Always read the label too: product data can be missing or out of date.</div>}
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
  const tone = risk.verdict === 'high' || risk.verdict === 'caution' ? 'amber' : 'gray'; // red is kept for diagnosed allergies
  return (
    <div className="card">
      <div className="link-head">
        <h3 style={{ margin: 0 }}>From your logs</h3>
        <ToneBadge tone={tone}>
          {risk.verdict === 'high' ? 'Linked to your symptoms' : risk.verdict === 'caution' ? 'Worth a look' : 'No links found'}
        </ToneBadge>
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
      Per 100 g: {items.map(([k, v]) => k === 'kcal' ? fmtNutrient(v, 'kcal') : `${fmtNutrient(v, 'g')} ${k}`).join(' · ')}
    </div>
  );
}

/** How the amounts were estimated, in a sentence. */
function estimateNote(product: Product): string {
  const has = (s: string) => product.ingredients.some(i => i.estimateSource === s);
  const parts = ['the order on the label', 'typical amounts of additives and seasonings'];
  if (has('label')) parts.unshift('percentages on the label');
  if (has('nutrition')) parts.push('the nutrition facts');
  if (has('off')) parts.push('Open Food Facts data');
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `Amounts are rough estimates from ${list}.`;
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
            {estimateNote(product)}
          </div>
          {product.ingredients.map(ing => (
            <div className="ing-row" key={`${ing.id}-${ing.rank}`}>
              <div className="ing-name">
                {ing.text}
                {ing.groups.length > 0 &&
                  <div className="ing-groups">{ing.groups.map(g => GROUP_LABEL[g] ?? g).join(', ')}</div>}
              </div>
              <div className="ing-mass">
                {fmtShare(ing.massFrac)} · {fmtGrams(ing.massFrac * portion)}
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
      <h3 style={{ margin: '0 2px 10px' }}>{netError ? 'Lookup failed' : 'Product not found'}</h3>
      <div className="notice">
        {netError
          ? `Couldn't reach Open Food Facts (offline?). You can retry, or enter the label by hand.`
          : `Barcode ${barcode} isn't in Open Food Facts yet. Type the product name and ${isNative
            ? 'take a photo of the ingredient list or copy it'
            : 'copy the ingredient list'} from the label, in order, and ReacTrack does the rest.`}
      </div>
      <div className="card">
        <label className="field">Product name
          <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Store-brand granola" />
        </label>
        <IngredientsField text={text} setText={setText} />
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

/**
 * The ingredient list box, with a button (in the app) that fills it from a
 * photo of the label. The person checks the text before saving it.
 */
function IngredientsField({ text, setText }: { text: string; setText: (s: string) => void }) {
  const [reading, setReading] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const read = async () => {
    setReading(true); setNote(null);
    try {
      const { readLabelPhoto } = await import('../lib/labelOcr');
      const r = await readLabelPhoto();
      if (!r) return;
      if (!r.text) { setNote("Couldn't read any text. Try again with the label flat, close up and in good light."); return; }
      setText(r.text);
      setNote(r.found
        ? 'Check it against the label and fix any misread words before saving.'
        : "Couldn't find the word \"Ingredients\", so this is all the text in the photo. Keep only the ingredient list.");
    } catch (e) {
      setNote(`Couldn't read the label: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setReading(false);
    }
  };
  return <>
    {isNative && (
      <button className="tonal" style={{ marginBottom: 12 }} disabled={reading} onClick={read}>
        {reading ? 'Reading the label…' : text ? 'Take another photo' : 'Take a photo of the ingredient list'}
      </button>
    )}
    {note && <div className="notice">{note}</div>}
    <label className="field">Ingredients, {isNative ? 'from the photo or ' : ''}copied from the label in order
      <textarea rows={5} value={text} onChange={e => setText(e.target.value)}
        placeholder="whole grain oats, sugar, canola oil, honey, salt, natural flavor" />
    </label>
  </>;
}

/** Offered when Open Food Facts knows the product but has no ingredient list for it. */
function AddLabelCard({ onSave }: { onSave: (text: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  if (!open) {
    return (
      <div className="card">
        <h3>No ingredient list for this product</h3>
        <div className="muted">
          Add it from the label and ReacTrack can check it against your allergies and your logs.
        </div>
        <button className="tonal" style={{ marginTop: 12 }} onClick={() => setOpen(true)}>Add the ingredient list</button>
      </div>
    );
  }
  return (
    <div className="card">
      <h3>Add the ingredient list</h3>
      <IngredientsField text={text} setText={setText} />
      <div className="row">
        <button className="secondary" onClick={() => { setOpen(false); setText(''); }}>Cancel</button>
        <button className="primary" disabled={!text.trim()} onClick={() => onSave(text.trim())}>Save</button>
      </div>
    </div>
  );
}
