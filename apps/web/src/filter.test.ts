import { describe, expect, it } from 'vitest';
import { matchesFilter } from './filter.js';

describe('matchesFilter', () => {
  it('ignores capitals and the order of the words', () => {
    expect(matchesFilter('LAUNCH website', 'Website launch checklist')).toBe(true);
    expect(matchesFilter('launch', 'Podcast')).toBe(false);
  });
  it('looks in every text, and shows everything without a query', () => {
    expect(matchesFilter('solar', 'Home', 'Solar panels')).toBe(true);
    expect(matchesFilter('  ', 'Home')).toBe(true);
  });
});
