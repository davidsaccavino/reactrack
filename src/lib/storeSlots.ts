// Pure helpers for the native app's durable copy of the database
// (see nativeStore.ts). Kept free of Capacitor imports so tests can run them.
//
// Each table is saved as JSON in two alternating files ("slots"). A save
// always overwrites the older slot, so if the app dies mid-write the newer
// complete copy in the other slot is still there. Loading picks the valid
// slot with the higher generation number.

export const STORE_TABLES = ['products', 'eats', 'reactions', 'checkins', 'meta', 'recipes', 'weights', 'bowels'] as const;
export type StoreTable = typeof STORE_TABLES[number];

export interface SlotFile {
  format: 'reactrack-store';
  version: 1;
  table: StoreTable;
  gen: number;
  savedAt: number;
  rows: unknown[];
}

export type Slot = 'a' | 'b';

/** Parse one slot file's text; null if missing, truncated or not ours. */
export function parseSlot(text: string | null | undefined, table: StoreTable): SlotFile | null {
  if (!text) return null;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (typeof raw !== 'object' || raw === null) return null;
  const f = raw as Partial<SlotFile>;
  if (f.format !== 'reactrack-store' || f.version !== 1 || f.table !== table) return null;
  if (typeof f.gen !== 'number' || !Number.isFinite(f.gen) || !Array.isArray(f.rows)) return null;
  return { format: 'reactrack-store', version: 1, table, gen: f.gen, savedAt: Number(f.savedAt) || 0, rows: f.rows };
}

/** The newer valid slot, and which slot the next save should overwrite. */
export function pickSlot(a: SlotFile | null, b: SlotFile | null): {
  best: SlotFile | null; bestSlot: Slot | null; nextSlot: Slot; nextGen: number;
} {
  if (!a && !b) return { best: null, bestSlot: null, nextSlot: 'a', nextGen: 1 };
  const useA = !!a && (!b || a.gen >= b.gen);
  const best = useA ? a! : b!;
  const bestSlot: Slot = useA ? 'a' : 'b';
  return { best, bestSlot, nextSlot: bestSlot === 'a' ? 'b' : 'a', nextGen: best.gen + 1 };
}

export function slotPath(table: StoreTable, slot: Slot): string {
  return `store/${table}.${slot}.json`;
}

export function makeSlot(table: StoreTable, gen: number, rows: unknown[], now = Date.now()): SlotFile {
  return { format: 'reactrack-store', version: 1, table, gen, savedAt: now, rows };
}

/**
 * Which copy wins at startup. The browser database (IndexedDB) is the working
 * copy; if it holds any row at all it is current, and the saved files are
 * brought up to date from it. Only when it is completely empty (the OS cleared
 * the web view's storage) and the files hold data are the files restored.
 */
export function chooseSource(idbRowCount: number, savedRowCount: number): 'restore' | 'keep' {
  return idbRowCount === 0 && savedRowCount > 0 ? 'restore' : 'keep';
}
