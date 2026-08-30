import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo } from 'react';
import { db } from './db';
import { trainModel } from './lib/inference';
import type { ModelState } from './types';

export function useEats() {
  return useLiveQuery(() => db.eats.orderBy('timestamp').reverse().toArray(), []) ?? undefined;
}
export function useReactions() {
  return useLiveQuery(() => db.reactions.orderBy('timestamp').reverse().toArray(), []) ?? undefined;
}

/** Retrains on-device whenever logs change. Dataset is tiny; this is ~ms. */
export function useModel(): ModelState | undefined {
  const eats = useEats();
  const reactions = useReactions();
  return useMemo(() => {
    if (!eats || !reactions) return undefined;
    return trainModel(eats, reactions);
  }, [eats, reactions]);
}

export const fmtTime = (t: number) =>
  new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export const fmtGrams = (g: number) =>
  g >= 10 ? `${Math.round(g)} g` : g >= 1 ? `${g.toFixed(1)} g` : g >= 0.05 ? `${(g).toFixed(2)} g` : '<0.05 g';

/** datetime-local <-> epoch ms helpers (local time) */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(s: string): number {
  return new Date(s).getTime();
}
