// Automatic backups for the native app. When something has changed (and at
// most every few hours), a full export is saved to the phone's Documents
// folder: on Android that's the shared Documents/ReacTrack folder, which stays
// when the app is cleared or uninstalled; on iPhone it's the ReacTrack folder
// in the Files app (On My iPhone). The newest seven are kept. Restoring is the
// same as any export: Import a backup and pick the file.

import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { App } from '@capacitor/app';
import { exportAll, getMeta, setMeta } from '../db';
import { platform } from './platform';
import {
  AUTO_BACKUP_FOLDER, AUTO_BACKUP_KEY, backupFileName, filesToPrune, fingerprint, parseAutoBackup, shouldBackUp,
  type AutoBackupState,
} from './autoBackupPlan';

const DIR = Directory.Documents;

export async function getAutoBackup(): Promise<AutoBackupState> {
  return parseAutoBackup(await getMeta(AUTO_BACKUP_KEY), true);
}

async function write(name: string, json: string) {
  await Filesystem.writeFile({
    path: `${AUTO_BACKUP_FOLDER}/${name}`, directory: DIR, encoding: Encoding.UTF8, data: json, recursive: true,
  });
}

async function prune() {
  try {
    const { files } = await Filesystem.readdir({ path: AUTO_BACKUP_FOLDER, directory: DIR });
    for (const name of filesToPrune(files.map(f => f.name))) {
      // a file left by an earlier install may not be ours to delete: skip it
      await Filesystem.deleteFile({ path: `${AUTO_BACKUP_FOLDER}/${name}`, directory: DIR }).catch(() => {});
    }
  } catch { /* listing isn't essential */ }
}

/** Android 8 to 10 need storage access for the shared Documents folder; newer phones don't. */
async function hasAccess(ask: boolean): Promise<boolean> {
  if (platform !== 'android') return true;
  const p = ask ? await Filesystem.requestPermissions() : await Filesystem.checkPermissions();
  return p.publicStorage === 'granted';
}

let running: Promise<AutoBackupState> | null = null;

/**
 * Save a backup if one is due. `force` saves even when nothing changed (the
 * Back up now button); `ask` may show Android's storage permission prompt,
 * so only pass it from a button press.
 */
export function runAutoBackup(opts: { force?: boolean; ask?: boolean } = {}): Promise<AutoBackupState> {
  if (running) return running;
  running = (async () => {
    const state = await getAutoBackup();
    if (!state.enabled && !opts.force) return state;
    const bundle = await exportAll();
    const { exportedAt: _at, ...data } = bundle;
    void _at;
    if (!data.eats.length && !data.reactions.length && !data.checkins.length) return state;
    const json = JSON.stringify(bundle);
    const hash = fingerprint(JSON.stringify(data));
    const now = new Date();
    if (!opts.force && !shouldBackUp(state, hash, now.getTime())) return state;
    let next: AutoBackupState;
    try {
      if (!(await hasAccess(!!opts.ask))) {
        next = { ...state, needsPermission: true, error: 'Storage access is off' };
      } else {
        let name = backupFileName(now);
        // a same-day file from an earlier install can't be overwritten: use a second name
        try { await write(name, json); } catch { name = backupFileName(now, true); await write(name, json); }
        await prune();
        next = { enabled: state.enabled || !!opts.force, lastAt: now.getTime(), file: `${AUTO_BACKUP_FOLDER}/${name}`, hash };
      }
    } catch (e) {
      next = { ...state, error: e instanceof Error ? e.message : String(e) };
    }
    await setMeta(AUTO_BACKUP_KEY, next);
    return next;
  })().finally(() => { running = null; });
  return running;
}

export async function setAutoBackupEnabled(enabled: boolean) {
  const s = await getAutoBackup();
  await setMeta(AUTO_BACKUP_KEY, { ...s, enabled, error: undefined, needsPermission: undefined });
  if (enabled) await runAutoBackup();
}

let started = false;
/** Check for a due backup now and each time the app goes to the background. */
export function startAutoBackup() {
  if (started) return;
  started = true;
  void runAutoBackup().catch(e => console.error('auto backup failed', e));
  App.addListener('pause', () => { void runAutoBackup().catch(e => console.error('auto backup failed', e)); }).catch(() => {});
}
