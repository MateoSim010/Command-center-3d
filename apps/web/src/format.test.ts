import { describe, expect, it } from 'vitest';
import { formatUsd, relativeTime } from './format.js';

describe('formatUsd', () => {
  it('shows cents normally and more precision for tiny amounts', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(12.345)).toBe('$12.35');
    expect(formatUsd(0.00042)).toBe('$0.0004');
    expect(formatUsd(0.000012)).toBe('<$0.0001');
  });
});

describe('relativeTime', () => {
  const now = new Date('2026-12-09T12:00:00Z');
  it('says now for under a minute, in the given language', () => {
    expect(relativeTime('2026-12-09T11:59:30Z', now, 'en')).toBe('now');
    expect(relativeTime('2026-12-09T11:59:30Z', now, 'nl')).toBe('nu');
  });
  it('uses the largest fitting unit', () => {
    expect(relativeTime('2026-12-09T11:55:00Z', now)).toMatch(/5 minutes ago/);
    expect(relativeTime('2026-12-09T09:00:00Z', now)).toMatch(/3 hours ago/);
    expect(relativeTime('2026-12-08T12:00:00Z', now)).toMatch(/yesterday|1 day ago/);
  });

  it('can always use a number, for text after a word such as "next"', () => {
    expect(relativeTime('2026-12-18T12:00:00Z', now, 'en')).toBe('next week');
    expect(relativeTime('2026-12-18T12:00:00Z', now, 'en', 'always')).toBe('in 1 week');
  });
});
