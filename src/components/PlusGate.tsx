import type { ReactNode } from 'react';
import Icon from './Icon';
import { FEATURES, PLUS_NAME, type Feature } from '../lib/paywall/plan';
import { openPlus, usePlus } from '../lib/paywall/usePlus';

/**
 * Shows its children if the feature is unlocked, else a card that says what
 * the feature does and opens the price screen. With the paywall switched off
 * it renders the children and nothing else.
 */
export default function PlusGate({ feature, children }: { feature: Feature; children: ReactNode }) {
  const plus = usePlus();
  if (plus.has(feature)) return <>{children}</>;
  if (!plus.loaded) return null;
  return <PlusLocked feature={feature} />;
}

export function PlusLocked({ feature }: { feature: Feature }) {
  const f = FEATURES[feature];
  return (
    <div className="card plus-locked">
      <div className="card-head">
        <span className="card-icon"><Icon name="sparkle" size={20} /></span>
        <h3>{f.title}</h3>
        <span className="badge">Plus</span>
      </div>
      <div className="muted small">{f.pitch} Part of {PLUS_NAME}. Everything you've logged stays yours either way.</div>
      <button className="tonal" style={{ marginTop: 12 }} onClick={() => openPlus(feature)}>See {PLUS_NAME}</button>
    </div>
  );
}

/** A topic's header line when its feature is locked. */
export const LOCKED_SUMMARY = `Part of ${PLUS_NAME}`;
