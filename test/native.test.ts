// Tests for the native app's pure helpers: the alternating-slot durable copy
// (src/lib/storeSlots.ts) and check-in reminder scheduling
// (src/lib/reminderSchedule.ts).
// Run: npx tsx test/native.test.ts
import { chooseSource, makeSlot, parseSlot, pickSlot, slotPath } from '../src/lib/storeSlots';
import { reminderTimes, parseReminder, DEFAULT_REMINDER } from '../src/lib/reminderSchedule';

process.env.TZ = 'America/New_York';

let failures = 0;
const check = (name: string, cond: boolean, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

// ---------- slots ----------
{
  const a = makeSlot('eats', 4, [{ id: 1 }], 1000);
  const b = makeSlot('eats', 5, [{ id: 1 }, { id: 2 }], 2000);
  const pa = parseSlot(JSON.stringify(a), 'eats');
  const pb = parseSlot(JSON.stringify(b), 'eats');
  check('round-trips a slot file', pa?.gen === 4 && pa.rows.length === 1);
  check('rejects another table\'s file', parseSlot(JSON.stringify(a), 'reactions') === null);
  check('rejects a truncated file', parseSlot(JSON.stringify(b).slice(0, 30), 'eats') === null);
  check('rejects missing / empty', parseSlot(null, 'eats') === null && parseSlot('', 'eats') === null);
  check('rejects a file without rows', parseSlot('{"format":"reactrack-store","version":1,"table":"eats","gen":1}', 'eats') === null);

  const r1 = pickSlot(pa, pb);
  check('newer generation wins', r1.best?.gen === 5 && r1.bestSlot === 'b');
  check('next save overwrites the older slot', r1.nextSlot === 'a' && r1.nextGen === 6);

  // a crash mid-write corrupts the slot being written; the other one survives
  const r2 = pickSlot(parseSlot('{"format":"reactrack-st', 'eats'), pb);
  check('survives a torn write', r2.best?.gen === 5 && r2.nextSlot === 'a');

  const r3 = pickSlot(null, null);
  check('empty store starts at slot a, gen 1', r3.best === null && r3.nextSlot === 'a' && r3.nextGen === 1);
  check('slot paths', slotPath('meta', 'b') === 'store/meta.b.json');

  check('restores only into an empty IndexedDB', chooseSource(0, 12) === 'restore');
  check('keeps a non-empty IndexedDB', chooseSource(1, 500) === 'keep');
  check('nothing to restore', chooseSource(0, 0) === 'keep');
}

// ---------- reminders ----------
{
  const on = { enabled: true, hour: 21, minute: 0 };
  const now = new Date(2026, 11, 16, 20, 0); // Dec 16, 8 pm local
  const t = reminderTimes(now, on, new Set(), 30);
  check('30 reminders when nothing is checked in', t.length === 30);
  check('first one is tonight at 9 pm', t[0].getDate() === 16 && t[0].getHours() === 21 && t[0].getMinutes() === 0);

  const late = reminderTimes(new Date(2026, 11, 16, 21, 30), on, new Set(), 30);
  check('a time already past today is skipped', late.length === 29 && late[0].getDate() === 17);

  const done = reminderTimes(now, on, new Set(['2026-12-16', '2026-12-18']), 30);
  check('checked-in days are skipped', done.length === 28 && done[0].getDate() === 17 && done[1].getDate() === 19);

  check('disabled schedules nothing', reminderTimes(now, { ...on, enabled: false }, new Set()).length === 0);

  // DST starts Mar 8, 2026 in New York: wall-clock time must stay 9 pm
  const dst = reminderTimes(new Date(2026, 2, 6, 12, 0), on, new Set(), 5);
  check('keeps 9 pm across a DST change', dst.every(d => d.getHours() === 21), dst.map(d => d.toString().slice(0, 21)).join(' | '));

  check('parses stored settings', JSON.stringify(parseReminder({ enabled: true, hour: 7, minute: 30 })) === JSON.stringify({ enabled: true, hour: 7, minute: 30 }));
  check('bad settings fall back to defaults', JSON.stringify(parseReminder({ enabled: 'yes', hour: 25, minute: -1 })) === JSON.stringify(DEFAULT_REMINDER));
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
