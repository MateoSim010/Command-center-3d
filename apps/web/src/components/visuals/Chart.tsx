import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import { useT, usePreferences } from '../../i18n/index.js';
import type { ChartSpec } from './specs.js';

/**
 * Bar and line charts drawn as SVG (M43). Follows the data-viz rules: thin marks, 4px rounded
 * data-ends, 2px lines, recessive hairline grid, a legend for two or more series, values only
 * where they help, a tooltip on hover and keyboard focus, and a table view with every value.
 * Series colours are fixed slots validated for colour blindness in both themes; text always uses
 * the text colours, never a series colour.
 */

const series = (i: number) => `var(--acc-series-${(i % 6) + 1})`;

export function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) {
    if (min === 0) return [0, 1];
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? 10 * mag;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 0.5 && ticks.length < 12; v += step) {
    ticks.push(Math.round(v / step) * step || 0);
  }
  if (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + step);
  return ticks;
}

function useFormat(unit: string | undefined) {
  const { language } = usePreferences();
  const full = new Intl.NumberFormat(language, { maximumFractionDigits: 2 });
  const compact = new Intl.NumberFormat(language, {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  return (v: number, short = false) => {
    const n = short && Math.abs(v) >= 10_000 ? compact.format(v) : full.format(v);
    if (!unit) return n;
    return /^[€$£¥]$/.test(unit) ? `${unit}${n}` : `${n} ${unit}`;
  };
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(240, Math.floor(entry.contentRect.width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

interface Tip {
  x: number;
  y: number;
  title: string;
  rows: { name: string; value: number | null; color: string }[];
}

function Tooltip({ tip, format }: { tip: Tip; format: (v: number) => string }) {
  const t = useT();
  return (
    <div
      role="status"
      className="pointer-events-none absolute z-10 min-w-28 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs shadow-lg"
      style={{ left: tip.x, top: tip.y, transform: 'translate(-50%, calc(-100% - 8px))' }}
      data-testid="chart-tooltip"
    >
      <p className="text-faint">{tip.title}</p>
      {tip.rows.map((r) => (
        <p key={r.name} className="flex items-center gap-1.5 whitespace-nowrap">
          <span
            className="inline-block h-0.5 w-3 rounded"
            style={{ background: r.color }}
            aria-hidden
          />
          <strong className="font-semibold text-fg">
            {r.value === null ? t('visual.noValue') : format(r.value)}
          </strong>
          <span className="text-muted">{r.name}</span>
        </p>
      ))}
    </div>
  );
}

function Legend({ spec, line }: { spec: ChartSpec; line: boolean }) {
  if (spec.series.length < 2) return null;
  return (
    <ul className="mb-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-hidden>
      {spec.series.map((s, i) => (
        <li key={s.name} className="flex items-center gap-1.5">
          <span
            className={
              line ? 'inline-block h-0.5 w-3.5 rounded' : 'inline-block size-2.5 rounded-sm'
            }
            style={{ background: series(i) }}
          />
          {s.name}
        </li>
      ))}
    </ul>
  );
}

/** A bar whose far end is rounded (4px) and whose baseline end stays square. */
function barPath(x0: number, x1: number, y: number, h: number) {
  const left = Math.min(x0, x1);
  const w = Math.abs(x1 - x0);
  const r = Math.min(4, w, h / 2);
  if (w < 0.5) return '';
  const toRight = x1 >= x0;
  if (toRight) {
    return `M${left},${y} H${left + w - r} Q${left + w},${y} ${left + w},${y + r} V${y + h - r} Q${left + w},${y + h} ${left + w - r},${y + h} H${left} Z`;
  }
  return `M${left + w},${y} H${left + r} Q${left},${y} ${left},${y + r} V${y + h - r} Q${left},${y + h} ${left + r},${y + h} H${left + w} Z`;
}

function BarChart({ spec, width }: { spec: ChartSpec; width: number }) {
  const format = useFormat(spec.unit);
  const [tip, setTip] = useState<Tip | null>(null);
  const n = spec.series.length;
  const thick = n === 1 ? 16 : Math.max(8, Math.min(14, 28 / n + 4));
  const gap = 2;
  const bandPad = 10;
  const band = n * thick + (n - 1) * gap + bandPad * 2;
  const longest = Math.max(...spec.x.map((x) => x.length));
  const labelW = Math.min(Math.round(width * 0.38), Math.max(48, longest * 6.6 + 8));
  const values = spec.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const ticks = niceTicks(lo, hi);
  const d0 = ticks[0]!;
  const d1 = ticks[ticks.length - 1]!;
  const valueRoom = 56;
  const plotX = labelW + 8;
  const plotW = Math.max(60, width - plotX - valueRoom);
  const sx = (v: number) => plotX + ((v - d0) / (d1 - d0 || 1)) * plotW;
  const top = 18;
  const height = top + spec.x.length * band + 4;
  const zero = sx(0);
  const label = (s: string) =>
    s.length * 6.6 > labelW ? `${s.slice(0, Math.floor(labelW / 6.6) - 1)}…` : s;

  const show = (i: number, el: SVGElement) => {
    const box = el.getBoundingClientRect();
    const frame = el.closest('[data-chart-frame]')!.getBoundingClientRect();
    setTip({
      x: Math.min(frame.width - 60, Math.max(60, box.left - frame.left + box.width / 2)),
      y: box.top - frame.top + 6,
      title: spec.x[i]!,
      rows: spec.series.map((s, j) => ({
        name: s.name,
        value: s.values[i] ?? null,
        color: series(j),
      })),
    });
  };

  return (
    <div className="relative" data-chart-frame>
      <svg width={width} height={height} role="img" aria-label={spec.title ?? ''} className="block">
        {ticks.map((v) => (
          <g key={v}>
            <line
              x1={sx(v)}
              x2={sx(v)}
              y1={top - 4}
              y2={height - 4}
              strokeWidth={1}
              className="stroke-line"
            />
            <text x={sx(v)} y={10} textAnchor="middle" className="fill-faint text-[10px]">
              {format(v, true)}
            </text>
          </g>
        ))}
        {spec.x.map((cat, i) => {
          const y0 = top + i * band;
          return (
            <g key={i}>
              <text
                x={labelW}
                y={y0 + band / 2}
                textAnchor="end"
                dominantBaseline="central"
                className="fill-muted text-[12px]"
              >
                {label(cat)}
                <title>{cat}</title>
              </text>
              {spec.series.map((s, j) => {
                const v = s.values[i];
                if (v === null || v === undefined) return null;
                const y = y0 + bandPad + j * (thick + gap);
                return (
                  <path
                    key={j}
                    d={barPath(zero, sx(v), y, thick)}
                    style={{ fill: series(j) }}
                    data-bar={`${s.name}:${cat}`}
                  />
                );
              })}
              {n === 1 && spec.series[0]!.values[i] !== null && (
                <text
                  x={sx(spec.series[0]!.values[i]!) + (spec.series[0]!.values[i]! < 0 ? -6 : 6)}
                  y={y0 + band / 2}
                  textAnchor={spec.series[0]!.values[i]! < 0 ? 'end' : 'start'}
                  dominantBaseline="central"
                  className="fill-fg text-[11px]"
                >
                  {format(spec.series[0]!.values[i]!, true)}
                </text>
              )}
              {/* The hit target: the whole row, bigger than the bars. */}
              <rect
                x={0}
                y={y0}
                width={width}
                height={band}
                fill="transparent"
                tabIndex={0}
                aria-label={`${cat}: ${spec.series
                  .map((s) => `${s.name} ${s.values[i] === null ? '-' : format(s.values[i]!)}`)
                  .join(', ')}`}
                className="outline-none focus:fill-[color-mix(in_srgb,var(--acc-accent)_8%,transparent)] hover:fill-[color-mix(in_srgb,var(--acc-text)_4%,transparent)]"
                onPointerEnter={(e) => show(i, e.currentTarget)}
                onFocus={(e) => show(i, e.currentTarget)}
                onPointerLeave={() => setTip(null)}
                onBlur={() => setTip(null)}
              />
            </g>
          );
        })}
        <line
          x1={zero}
          x2={zero}
          y1={top - 4}
          y2={height - 4}
          strokeWidth={1}
          className="stroke-muted"
        />
      </svg>
      {tip && <Tooltip tip={tip} format={(v) => format(v)} />}
    </div>
  );
}

function LineChart({ spec, width }: { spec: ChartSpec; width: number }) {
  const t = useT();
  const format = useFormat(spec.unit);
  const [at, setAt] = useState<number | null>(null);
  const values = spec.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const ticks = niceTicks(lo >= 0 && lo < hi * 0.5 ? 0 : lo, hi);
  const d0 = ticks[0]!;
  const d1 = ticks[ticks.length - 1]!;
  const yAxisW = Math.max(28, Math.max(...ticks.map((v) => format(v, true).length)) * 6 + 8);
  const endRoom = spec.series.length <= 4 ? 64 : 12;
  const height = 220;
  const top = 10;
  const bottom = 26;
  const plotW = Math.max(80, width - yAxisW - endRoom);
  const sx = (i: number) =>
    yAxisW + (spec.x.length === 1 ? plotW / 2 : (i / (spec.x.length - 1)) * plotW);
  const sy = (v: number) => top + (1 - (v - d0) / (d1 - d0 || 1)) * (height - top - bottom);
  // At most about one x label per 64px, always the first and the last.
  const every = Math.max(1, Math.ceil((spec.x.length * 64) / plotW));
  const xLabels: number[] = [];
  for (let i = 0; i < spec.x.length; i += every) xLabels.push(i);
  const lastX = spec.x.length - 1;
  if (xLabels[xLabels.length - 1] !== lastX) {
    if (lastX - xLabels[xLabels.length - 1]! < every / 2 && xLabels.length > 1) xLabels.pop();
    xLabels.push(lastX);
  }
  const pathOf = (vals: (number | null)[]) => {
    let d = '';
    let pen = false;
    vals.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };
  const nearest = (clientX: number, el: SVGSVGElement) => {
    const box = el.getBoundingClientRect();
    const x = clientX - box.left;
    let best = 0;
    for (let i = 1; i < spec.x.length; i++)
      if (Math.abs(sx(i) - x) < Math.abs(sx(best) - x)) best = i;
    return best;
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const cur = at ?? (e.key === 'ArrowRight' ? -1 : spec.x.length);
    setAt(Math.max(0, Math.min(spec.x.length - 1, cur + (e.key === 'ArrowRight' ? 1 : -1))));
  };
  // End labels for up to four series, skipped where they would touch the one above.
  const ends = spec.series
    .map((s, j) => {
      const last = [...s.values].reverse().findIndex((v) => v !== null);
      const i = last === -1 ? -1 : s.values.length - 1 - last;
      return i === -1 ? null : { j, i, v: s.values[i]!, y: sy(s.values[i]!) };
    })
    .filter((e): e is { j: number; i: number; v: number; y: number } => e !== null)
    .sort((a, b) => a.y - b.y);
  const shownEnds: typeof ends = [];
  for (const e of ends)
    if (!shownEnds.length || e.y - shownEnds[shownEnds.length - 1]!.y >= 13) shownEnds.push(e);

  return (
    <div className="relative" data-chart-frame>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`${spec.title ?? t('visual.chart')}. ${t('visual.keys')}`}
        tabIndex={0}
        className="block outline-none focus-visible:ring-2 focus-visible:ring-accent/50 rounded"
        onPointerMove={(e: PointerEvent<SVGSVGElement>) =>
          setAt(nearest(e.clientX, e.currentTarget))
        }
        onPointerLeave={() => setAt(null)}
        onKeyDown={onKey}
        onBlur={() => setAt(null)}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line
              x1={yAxisW}
              x2={yAxisW + plotW}
              y1={sy(v)}
              y2={sy(v)}
              strokeWidth={1}
              className="stroke-line"
            />
            <text
              x={yAxisW - 6}
              y={sy(v)}
              textAnchor="end"
              dominantBaseline="central"
              className="fill-faint text-[10px]"
            >
              {format(v, true)}
            </text>
          </g>
        ))}
        {xLabels.map((i) => (
          <text
            key={i}
            x={sx(i)}
            y={height - 8}
            textAnchor="middle"
            className="fill-faint text-[10px]"
          >
            {spec.x[i]!.length > 10 ? `${spec.x[i]!.slice(0, 9)}…` : spec.x[i]}
          </text>
        ))}
        {at !== null && (
          <line
            x1={sx(at)}
            x2={sx(at)}
            y1={top}
            y2={height - bottom}
            strokeWidth={1}
            className="stroke-muted"
          />
        )}
        {spec.series.map((s, j) => (
          <path
            key={s.name}
            d={pathOf(s.values)}
            fill="none"
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
            style={{ stroke: series(j) }}
            data-line={s.name}
          />
        ))}
        {/* A value with no neighbour has no line: it shows as a small dot. */}
        {spec.series.map((s, j) =>
          s.values.map((v, i) =>
            v !== null &&
            (s.values[i - 1] ?? null) === null &&
            (s.values[i + 1] ?? null) === null ? (
              <circle
                key={`${s.name}-${i}`}
                cx={sx(i)}
                cy={sy(v)}
                r={3}
                style={{ fill: series(j) }}
              />
            ) : null,
          ),
        )}
        {spec.series.map((s, j) => {
          const i = at ?? ends.find((e) => e.j === j)?.i;
          const v = i === undefined ? null : s.values[i];
          if (i === undefined || v === null || v === undefined) return null;
          return (
            <circle
              key={s.name}
              cx={sx(i)}
              cy={sy(v)}
              r={4}
              strokeWidth={2}
              className="stroke-bg"
              style={{ fill: series(j) }}
            />
          );
        })}
        {spec.series.length <= 4 &&
          shownEnds.map((e) => (
            <text
              key={e.j}
              x={sx(e.i) + 8}
              y={e.y}
              dominantBaseline="central"
              className="fill-fg text-[11px]"
            >
              {format(e.v, true)}
            </text>
          ))}
      </svg>
      {at !== null && (
        <Tooltip
          tip={{
            x: Math.min(width - 60, Math.max(60, sx(at))),
            y: top + 4,
            title: spec.x[at]!,
            rows: spec.series.map((s, j) => ({
              name: s.name,
              value: s.values[at] ?? null,
              color: series(j),
            })),
          }}
          format={(v) => format(v)}
        />
      )}
    </div>
  );
}

function DataTable({ spec }: { spec: ChartSpec }) {
  const format = useFormat(spec.unit);
  return (
    <div
      className="max-w-full overflow-x-auto rounded-lg border border-line"
      data-testid="chart-table"
    >
      <table className="w-full border-collapse text-sm">
        <thead className="bg-raised">
          <tr>
            <th className="px-3 py-1.5 text-left font-medium" />
            {spec.series.map((s) => (
              <th key={s.name} className="px-3 py-1.5 text-right font-medium">
                {s.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {spec.x.map((x, i) => (
            <tr key={i} className="border-t border-line">
              <td className="px-3 py-1.5">{x}</td>
              {spec.series.map((s) => (
                <td key={s.name} className="px-3 py-1.5 text-right tabular-nums">
                  {s.values[i] === null ? '–' : format(s.values[i]!)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Chart({ spec }: { spec: ChartSpec }) {
  const t = useT();
  const [ref, width] = useWidth();
  const [table, setTable] = useState(false);
  return (
    <figure className="my-2 rounded-lg border border-line bg-bg p-3" data-testid="md-chart">
      <figcaption className="mb-2 flex items-start justify-between gap-2">
        <span className="text-sm font-medium">{spec.title ?? ''}</span>
        <button
          type="button"
          className="shrink-0 text-xs text-faint hover:text-muted"
          aria-pressed={table}
          onClick={() => setTable((v) => !v)}
        >
          {t(table ? 'visual.showChart' : 'visual.showTable')}
        </button>
      </figcaption>
      <div ref={ref} className="min-w-0">
        {table ? (
          <DataTable spec={spec} />
        ) : (
          <>
            <Legend spec={spec} line={spec.type === 'line'} />
            {spec.type === 'bar' ? (
              <BarChart spec={spec} width={width} />
            ) : (
              <LineChart spec={spec} width={width} />
            )}
          </>
        )}
      </div>
    </figure>
  );
}
