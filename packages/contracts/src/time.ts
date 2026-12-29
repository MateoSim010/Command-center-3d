import { z } from 'zod';

/** A time of day such as "07:30". */
export const clockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');

const validTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** An IANA time zone such as Europe/Amsterdam. */
export const timeZoneSchema = z.string().min(1).max(64).refine(validTimeZone, 'unknown time zone');
