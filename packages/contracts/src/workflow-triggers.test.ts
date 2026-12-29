import { describe, expect, it } from 'vitest';
import {
  createWorkflowTriggerRequestSchema,
  nextCronTime,
  parseCron,
  retryDelayMs,
} from './workflow-triggers.js';

// Local time, like the scheduler: the tests hold in any time zone.
const at = (y: number, mo: number, d: number, h: number, mi: number) =>
  new Date(y, mo - 1, d, h, mi);

describe('cron', () => {
  it('finds the next matching minute', () => {
    expect(nextCronTime('*/15 * * * *', at(2026, 12, 11, 9, 7))).toEqual(at(2026, 12, 11, 9, 15));
    expect(nextCronTime('*/15 * * * *', at(2026, 12, 11, 9, 15))).toEqual(at(2026, 12, 11, 9, 30));
    expect(nextCronTime('0 9 * * *', at(2026, 12, 11, 9, 0))).toEqual(at(2026, 12, 12, 9, 0));
    expect(nextCronTime('30 8 1 * *', at(2026, 12, 11, 9, 0))).toEqual(at(2027, 1, 1, 8, 30));
  });

  it('handles weekdays, ranges and lists', () => {
    // 2026-12-11 is a Friday; weekdays only means Monday next.
    expect(nextCronTime('0 9 * * 1-5', at(2026, 12, 11, 10, 0))).toEqual(at(2026, 12, 14, 9, 0));
    expect(nextCronTime('0 9 * * 7', at(2026, 12, 11, 10, 0))).toEqual(at(2026, 12, 13, 9, 0));
    expect(nextCronTime('5,35 * * * *', at(2026, 12, 11, 10, 6))).toEqual(at(2026, 12, 11, 10, 35));
    // Both day fields restricted: either matches (the 13th, or a Monday).
    expect(nextCronTime('0 0 13 * 1', at(2026, 12, 11, 10, 0))).toEqual(at(2026, 12, 13, 0, 0));
  });

  it('returns null when a date never comes', () => {
    expect(nextCronTime('0 0 31 2 *', at(2026, 1, 1, 0, 0))).toBeNull();
  });

  it('rejects invalid expressions with a readable reason', () => {
    expect(() => parseCron('* * * *')).toThrow(/five fields/);
    expect(() => parseCron('60 * * * *')).toThrow(/minute/);
    expect(() => parseCron('* * * * mon')).toThrow(/day of week/);
    expect(() => parseCron('*/0 * * * *')).toThrow(/minute/);
    const bad = createWorkflowTriggerRequestSchema.safeParse({
      kind: 'schedule',
      file: 'a.ts',
      cron: 'often',
    });
    expect(bad.success).toBe(false);
  });
});

describe('retries', () => {
  it('doubles the delay for each further attempt', () => {
    expect(retryDelayMs(60, 2)).toBe(60_000);
    expect(retryDelayMs(60, 3)).toBe(120_000);
    expect(retryDelayMs(60, 4)).toBe(240_000);
  });
});
