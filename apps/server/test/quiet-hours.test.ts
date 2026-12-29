import { describe, expect, it } from 'vitest';
import { chosenInQuiet, inQuietHours } from '../src/modules/notifications/quiet.js';

/** Phase 11 · M65: when it is quiet, on the owner's own clock. */
describe('quiet hours', () => {
  const night = { from: '22:00', until: '07:00', timeZone: 'Europe/Amsterdam' };

  it('may run past midnight; the end is no longer quiet', () => {
    expect(
      ['21:59', '22:00', '00:00', '06:59', '07:00'].map((t) => chosenInQuiet(t, night)),
    ).toEqual([false, true, true, true, false]);
    const nap = { from: '13:00', until: '14:00' };
    expect(['12:59', '13:00', '14:00'].map((t) => chosenInQuiet(t, nap))).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('follows the owner’s time zone, summer and winter time', () => {
    // 05:30 UTC is 07:30 in summer and 06:30 in winter.
    expect(inQuietHours(new Date('2030-06-03T05:30:00Z'), night)).toBe(false);
    expect(inQuietHours(new Date('2030-01-05T05:30:00Z'), night)).toBe(true);
  });

  it('is never quiet while it is off', () => {
    expect(inQuietHours(new Date('2030-01-05T01:00:00Z'), { ...night, from: null })).toBe(false);
  });
});
