import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv.js';

describe('parseCsv (M45)', () => {
  it('reads quotes, doubled quotes, CRLF and semicolons', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n').rows).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
    ]);
    expect(parseCsv('naam;prijs\nmok;4,50').rows).toEqual([
      ['naam', 'prijs'],
      ['mok', '4,50'],
    ]);
    expect(parseCsv('a\n\nb').rows).toEqual([['a'], ['b']]);
  });
  it('keeps at most maxRows rows', () => {
    const r = parseCsv(Array.from({ length: 10 }, (_, i) => `${i}`).join('\n'), 3);
    expect(r.rows).toHaveLength(3);
    expect(r.truncated).toBe(true);
  });
});
