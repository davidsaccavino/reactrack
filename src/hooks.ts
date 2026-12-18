import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { db } from './db';
import { trainModel } from './lib/inference';
import type { ModelState, EatEvent, ReactionEvent, CheckIn } from './types';
import { ALLERGIES_KEY, ALLERGY_SETUP_KEY, groupName, parseAllergies, suspectedGroups, type KnownAllergy } from './lib/allergies';

export function useEats() {
  return useLiveQuery(() => db.eats.orderBy('timestamp').reverse().toArray(), []) ?? undefined;
}
export function useReactions() {
  return useLiveQuery(() => db.reactions.orderBy('timestamp').reverse().toArray(), []) ?? undefined;
}

export function useCheckins() {
  return useLiveQuery(() => db.checkins.toArray(), []) ?? undefined;
}

/** The user's known allergies (undefined while loading). */
export function useKnownAllergies(): KnownAllergy[] | undefined {
  return useLiveQuery(async () => parseAllergies((await db.meta.get(ALLERGIES_KEY))?.value), []);
}
/** Whether the first-run allergy question has been answered (undefined while loading). */
export function useAllergySetupDone(): boolean | undefined {
  return useLiveQuery(async () => !!(await db.meta.get(ALLERGY_SETUP_KEY)), []);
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
function train(eats: EatEvent[], reactions: ReactionEvent[], checkins: CheckIn[], checkGroups: string[]): Promise<ModelState> {
  const w = getWorker();
  if (!w) return Promise.resolve(trainModel(eats, reactions, checkins, checkGroups));
  const id = nextId++;
  return new Promise((resolve) => {
    const onMsg = (ev: MessageEvent<{ id: number; model?: ModelState; error?: string }>) => {
      if (ev.data.id !== id) return;
      w.removeEventListener('message', onMsg);
      // if the worker failed, fall back to training here
      resolve(ev.data.model ?? trainModel(eats, reactions, checkins, checkGroups));
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, eats, reactions, checkins, checkGroups });
  });
}

/** Retrains on-device (in a Web Worker) shortly after the logs change. */
export function useModel(): ModelState | undefined {
  const eats = useEats();
  const reactions = useReactions();
  const checkins = useCheckins();
  const allergies = useKnownAllergies();
  const checkKey = allergies ? suspectedGroups(allergies).sort().join(',') : undefined;
  const [model, setModel] = useState<ModelState | undefined>();
  const gen = useRef(0);
  useEffect(() => {
    if (!eats || !reactions || !checkins || checkKey === undefined) return;
    const mine = ++gen.current;
    // short debounce: a quick run of edits retrains once
    const t = setTimeout(() => {
      train(eats, reactions, checkins, checkKey ? checkKey.split(',') : [])
        .then(m => { if (gen.current === mine) setModel(m); });
    }, 150);
    return () => clearTimeout(t);
  }, [eats, reactions, checkins, checkKey]);
  return model;
}

export const fmtTime = (t: number) =>
  new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export { fmtGrams } from './lib/format';

/** The second line under a meal in lists: its amount, or how it was logged. */
export function eatDetail(e: EatEvent): string {
  if (e.quick) {
    const names = Object.keys(e.exposures).map(g => groupName(g).toLowerCase());
    return `quick log${names.length ? `: ${names.join(', ')}` : ''}${e.absent?.length ? ', nothing else on the list' : ''}`;
  }
  if (e.unscanned) return 'not scanned';
  return `${Math.round(e.portionGrams)} g`;
}

/** datetime-local <-> epoch ms helpers (local time) */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function fromLocalInput(s: string): number {
  return new Date(s).getTime();
}
