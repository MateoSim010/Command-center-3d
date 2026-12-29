import { describe, expect, it } from 'vitest';
import { lineDiff } from './lineDiff.js';

const kinds = (before: string, after: string) =>
  lineDiff(before, after)?.map((l) => `${l.kind[0]}${l.text}`);

describe('lineDiff', () => {
  it('marks added, removed and unchanged lines', () => {
    expect(kinds('a\nb\nc', 'a\nB\nc\nd')).toEqual(['sa', 'rb', 'aB', 'sc', 'ad']);
    expect(kinds('a\nb', 'a\nb')).toEqual(['sa', 'sb']);
    expect(kinds('', 'x')).toEqual(['r', 'ax']);
  });

  it('keeps moved blocks readable', () => {
    expect(kinds('one\ntwo\nthree', 'two\nthree\none')).toEqual(['rone', 'stwo', 'sthree', 'aone']);
  });

  it('gives up on texts too large to compare', () => {
    const big = (p: string) => Array.from({ length: 3000 }, (_, i) => `${p}${i}`).join('\n');
    expect(lineDiff(big('a'), big('b'))).toBeNull();
  });
});
