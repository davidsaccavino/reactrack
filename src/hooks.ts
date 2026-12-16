import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { db } from './db';
import { trainModel } from './lib/inference';
import type { ModelState, EatEvent, ReactionEvent, CheckIn } from './types';

export function useEats() {
  return useLiveQuery(() => db.eats.orderBy('timestamp').reverse().toArray(), []) ?? undefined;
}
export function useReactions() {
  return useLiveQuery(() => db.reactions.orderBy('timestamp').reverse().toArray(), []) ?? undefined;
}

export function useCheckins() {
  return useLiveQuery(() => db.checkins.toArray(), []) ?? undefined;
}

let worker: Worker | null | undefined;
function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === 'undefined' ? null
      : new Worker(new URL('./lib/model.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  return worker;
}

let nextId = 1;
function train(eats: EatEvent[], reactions: ReactionEvent[], checkins: CheckIn[]): Promise<ModelState> {
  const w = getWorker();
  if (!w) return Promise.resolve(trainModel(eats, reactions, checkins));
  const id = nextId++;
  return new Promise((resolve) => {
    const onMsg = (ev: MessageEvent<{ id: number; model?: ModelState; error?: string }>) => {
      if (ev.data.id !== id) return;
      w.removeEventListener('message', onMsg);
      // if the worker failed, fall back to training here
      resolve(ev.data.model ?? trainModel(eats, reactions, checkins));
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, eats, reactions, checkins });
  });
}

/** Retrains on-device (in a Web Worker) shortly after the logs change. */
export function useModel(): ModelState | undefined {
  const eats = useEats();
  const reactions = useReactions();
  const checkins = useCheckins();
  const [model, setModel] = useState<ModelState | undefined>();
  const gen = useRef(0);
  useEffect(() => {
    if (!eats || !reactions || !checkins) return;
    const mine = ++gen.current;
    // short debounce: a quick run of edits retrains once
    const t = setTimeout(() => {
      train(eats, reactions, checkins).then(m => { if (gen.current === mine) setModel(m); });
    }, 150);
    return () => clearTimeout(t);
  }, [eats, reactions, checkins]);
  return model;
}

export const fmtTime = (t: number) =>
  new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export { fmtGrams } from './lib/format';

/** datetime-local <-> epoch ms helpers (local time) */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(s: string): number {
  return new Date(s).getTime();
}
