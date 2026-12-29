import type { QuietHours } from '@acc/contracts';
import { localParts } from '../../time.js';

/** Whether a local time ("23:15") is in the quiet hours, which may run past midnight. */
export function chosenInQuiet(time: string, quiet: Pick<QuietHours, 'from' | 'until'>): boolean {
  const { from, until } = quiet;
  if (!from) return false;
  return from < until ? time >= from && time < until : time >= from || time < until;
}

/** Whether it is quiet for the owner at a moment, on their own clock. */
export function inQuietHours(at: Date, quiet: QuietHours): boolean {
  return quiet.from !== null && chosenInQuiet(localParts(at, quiet.timeZone).time, quiet);
}
