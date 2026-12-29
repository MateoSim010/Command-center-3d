import { describe, expect, it } from 'vitest';
import { dueDate, lastOnSet, spokenSummary } from '../src/modules/briefing/daily.js';
import { localParts } from '../src/time.js';

/** Phase 11 · M64: when the daily briefing is due, and what voice says. */
describe('daily briefing timing', () => {
  const ams = { time: '07:30', timeZone: 'Europe/Amsterdam', last: null };

  it('uses the owner’s own clock, summer and winter time', () => {
    // Summer: Amsterdam is UTC+2. Winter: UTC+1.
    expect(localParts(new Date('2030-06-03T05:30:00Z'), 'Europe/Amsterdam')).toEqual({
      date: '2030-06-03',
      time: '07:30',
    });
    expect(localParts(new Date('2030-01-05T06:30:00Z'), 'Europe/Amsterdam')).toEqual({
      date: '2030-01-05',
      time: '07:30',
    });
    expect(localParts(new Date('2030-01-05T23:30:00Z'), 'Asia/Tokyo').date).toBe('2030-01-06');
  });

  it('is due at or after the time, once a day', () => {
    expect(dueDate(new Date('2030-06-03T05:29:00Z'), ams)).toBeNull();
    expect(dueDate(new Date('2030-06-03T05:30:00Z'), ams)).toBe('2030-06-03');
    // The computer was off at 07:30: it comes later that day.
    expect(dueDate(new Date('2030-06-03T15:00:00Z'), ams)).toBe('2030-06-03');
    expect(dueDate(new Date('2030-06-03T15:00:00Z'), { ...ams, last: '2030-06-03' })).toBeNull();
    // The next day again.
    expect(dueDate(new Date('2030-06-04T06:00:00Z'), { ...ams, last: '2030-06-03' })).toBe(
      '2030-06-04',
    );
    expect(dueDate(new Date('2030-06-03T15:00:00Z'), { ...ams, time: null })).toBeNull();
  });

  it('a time set when it has already passed today waits for tomorrow', () => {
    expect(lastOnSet(new Date('2030-06-03T18:00:00Z'), '07:30', 'Europe/Amsterdam')).toBe(
      '2030-06-03',
    );
    expect(lastOnSet(new Date('2030-06-03T04:00:00Z'), '07:30', 'Europe/Amsterdam')).toBeNull();
    expect(lastOnSet(new Date('2030-06-03T04:00:00Z'), null, 'UTC')).toBeNull();
  });

  it('says only the counts that are not zero', () => {
    expect(
      spokenSummary({ completed: 9, failed: 1, waiting: 2, running: 0, queued: 0 }, 'en'),
    ).toBe('Your daily briefing. Since yesterday: 9 done, 1 failed and 2 tasks wait for you.');
    expect(
      spokenSummary({ completed: 0, failed: 0, waiting: 1, running: 1, queued: 0 }, 'nl'),
    ).toBe('Je dagelijkse briefing. Sinds gisteren: 1 taak wacht op jou en 1 bezig.');
    expect(
      spokenSummary({ completed: 0, failed: 0, waiting: 0, running: 0, queued: 0 }, 'en'),
    ).toBe('Your daily briefing: nothing happened since yesterday.');
  });
});
