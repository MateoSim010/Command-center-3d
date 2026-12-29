import { useId, useMemo } from 'react';
import { useT } from '../../i18n/index.js';
import { LINE_H, layoutDiagram, PAD_Y } from './layout.js';
import type { DiagramSpec } from './specs.js';

/**
 * A flow diagram drawn as SVG (M43). Text is set with React (never as markup). The diagram keeps
 * its natural size so text stays readable, and scrolls sideways inside its frame on a narrow
 * screen. The steps are also listed in words for screen readers.
 */
export function Diagram({ spec }: { spec: DiagramSpec }) {
  const t = useT();
  const id = useId().replace(/:/g, '');
  const layout = useMemo(() => layoutDiagram(spec), [spec]);
  const description = spec.edges
    .map((e) => (e.label ? `${e.from} → ${e.to} (${e.label})` : `${e.from} → ${e.to}`))
    .join('; ');
  return (
    <figure className="my-2" data-testid="md-diagram">
      <div className="max-w-full overflow-x-auto rounded-lg border border-line bg-bg p-2">
        <svg
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label={`${t('visual.diagram')}: ${description || spec.nodes.join(', ')}`}
          className="mx-auto block max-w-none"
        >
          <defs>
            <marker
              id={`arrow-${id}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 z" className="fill-muted" />
            </marker>
          </defs>
          {layout.edges.map((e, i) => (
            <path
              key={i}
              d={e.path}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray={e.back ? '5 4' : undefined}
              className="stroke-muted"
              markerEnd={`url(#arrow-${id})`}
              data-edge={`${e.from}→${e.to}`}
            />
          ))}
          {layout.edges.map((e, i) =>
            e.label ? (
              <g key={i} transform={`translate(${e.labelAt.x},${e.labelAt.y})`}>
                <rect
                  x={-(e.label.length * 3.4 + 6)}
                  y={-9}
                  width={e.label.length * 6.8 + 12}
                  height={18}
                  rx={9}
                  className="fill-bg"
                />
                <text
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="fill-muted text-[11px]"
                >
                  {e.label}
                </text>
              </g>
            ) : null,
          )}
          {layout.nodes.map((n) => (
            <g key={n.name} data-node={n.name}>
              <rect
                x={n.x}
                y={n.y}
                width={n.w}
                height={n.h}
                rx={10}
                strokeWidth={1}
                className="fill-raised stroke-line"
              />
              <text className="fill-fg text-[12px]" textAnchor="middle">
                {n.lines.map((line, j) => (
                  <tspan key={j} x={n.x + n.w / 2} y={n.y + PAD_Y + LINE_H * j + 12}>
                    {line}
                  </tspan>
                ))}
              </text>
              <title>{n.name}</title>
            </g>
          ))}
        </svg>
      </div>
    </figure>
  );
}
