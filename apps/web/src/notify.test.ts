import { describe, expect, it } from 'vitest';
import { inboxNews } from './notify.js';

describe('inbox alerts (M58)', () => {
  const n = (id: string, alert = true, read = false, held = false) => ({ id, alert, read, held });
  it('nothing is news on the first look', () => {
    expect(inboxNews(null, [n('a')])).toEqual([]);
  });
  it('only new, unread alerts are news', () => {
    const seen = new Set(['a']);
    expect(inboxNews(seen, [n('a'), n('b'), n('c', false), n('d', true, true)])).toEqual(['b']);
  });
  it('a held alert is news only once it is let go (M65)', () => {
    expect(inboxNews(new Set(), [n('a', true, false, true)])).toEqual([]);
    expect(inboxNews(new Set(), [n('a')])).toEqual(['a']);
  });
});
