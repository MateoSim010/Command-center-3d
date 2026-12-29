import { describe, expect, it } from 'vitest';
import { parseCsv, toCsv } from './csv.js';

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

describe('toCsv', () => {
  it('writes what parseCsv reads back', () => {
    const rows = [
      ['Time', 'Details'],
      ['today', 'a, b; "c"\nnext line'],
    ];
    expect(parseCsv(toCsv(rows)).rows).toEqual(rows);
  });
  it('does not let a spreadsheet run a value as a formula', () => {
    expect(toCsv([['=1+1', '+1', '-1', '@SUM(A1)', ' =1', 'a=b']])).toBe(
      "'=1+1,'+1,'-1,'@SUM(A1),' =1,a=b\r\n",
    );
  });
});
