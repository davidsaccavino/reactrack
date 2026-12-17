// Durable on-device copy of the database for the native app.
//
// IndexedDB stays the working store (all queries and live updates are
// unchanged), but a web view's IndexedDB is not guaranteed to survive: iOS
// can clear web view storage under storage pressure. So every table is
// mirrored to JSON files in the app's private Library/files directory, which
// the OS only removes when the app is uninstalled (or its data is cleared).
// On startup, if IndexedDB is empty but the files hold data, the files are
// restored. A SQLite plugin was the first choice, but the maintained one is
// Swift Package Manager-only on iOS while Google ML Kit (barcode scanning)
// ships for CocoaPods only, so the two can't be in the same iOS project.

import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { App } from '@capacitor/app';
import { liveQuery } from 'dexie';
import { db } from '../db';
import {
  STORE_TABLES, chooseSource, makeSlot, parseSlot, pickSlot, slotPath,
  type Slot, type StoreTable,
} from './storeSlots';

const DIR = Directory.Library;
const DEBOUNCE_MS = 400;

interface TableState {
  nextSlot: Slot;
  nextGen: number;
  savedJson: string;     // JSON of the rows last written (skip identical saves)
  pending?: unknown[];
  timer?: ReturnType<typeof setTimeout>;
  writing: Promise<void>;
}

const state = new Map<StoreTable, TableState>();
let lastSavedAt: number | undefined;
let restoredAt: number | undefined;
let lastError: string | undefined;

async function readText(path: string): Promise<string | null> {
  try {
    const r = await Filesystem.readFile({ path, directory: DIR, encoding: Encoding.UTF8 });
    return typeof r.data === 'string' ? r.data : null;
  } catch {
    return null; // missing file
  }
}

async function loadTable(table: StoreTable) {
  const [a, b] = await Promise.all([readText(slotPath(table, 'a')), readText(slotPath(table, 'b'))]);
  return pickSlot(parseSlot(a, table), parseSlot(b, table));
}

function save(table: StoreTable, rows: unknown[]) {
  const st = state.get(table)!;
  st.pending = rows;
  clearTimeout(st.timer);
  st.timer = setTimeout(() => { void flushTable(table); }, DEBOUNCE_MS);
}

function flushTable(table: StoreTable): Promise<void> {
  const st = state.get(table)!;
  clearTimeout(st.timer);
  st.timer = undefined;
  const rows = st.pending;
  st.pending = undefined;
  if (!rows) return st.writing;
  // serialize writes per table so slots alternate in order
  st.writing = st.writing.then(async () => {
    const json = JSON.stringify(rows);
    if (json === st.savedJson) return;
    const file = makeSlot(table, st.nextGen, rows);
    try {
      await Filesystem.writeFile({
        path: slotPath(table, st.nextSlot), directory: DIR, encoding: Encoding.UTF8,
        data: JSON.stringify(file), recursive: true,
      });
      st.savedJson = json;
      st.nextSlot = st.nextSlot === 'a' ? 'b' : 'a';
      st.nextGen++;
      lastSavedAt = file.savedAt;
      lastError = undefined;
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      console.error(`saving ${table} failed`, e);
    }
  });
  return st.writing;
}

/** Write every table's pending changes now (the app is going to the background). */
export async function flushAll() {
  await Promise.all(STORE_TABLES.map(flushTable));
}

export interface NativeStoreStatus { lastSavedAt?: number; restoredAt?: number; lastError?: string }
export const nativeStoreStatus = (): NativeStoreStatus => ({ lastSavedAt, restoredAt, lastError });

let started = false;

/**
 * Run once before the UI renders: restore from the saved files if IndexedDB
 * was cleared, then keep the files in step with every change.
 */
export async function initNativeStore(): Promise<'restored' | 'kept'> {
  if (started) return 'kept';
  started = true;

  const loaded = new Map<StoreTable, Awaited<ReturnType<typeof loadTable>>>();
  for (const t of STORE_TABLES) loaded.set(t, await loadTable(t));

  const idbCount = (await Promise.all(STORE_TABLES.map(t => db.table(t).count()))).reduce((a, b) => a + b, 0);
  const savedCount = [...loaded.values()].reduce((a, l) => a + (l.best?.rows.length ?? 0), 0);
  const source = chooseSource(idbCount, savedCount);

  if (source === 'restore') {
    await db.transaction('rw', STORE_TABLES.map(t => db.table(t)), async () => {
      for (const t of STORE_TABLES) {
        const rows = loaded.get(t)?.best?.rows;
        if (rows?.length) await db.table(t).bulkPut(rows);
      }
    });
    restoredAt = Date.now();
    console.warn(`ReacTrack: restored ${savedCount} rows from the app's saved copy`);
  }

  for (const t of STORE_TABLES) {
    const l = loaded.get(t)!;
    state.set(t, {
      nextSlot: l.nextSlot, nextGen: l.nextGen,
      savedJson: l.best ? JSON.stringify(l.best.rows) : '',
      writing: Promise.resolve(),
    });
  }

  // Marks this IndexedDB as live: after "Delete all data" it still holds this
  // row, so an emptied log is saved as empty instead of being restored.
  if (!(await db.meta.get('nativeStoreSince'))) await db.meta.put({ key: 'nativeStoreSince', value: Date.now() });

  // The first emission of each query saves the current contents, which also
  // migrates data that existed before this copy did.
  for (const t of STORE_TABLES) {
    liveQuery(() => db.table(t).toArray()).subscribe({
      next: rows => save(t, rows),
      error: e => { lastError = String(e); console.error(`watching ${t} failed`, e); },
    });
  }
  App.addListener('pause', () => { void flushAll(); }).catch(() => {});

  return source === 'restore' ? 'restored' : 'kept';
}

/** Hand an export file to the system share sheet (save to Files/Drive, email, …). */
export async function shareExport(fileName: string, json: string): Promise<void> {
  const { Share } = await import('@capacitor/share');
  const { uri } = await Filesystem.writeFile({
    path: `exports/${fileName}`, directory: Directory.Cache, encoding: Encoding.UTF8,
    data: json, recursive: true,
  });
  await Share.share({ title: 'ReacTrack export', files: [uri], dialogTitle: 'Save your ReacTrack export' });
}

/** Hand a binary file (e.g. the doctor report PDF) to the share sheet. */
export async function shareBinary(fileName: string, bytes: Uint8Array, title: string): Promise<void> {
  const { Share } = await import('@capacitor/share');
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const { uri } = await Filesystem.writeFile({
    path: `exports/${fileName}`, directory: Directory.Cache, data: btoa(bin), recursive: true,
  });
  await Share.share({ title, files: [uri], dialogTitle: title });
}
