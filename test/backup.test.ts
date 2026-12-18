// Tests for automatic backup rules (src/lib/autoBackupPlan.ts).
// Run: npx tsx test/backup.test.ts
import {
  AUTO_BACKUP_GAP, backupFileName, filesToPrune, fingerprint, lastBackupAt, parseAutoBackup, shouldBackUp,
} from '../src/lib/autoBackupPlan';

process.env.TZ = 'America/New_York';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

{
  check('on by default for the app', parseAutoBackup(undefined, true).enabled === true);
  check('off by default for the web', parseAutoBackup(undefined, false).enabled === false);
  check('keeps a saved choice', parseAutoBackup({ enabled: false }, true).enabled === false);
  const p = parseAutoBackup({ enabled: true, lastAt: 5, file: 'x', hash: 'h', error: 3, needsPermission: 'yes' }, false);
  check('drops bad fields', p.lastAt === 5 && p.file === 'x' && p.error === undefined && p.needsPermission === undefined);

  const a = fingerprint('{"eats":[1]}'), b = fingerprint('{"eats":[2]}');
  check('fingerprint is stable', a === fingerprint('{"eats":[1]}'));
  check('fingerprint changes with the data', a !== b);

  const now = 1_000_000_000_000;
  const s = { enabled: true, lastAt: now - AUTO_BACKUP_GAP - 1, hash: a };
  check('nothing changed: no backup', !shouldBackUp(s, a, now));
  check('changed and due: backup', shouldBackUp(s, b, now));
  check('changed but too soon: wait', !shouldBackUp({ ...s, lastAt: now - 1000 }, b, now));
  check('never backed up: backup', shouldBackUp({ enabled: true }, b, now));
  check('off: no backup', !shouldBackUp({ enabled: false }, b, now));
  check('after a failure: try again', shouldBackUp({ ...s, lastAt: now - 1000, error: 'disk full' }, a, now));

  const d = new Date(2026, 11, 8, 9, 5, 7);
  check('one file per day', backupFileName(d) === 'reactrack-backup-2026-12-08.json', backupFileName(d));
  check('second name for the same day', backupFileName(d, true) === 'reactrack-backup-2026-12-08-090507.json', backupFileName(d, true));

  const names = [
    'reactrack-backup-2026-12-01.json', 'reactrack-backup-2026-12-02.json', 'reactrack-backup-2026-12-03.json',
    'reactrack-backup-2026-12-04.json', 'reactrack-backup-2026-12-05.json', 'reactrack-backup-2026-12-06.json',
    'reactrack-backup-2026-12-07.json', 'reactrack-backup-2026-12-08.json', 'reactrack-backup-2026-12-08-090507.json',
    'my-notes.json', 'reactrack-export-2026-11-01.json',
  ];
  const gone = filesToPrune(names, 7);
  check('prunes only the oldest backups', JSON.stringify(gone) === JSON.stringify([
    'reactrack-backup-2026-12-01.json', 'reactrack-backup-2026-12-02.json']), gone.join(', '));
  check('never touches other files', !gone.some(n => !n.startsWith('reactrack-backup-')));
  check('nothing to prune under the limit', filesToPrune(names.slice(0, 3), 7).length === 0);

  check('newest of export and auto backup', lastBackupAt(10, { enabled: true, lastAt: 20 }) === 20 && lastBackupAt(30, { enabled: true, lastAt: 20 }) === 30);
  check('no backups at all', lastBackupAt(undefined, { enabled: true }) === undefined);
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
