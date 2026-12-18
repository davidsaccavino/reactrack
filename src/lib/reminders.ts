// Daily end-of-day check-in reminder for the native app, as local
// notifications (nothing leaves the device). Tapping one closes any open panel and shows the home screen,
// where the check-in card is.

import { LocalNotifications } from '@capacitor/local-notifications';
import { platform } from './platform';
import {
  REMINDER_BASE_ID, REMINDER_DAYS, reminderTimes, type ReminderSettings,
} from './reminderSchedule';

const CHANNEL = 'checkin';
const ACTIONS = 'checkin-actions';
let channelMade = false;
let actionsMade = false;

/** What the person pressed on a reminder: the reminder itself, or one of its buttons. */
export type ReminderAction = 'open' | 'symptom' | 'meal' | 'checkin';

/** The buttons under each reminder, so a log is one press from the notification. */
async function registerActions() {
  if (actionsMade) return;
  await LocalNotifications.registerActionTypes({
    types: [{
      id: ACTIONS,
      actions: [
        { id: 'symptom', title: 'Log a symptom', foreground: true },
        { id: 'meal', title: 'Log a meal', foreground: true },
        { id: 'checkin', title: 'All logged', foreground: true },
      ],
    }],
  });
  actionsMade = true;
}

export type ReminderPermission = 'granted' | 'denied' | 'prompt';

export async function reminderPermission(): Promise<ReminderPermission> {
  const p = await LocalNotifications.checkPermissions();
  return p.display === 'granted' ? 'granted' : p.display === 'denied' ? 'denied' : 'prompt';
}

/** Ask for notification permission (call from a button press). */
export async function requestReminderPermission(): Promise<ReminderPermission> {
  const p = await LocalNotifications.requestPermissions();
  return p.display === 'granted' ? 'granted' : p.display === 'denied' ? 'denied' : 'prompt';
}

/**
 * Replace the scheduled reminders with the ones the settings and check-ins
 * call for. Never prompts: if permission isn't granted it only cancels.
 */
export async function syncReminders(s: ReminderSettings, checkedIn: ReadonlySet<string>): Promise<number> {
  const ids = Array.from({ length: REMINDER_DAYS }, (_, i) => ({ id: REMINDER_BASE_ID + i }));
  await LocalNotifications.cancel({ notifications: ids });
  if (!s.enabled || (await reminderPermission()) !== 'granted') return 0;
  if (platform === 'android' && !channelMade) {
    await LocalNotifications.createChannel({
      id: CHANNEL, name: 'Daily check-in', description: 'End-of-day reminder to confirm your symptom log',
      importance: 3,
    });
    channelMade = true;
  }
  const times = reminderTimes(new Date(), s, checkedIn);
  if (!times.length) return 0;
  // Buttons are a bonus: if the phone won't take them, the reminder still goes out.
  await registerActions().catch(e => console.error('reminder buttons failed', e));
  await LocalNotifications.schedule({
    notifications: times.map((at, i) => ({
      id: REMINDER_BASE_ID + i,
      title: 'End-of-day check-in',
      body: "Did you log all of today's symptoms? Tap to confirm.",
      channelId: CHANNEL,
      // inexact is fine for a daily nudge, and exact alarms would send the
      // person to a system settings screen on Android 12+
      isExactNotification: false,
      schedule: { at, allowWhileIdle: true },
      extra: { open: 'log' },
      actionTypeId: actionsMade ? ACTIONS : undefined,
    })),
  });
  return times.length;
}

/** The button behind an action id, or the reminder itself for a plain tap. */
export const reminderAction = (actionId: string): ReminderAction =>
  actionId === 'symptom' || actionId === 'meal' || actionId === 'checkin' ? actionId : 'open';

/**
 * Call cb when the person taps a reminder or one of its buttons (also the one
 * that launched the app). `at` is when the reminder was due, so "All logged"
 * pressed after midnight still checks in the day it was about.
 */
export async function onReminderTapped(cb: (action: ReminderAction, at: number) => void): Promise<() => void> {
  const h = await LocalNotifications.addListener('localNotificationActionPerformed', ev => {
    const n = ev.notification;
    if (n.id < REMINDER_BASE_ID || n.id >= REMINDER_BASE_ID + REMINDER_DAYS) return;
    const due = n.schedule?.at ? new Date(n.schedule.at).getTime() : NaN;
    cb(reminderAction(ev.actionId), Number.isFinite(due) ? due : Date.now());
  });
  return () => { h.remove().catch(() => {}); };
}
