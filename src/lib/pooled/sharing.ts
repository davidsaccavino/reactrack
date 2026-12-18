// Opt-in pooled sharing: the consent record, and sending summaries.
//
// Off for everyone unless they turn it on in its own screen (SharingCard).
// Turned off again at any time; turning it off can also ask the server to
// delete what was sent under the current id. Nothing here runs unless the
// build sets VITE_POOLED_SHARING=1, and nothing is sent unless it also sets
// VITE_POOLED_ENDPOINT to an https address. There is no server yet, so the
// released app neither offers nor sends anything.

import type { ModelState } from '../../types';
import { buildSummary, newSummaryId, type PooledSummary } from './summary';

/** Bump when the consent wording changes in a way people must agree to again. */
export const CONSENT_VERSION = 1;
export const SHARING_KEY = 'pooledSharing';
export const SEND_EVERY_DAYS = 7;

const env = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env) ?? {};

export const POOLED_SHARING = {
  /** Show the sharing screen at all. */
  offered: env.VITE_POOLED_SHARING === '1',
  /** Where summaries go: an https address, or '' for nowhere (the default). */
  endpoint: /^https:\/\/[^\s]+$/.test(env.VITE_POOLED_ENDPOINT ?? '') ? env.VITE_POOLED_ENDPOINT! : '',
};

export interface SharingState {
  optedIn: boolean;
  consentVersion?: number;
  consentedAt?: number;      // kept on the phone only
  id?: string;               // random, made at opt-in; sent with each summary
  lastSentAt?: number;
  lastResult?: 'sent' | 'no-server' | 'too-early' | 'failed';
  pendingDelete?: string[];  // ids to ask the server to delete, retried until it confirms
}

export interface MetaStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

export function parseSharing(x: unknown): SharingState {
  const o = (x && typeof x === 'object' ? x : {}) as Partial<SharingState>;
  return {
    optedIn: o.optedIn === true && o.consentVersion === CONSENT_VERSION && typeof o.id === 'string',
    ...(typeof o.consentVersion === 'number' ? { consentVersion: o.consentVersion } : {}),
    ...(typeof o.consentedAt === 'number' ? { consentedAt: o.consentedAt } : {}),
    ...(typeof o.id === 'string' ? { id: o.id } : {}),
    ...(typeof o.lastSentAt === 'number' ? { lastSentAt: o.lastSentAt } : {}),
    ...(o.lastResult ? { lastResult: o.lastResult } : {}),
    pendingDelete: Array.isArray(o.pendingDelete) ? o.pendingDelete.filter(s => typeof s === 'string') : [],
  };
}

export async function getSharing(store: MetaStore): Promise<SharingState> {
  return parseSharing(await store.get(SHARING_KEY));
}

/** Turn sharing on, with a fresh random id. */
export async function optIn(store: MetaStore, now = Date.now()): Promise<SharingState> {
  const cur = await getSharing(store);
  const next: SharingState = { optedIn: true, consentVersion: CONSENT_VERSION, consentedAt: now, id: newSummaryId(), pendingDelete: cur.pendingDelete };
  await store.set(SHARING_KEY, next);
  return next;
}

/** Turn sharing off. With deleteSent, the current id is queued for deletion on the server. */
export async function optOut(store: MetaStore, deleteSent: boolean): Promise<SharingState> {
  const cur = await getSharing(store);
  const pending = [...(cur.pendingDelete ?? [])];
  if (deleteSent && cur.id && cur.lastSentAt && !pending.includes(cur.id)) pending.push(cur.id);
  const next: SharingState = { optedIn: false, pendingDelete: pending };
  await store.set(SHARING_KEY, next);
  return next;
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; credentials: 'omit'; referrerPolicy: 'no-referrer'; cache: 'no-store' }) => Promise<{ ok: boolean }>;

const post = (f: Fetch, url: string, body: unknown) =>
  f(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });

/**
 * Called after the model retrains. Sends any pending delete requests, then,
 * when opted in and a week has passed, this person's latest summary. Never
 * throws. Returns what it sent, for tests.
 */
export async function syncSharing(
  model: ModelState | undefined, store: MetaStore, appVersion: string,
  opts: { endpoint?: string; fetch?: Fetch; now?: number } = {},
): Promise<{ sent?: PooledSummary; deleted: string[] }> {
  const endpoint = opts.endpoint ?? POOLED_SHARING.endpoint;
  const f = opts.fetch ?? (typeof fetch !== 'undefined' ? (fetch as unknown as Fetch) : undefined);
  const now = opts.now ?? Date.now();
  const out: { sent?: PooledSummary; deleted: string[] } = { deleted: [] };
  try {
    const st = await getSharing(store);
    if (!endpoint || !f) {
      if (st.optedIn && st.lastResult !== 'no-server') await store.set(SHARING_KEY, { ...st, lastResult: 'no-server' });
      return out;
    }
    const left: string[] = [];
    for (const id of st.pendingDelete ?? []) {
      let ok = false;
      try { ok = (await post(f, `${endpoint}/delete`, { id })).ok; } catch { ok = false; }
      if (ok) out.deleted.push(id); else left.push(id);
    }
    let next: SharingState = { ...st, pendingDelete: left };
    if (st.optedIn && st.id && model && (!st.lastSentAt || now - st.lastSentAt >= SEND_EVERY_DAYS * 86_400_000)) {
      const summary = buildSummary(model, st.id, appVersion);
      if (!summary) next = { ...next, lastResult: 'too-early' };
      else {
        let ok = false;
        try { ok = (await post(f, `${endpoint}/summary`, summary)).ok; } catch { ok = false; }
        next = ok ? { ...next, lastSentAt: now, lastResult: 'sent' } : { ...next, lastResult: 'failed' };
        if (ok) out.sent = summary;
      }
    }
    // a withdrawal while this ran wins
    const latest = await getSharing(store);
    if (!latest.optedIn && st.optedIn) next = { ...latest, pendingDelete: [...new Set([...(latest.pendingDelete ?? []), ...left])] };
    await store.set(SHARING_KEY, next);
  } catch { /* sharing never gets in the way of the app */ }
  return out;
}
