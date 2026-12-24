import { useEffect, useRef, useState } from 'react';
import Icon, { PageHead } from '../components/Icon';
import {
  ALWAYS_FREE, FEATURES, PLUS_NAME, fmtPrice, plusFeatures, yearlySaving, type Plan, type PriceVariant,
} from '../lib/paywall/plan';
import { getBillingProvider } from '../lib/paywall/billing';
import type { InterestSource } from '../lib/paywall/events';
import { interestSummary } from '../lib/paywall/events';
import { openPlus, priceVariant, recordInterest, saveEntitlement, useInterestEvents, usePlus } from '../lib/paywall/usePlus';

/**
 * The price screen. It records, on this device only, that it was shown and
 * whether the subscribe button was pressed. While nothing is on sale, a
 * press charges nothing and the screen says so straight away.
 */
export default function PlusScreen({ source, onDone }: { source: InterestSource; onDone: () => void }) {
  const plus = usePlus();
  const [variant, setVariant] = useState<PriceVariant | null>(null);
  const [plan, setPlan] = useState<Plan>('yearly');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [notOnSale, setNotOnSale] = useState(false);
  const screen = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const shownAt = Date.now();
    screen.current = shownAt;
    let variantId = '';
    priceVariant().then(v => {
      if (cancelled) return;
      variantId = v.id;
      setVariant(v);
      void recordInterest({ kind: 'shown', at: shownAt, screen: shownAt, variant: v.id, source });
    }).catch(e => console.error('price screen failed', e));
    return () => {
      cancelled = true;
      if (variantId) void recordInterest({ kind: 'closed', at: Date.now(), screen: shownAt, variant: variantId, source });
    };
  }, [source]);

  const subscribe = async () => {
    if (!variant || busy) return;
    setBusy(true); setMsg(null);
    await recordInterest({ kind: 'tap', at: Date.now(), screen: screen.current, variant: variant.id, source, plan });
    try {
      const r = await getBillingProvider().purchase(plan);
      if (r.ok) {
        await saveEntitlement(r.entitlement);
        onDone();
      } else if (r.reason === 'unavailable') {
        setNotOnSale(true);
      } else if (r.reason === 'error') {
        setMsg(`The purchase didn't go through${r.message ? `: ${r.message}` : ''}. You weren't charged.`);
      }
    } catch (e) {
      setMsg(`The purchase didn't go through: ${e instanceof Error ? e.message : String(e)}. You weren't charged.`);
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true); setMsg(null);
    try {
      const provider = getBillingProvider();
      if (!(await provider.available())) { setMsg("Purchases aren't available in this version of ReacTrack."); return; }
      const e = await provider.restore();
      await saveEntitlement(e);
      setMsg(e?.active ? `${PLUS_NAME} is back on.` : `No ${PLUS_NAME} subscription was found on this account.`);
    } catch (e) {
      setMsg(`Couldn't check for a subscription: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  if (plus.entitled) {
    return (
      <div className="plus-screen">
        <PageHead title={`You have ${PLUS_NAME}`} sub="Every feature is unlocked. You can manage or cancel the subscription in Google Play." />
        <button className="secondary" onClick={onDone}>Done</button>
      </div>
    );
  }

  if (notOnSale) {
    return (
      <div className="plus-screen">
        <PageHead title="Thanks for your interest"
          sub={`${PLUS_NAME} isn't on sale yet, so nothing was charged and no payment was started. Knowing you'd want it helps decide whether to build it.`} />
        <div className="notice">Everything you've logged, and every free feature, keeps working as it does now.</div>
        <button className="primary" onClick={onDone}>Back to ReacTrack</button>
      </div>
    );
  }

  const saving = variant ? yearlySaving(variant) : 0;
  return (
    <div className="plus-screen">
      <PageHead title={PLUS_NAME} sub="Go further with what your logs show." />
      <ul className="plus-list">
        {plusFeatures().map(f => (
          <li key={f}><span className="plus-tick"><Icon name="sparkle" size={16} /></span>
            <span><b>{FEATURES[f].title}.</b> {FEATURES[f].pitch}</span></li>
        ))}
      </ul>
      <div className="field-label">Always free</div>
      <ul className="plus-list free">
        {ALWAYS_FREE.map(t => <li key={t}><span className="plus-tick"><Icon name="check" size={16} /></span><span>{t}</span></li>)}
      </ul>
      {variant && <>
        <div className="plus-plans" role="radiogroup" aria-label="Plan">
          {(['yearly', 'monthly'] as const).map(p => (
            <button key={p} role="radio" aria-checked={plan === p} className={`plus-plan${plan === p ? ' sel' : ''}`} onClick={() => setPlan(p)}>
              <span className="plus-plan-name">{p === 'yearly' ? 'Yearly' : 'Monthly'}</span>
              <b>{fmtPrice(p === 'yearly' ? variant.yearly : variant.monthly, variant.currency)}</b>
              <span className="muted small">{p === 'yearly'
                ? `a year${saving > 0 ? `, ${fmtPrice(variant.yearly / 12, variant.currency)} a month` : ''}`
                : 'a month'}</span>
              {p === 'yearly' && saving > 0 && <span className="badge green">Save {saving}%</span>}
            </button>
          ))}
        </div>
        <button className="primary" style={{ width: '100%' }} disabled={busy} onClick={subscribe}>
          {busy ? 'One moment…' : plan === 'yearly'
            ? `Subscribe for ${fmtPrice(variant.yearly, variant.currency)} a year`
            : `Subscribe for ${fmtPrice(variant.monthly, variant.currency)} a month`}
        </button>
      </>}
      {msg && <div className="notice" style={{ marginTop: 10 }}>{msg}</div>}
      <div className="plus-foot">
        <button className="text-btn" disabled={busy} onClick={restore}>Restore a purchase</button>
        <button className="text-btn" onClick={onDone}>Not now</button>
      </div>
    </div>
  );
}

/** Your data: whether Plus is on, a way to the price screen, and what the screen has recorded here. */
export function PlusCard() {
  const plus = usePlus();
  const events = useInterestEvents();
  const sum = events ? interestSummary(events) : null;
  return (
    <div className="card">
      <div className="muted small">
        {plus.entitled
          ? `Every feature is unlocked. You can manage or cancel the subscription in Google Play.`
          : `${PLUS_NAME} adds ${plusFeatures().map(f => FEATURES[f].title.toLowerCase()).join(', ')}. Logging, scanning, allergy warnings, your results and all your data stay free.`}
      </div>
      <button className="tonal" style={{ marginTop: 12 }} onClick={() => openPlus('menu')}>
        {plus.entitled ? `About ${PLUS_NAME}` : `See ${PLUS_NAME}`}
      </button>
      {sum && sum.shown > 0 && (
        <div className="muted small" style={{ marginTop: 10 }}>
          Kept on this phone only: the price screen has been shown {sum.shown} {sum.shown === 1 ? 'time' : 'times'},
          and subscribe was pressed on {sum.tapped} of them.
        </div>
      )}
    </div>
  );
}
