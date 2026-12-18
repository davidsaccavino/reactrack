// Pure rules for automatic backups (see autoBackup.ts), kept apart so they can
// be tested without a phone.

export const AUTO_BACKUP_KEY = 'autoBackup';
/** Back up at most this often, and only when something changed. */
export const AUTO_BACKUP_GAP = 6 * 3600_000;
/** How many backup files to keep. */
export const AUTO_BACKUP_KEEP = 7;
export const AUTO_BACKUP_FOLDER = 'ReacTrack';

export interface AutoBackupState {
  enabled: boolean;
  lastAt?: number;   // when the last backup was written
  file?: string;     // where it went, relative to the Documents folder
  hash?: string;     // fingerprint of the data it held
  error?: string;    // why the last try failed, if it did
  needsPermission?: boolean; // Android 8 to 10 only: storage access was refused
}

export function parseAutoBackup(raw: unknown, defaultOn: boolean): AutoBackupState {
  if (typeof raw !== 'object' || raw === null) return { enabled: defaultOn };
  const r = raw as Partial<AutoBackupState>;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const str = (x: unknown) => (typeof x === 'string' && x ? x : undefined);
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : defaultOn,
    lastAt: num(r.lastAt), file: str(r.file), hash: str(r.hash), error: str(r.error),
    needsPermission: r.needsPermission === true || undefined,
  };
}

/** A short fingerprint of the data (FNV-1a), to skip backups when nothing changed. */
export function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}-${text.length}`;
}

export function shouldBackUp(s: AutoBackupState, hash: string, now: number): boolean {
  if (!s.enabled) return false;
  if (s.hash === hash && !s.error) return false;
  return s.lastAt === undefined || now - s.lastAt >= AUTO_BACKUP_GAP || !!s.error;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** One file per day, named so the newest sorts last; `again` makes a second name for the same day. */
export function backupFileName(d: Date, again = false): string {
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return again
    ? `reactrack-backup-${day}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.json`
    : `reactrack-backup-${day}.json`;
}

const BACKUP_NAME = /^reactrack-backup-\d{4}-\d{2}-\d{2}(-\d{6})?\.json$/;

/** Backup files beyond the newest `keep`, oldest first. Other files are never touched. */
export function filesToPrune(names: string[], keep = AUTO_BACKUP_KEEP): string[] {
  const ours = names.filter(n => BACKUP_NAME.test(n)).sort();
  return ours.slice(0, Math.max(0, ours.length - keep));
}

/** The newest of a manual export and an automatic backup. */
export function lastBackupAt(lastExportAt: number | undefined, auto: AutoBackupState): number | undefined {
  const xs = [lastExportAt, auto.lastAt].filter((x): x is number => x !== undefined);
  return xs.length ? Math.max(...xs) : undefined;
}
