/**
 * Table summaries for the Data analyst (Phase 10 · M55). Models are poor at adding up hundreds of
 * numbers, so the tool counts: rows, empty cells, numbers (sum, mean, min, max), the most common
 * values, and totals per group. Plain CSV or TSV, as most exports are; nothing is evaluated.
 */

/** Rows read at most; the summary says when a table was longer. */
export const MAX_TABLE_ROWS = 50_000;
const MAX_GROUPS = 30;
const TOP_VALUES = 5;

/** Splits CSV text into rows of cells: quoted cells may hold the separator, quotes and newlines. */
export function parseTable(text: string): string[][] {
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'));
  const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length] as const);
  const sep = counts.sort((a, b) => b[1] - a[1])[0]?.[0] ?? ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((v) => v.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length > MAX_TABLE_ROWS) break;
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v.trim() !== '')) rows.push(row);
  return rows;
}

/** A number in "1234.5", "1,234.50", "1.234,50", "€ 12" or "45%" style; null when it is not one. */
export function toNumber(raw: string): number | null {
  let v = raw.trim().replace(/^[€$£]\s*|\s*[€$£%]$/g, '');
  if (!v || !/^-?[\d.,\s]+$/.test(v)) return null;
  v = v.replace(/\s/g, '');
  const lastComma = v.lastIndexOf(',');
  const lastDot = v.lastIndexOf('.');
  if (lastComma > lastDot) {
    // "1.234,5" or "12,5": the comma is the decimal mark.
    v = v.replace(/\./g, '').replace(',', '.');
  } else v = v.replace(/,/g, '');
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const round = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => round(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

export interface TableQuery {
  /** Totals per value of this column. */
  groupBy?: string | undefined;
  /** The numeric columns to add up per group (default: every numeric column). */
  sum?: string[] | undefined;
}

/** The summary as text for the model; numbers are counted, never estimated. */
export function summarizeTable(text: string, query: TableQuery = {}): string {
  const rows = parseTable(text);
  const [header, ...data] = rows;
  if (!header || data.length === 0) return 'The table has no rows below its header.';
  const cut = data.length > MAX_TABLE_ROWS;
  const body = data.slice(0, MAX_TABLE_ROWS);
  const names = header.map((h, i) => h.trim() || `column ${i + 1}`);
  const find = (name: string) => {
    const i = names.findIndex((n) => n.toLowerCase() === name.trim().toLowerCase());
    if (i < 0) throw new Error(`No column "${name}". Columns: ${names.join(', ')}`);
    return i;
  };

  const lines = [
    `${body.length} rows${cut ? ` (the first ${MAX_TABLE_ROWS}; the file has more)` : ''}, ${names.length} columns.`,
    '',
  ];
  const numeric: number[] = [];
  names.forEach((name, i) => {
    const values = body.map((r) => (r[i] ?? '').trim());
    const filled = values.filter((v) => v !== '');
    const nums = filled.map(toNumber).filter((n) => n !== null);
    const empty = values.length - filled.length;
    if (filled.length > 0 && nums.length === filled.length) {
      numeric.push(i);
      const sum = nums.reduce((a, b) => a + b, 0);
      lines.push(
        `- ${name} (number): sum ${fmt(sum)}, mean ${fmt(sum / nums.length)}, min ${fmt(Math.min(...nums))}, max ${fmt(Math.max(...nums))}${empty ? `, ${empty} empty` : ''}`,
      );
    } else {
      const counts = new Map<string, number>();
      for (const v of filled) counts.set(v, (counts.get(v) ?? 0) + 1);
      const top = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, TOP_VALUES)
        .map(([v, n]) => `"${v.slice(0, 40)}" ×${n}`);
      lines.push(
        `- ${name} (text): ${counts.size} different values${empty ? `, ${empty} empty` : ''}; most common: ${top.join(', ') || '—'}`,
      );
    }
  });

  if (query.groupBy) {
    const g = find(query.groupBy);
    const sums = query.sum?.length ? query.sum.map(find) : numeric.filter((i) => i !== g);
    const groups = new Map<string, { rows: number; totals: number[] }>();
    for (const r of body) {
      const key = (r[g] ?? '').trim() || '(empty)';
      const entry = groups.get(key) ?? { rows: 0, totals: sums.map(() => 0) };
      entry.rows++;
      sums.forEach((col, k) => {
        entry.totals[k] = (entry.totals[k] ?? 0) + (toNumber(r[col] ?? '') ?? 0);
      });
      groups.set(key, entry);
    }
    const sorted = [...groups.entries()].sort((a, b) => b[1].rows - a[1].rows);
    lines.push(
      '',
      `Per ${names[g]} (${groups.size} groups${groups.size > MAX_GROUPS ? `, the ${MAX_GROUPS} largest shown` : ''}):`,
    );
    for (const [key, entry] of sorted.slice(0, MAX_GROUPS)) {
      const totals = sums.map((col, k) => `${names[col]} ${fmt(entry.totals[k] ?? 0)}`);
      lines.push(`- ${key}: ${entry.rows} rows${totals.length ? `; ${totals.join(', ')}` : ''}`);
    }
  }
  return lines.join('\n');
}
