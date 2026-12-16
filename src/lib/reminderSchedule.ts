// Pure scheduling for the end-of-day check-in reminder (see reminders.ts).

export interface ReminderSettings { enabled: boolean; hour: number; minute: number }
export const DEFAULT_REMINDER: ReminderSettings = { enabled: false, hour: 21, minute: 0 };

/** Notification ids used for reminders: one per upcoming day. */
export const REMINDER_BASE_ID = 7000;
export const REMINDER_DAYS = 30;

const localDayKey = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * The times to remind at over the next `days` days (local time), skipping
 * times already past (with a minute of slack) and days already checked in.
 * One-off notifications instead of a repeating one, so a day you've already
 * checked in doesn't ping you. Reopening the app tops the list back up.
 */
export function reminderTimes(
  now: Date, s: ReminderSettings, checkedIn: ReadonlySet<string>, days = REMINDER_DAYS,
): Date[] {
  if (!s.enabled) return [];
  const out: Date[] = [];
  for (let i = 0; i < days; i++) {
    // constructing from parts keeps the wall-clock time right across DST changes
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, s.hour, s.minute, 0, 0);
    if (at.getTime() <= now.getTime() + 60_000) continue;
    if (checkedIn.has(localDayKey(at))) continue;
    out.push(at);
  }
  return out;
}

export function parseReminder(raw: unknown): ReminderSettings {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_REMINDER;
  const r = raw as Partial<ReminderSettings>;
  const ok = (n: unknown, max: number) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= max;
  return {
    enabled: r.enabled === true,
    hour: ok(r.hour, 23) ? r.hour! : DEFAULT_REMINDER.hour,
    minute: ok(r.minute, 59) ? r.minute! : DEFAULT_REMINDER.minute,
  };
}
