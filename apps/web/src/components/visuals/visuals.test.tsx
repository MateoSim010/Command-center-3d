import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Markdown } from '../Markdown.js';
import { niceTicks } from './Chart.js';
import { layoutDiagram, wrap } from './layout.js';
import { MAX_NODES, parseChart, parseDiagram } from './specs.js';

vi.mock('../../i18n/index.js', () => ({
  useT: () => (key: string) => key,
  usePreferences: () => ({ language: 'en' }),
}));

const html = (text: string, streaming = false) =>
  renderToStaticMarkup(<Markdown text={text} streaming={streaming} />);

describe('diagrams and charts (M43)', () => {
  it('reads a diagram: arrows, labels and lone steps', () => {
    expect(
      parseDiagram('Start -> Check\nCheck -> Save: valid\nCheck --> Error: invalid\nNotes'),
    ).toEqual({
      nodes: ['Start', 'Check', 'Save', 'Error', 'Notes'],
      edges: [
        { from: 'Start', to: 'Check', label: null },
        { from: 'Check', to: 'Save', label: 'valid' },
        { from: 'Check', to: 'Error', label: 'invalid' },
      ],
    });
    expect(parseDiagram('just one')).toBeNull();
    const huge = Array.from({ length: MAX_NODES + 1 }, (_, i) => `n${i} -> n${i + 1}`).join('\n');
    expect(parseDiagram(huge)).toBeNull();
  });

  it('lays out steps top to bottom, breaks cycles, and keeps steps apart', () => {
    const spec = parseDiagram('A -> B\nB -> C\nC -> A: again\nA -> D\nD -> C')!;
    const l = layoutDiagram(spec);
    const y = Object.fromEntries(l.nodes.map((n) => [n.name, n.y]));
    expect(y.A).toBeLessThan(y.B!);
    expect(y.B).toBeLessThan(y.C!);
    expect(l.edges.find((e) => e.from === 'C' && e.to === 'A')!.back).toBe(true);
    for (const a of l.nodes)
      for (const b of l.nodes)
        if (a !== b) {
          const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
          expect(overlap, `${a.name}/${b.name}`).toBe(false);
        }
    for (const e of l.edges)
      expect(e.labelAt.x + (e.label?.length ?? 0) * 3.4).toBeLessThan(l.width);
    expect(wrap('a very long step name that keeps going and going and going on')).toHaveLength(3);
  });

  it('checks a chart: one value per x, at most six series', () => {
    const ok = parseChart('{"type":"bar","x":["A","B"],"series":[{"name":"S","values":[1,null]}]}');
    expect(ok?.series[0]!.values).toEqual([1, null]);
    expect(
      parseChart('{"type":"bar","x":["A","B"],"series":[{"name":"S","values":[1]}]}'),
    ).toBeNull();
    expect(parseChart('{"type":"pie","x":["A"],"series":[{"name":"S","values":[1]}]}')).toBeNull();
    expect(parseChart('not json')).toBeNull();
    const seven = Array.from({ length: 7 }, (_, i) => ({ name: `s${i}`, values: [1] }));
    expect(parseChart(JSON.stringify({ type: 'line', x: ['a'], series: seven }))).toBeNull();
  });

  it('picks round ticks that cover the data', () => {
    expect(niceTicks(0, 87)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(-3, 7)).toEqual([-5, -2.5, 0, 2.5, 5, 7.5]);
    expect(niceTicks(0, 0)).toEqual([0, 1]);
  });

  it('draws charts and diagrams from blocks, with text set as text', () => {
    const chart = html(
      '```chart\n{"type":"bar","title":"Cost <b>x</b>","unit":"€","x":["A","B"],"series":[{"name":"2026","values":[3,5]}]}\n```',
    );
    expect(chart).toContain('data-testid="md-chart"');
    expect(chart).toContain('Cost &lt;b&gt;x&lt;/b&gt;');
    expect(chart).toContain('data-bar="2026:A"');
    expect(chart).toContain('€5');
    const diagram = html('```diagram\nAsk -> <script>Answer</script>\n```');
    expect(diagram).toContain('data-testid="md-diagram"');
    expect(diagram).not.toContain('<script>');
    expect(diagram).toContain('data-edge="Ask→&lt;script&gt;Answer&lt;/script&gt;"');
  });

  it('shows a placeholder while a block is being written, and the text when it cannot be drawn', () => {
    const half = '```chart\n{"type":"bar","x":["A"';
    expect(html(half, true)).toContain('visual.drawing');
    expect(html(half, false)).toContain('visual.unreadable');
  });
});
