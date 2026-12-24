// Confirming a day's symptom log (the end-of-day check-in), shared by the
// check-in card and the "All logged" button on the reminder notification.

import { db, noteUserWrite } from '../db';
import { localDay } from './vizData';
import type { OtherCause } from '../types';

/**
 * Mark `day` as fully logged, and return a function that takes it back. A day
 * with no symptoms logged is recorded as a day without symptoms.
 */
export async function checkInDay(day: string, causes?: OtherCause[], allFood?: boolean): Promise<() => Promise<void>> {
  const before = await db.checkins.get(day);
  const reactions = await db.reactions.toArray();
  const nOnDay = reactions.filter(r => localDay(r.timestamp) === day).length;
  // other causes picked now, or kept from an earlier check-in of the same day
  const keep = causes?.length ? causes : before?.causes;
  // "I logged everything I ate": ticked now, or kept from an earlier check-in
  const food = allFood ?? before?.allFood;
  await db.checkins.put({
    day, status: nOnDay > 0 ? 'some' : 'none', at: Date.now(),
    ...(keep?.length ? { causes: keep } : {}), ...(food ? { allFood: true } : {}),
  });
  await noteUserWrite();
  return async () => {
    if (before) await db.checkins.put(before); else await db.checkins.delete(day);
    await noteUserWrite();
  };
}

/** Undo for a row the person just added: delete it again. */
export function undoAdd(table: 'eats' | 'reactions' | 'bowels', id: number | undefined) {
  return async () => {
    if (id == null) return;
    await db.table(table).delete(id);
    await noteUserWrite();
  };
}
