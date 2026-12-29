import type { DiagramSpec } from './specs.js';

/**
 * A layered layout for flow diagrams (M43): steps flow top to bottom. Cycles are broken by
 * turning back the arrows a depth-first walk finds going back; each step goes one layer below
 * its lowest predecessor; steps in a layer are ordered by where their neighbours sit (a few
 * sweeps), which keeps crossings low for the small diagrams a reply holds.
 */

export const NODE_W = 168;
export const LINE_H = 16;
export const PAD_Y = 10;
export const GAP_X = 32;
export const GAP_Y = 52;
const CHARS_PER_LINE = 22;
const MAX_LINES = 3;

export interface PlacedNode {
  name: string;
  lines: string[];
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface PlacedEdge {
  from: string;
  to: string;
  label: string | null;
  /** Drawn against the flow (an arrow back to an earlier step). */
  back: boolean;
  path: string;
  labelAt: { x: number; y: number };
}
export interface DiagramLayout {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  width: number;
  height: number;
}

export function wrap(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const word = w.length > CHARS_PER_LINE ? `${w.slice(0, CHARS_PER_LINE - 1)}…` : w;
    if (!line) line = word;
    else if (line.length + 1 + word.length <= CHARS_PER_LINE) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > MAX_LINES) {
    const kept = lines.slice(0, MAX_LINES);
    kept[MAX_LINES - 1] = `${kept[MAX_LINES - 1]!.slice(0, CHARS_PER_LINE - 1)}…`;
    return kept;
  }
  return lines.length ? lines : [''];
}

export function layoutDiagram(spec: DiagramSpec): DiagramLayout {
  const index = new Map(spec.nodes.map((n, i) => [n, i]));
  const out = spec.nodes.map(() => [] as number[]);
  spec.edges.forEach((e) => out[index.get(e.from)!]!.push(index.get(e.to)!));

  // Back edges: found by a depth-first walk in the order the steps were written.
  const back = new Set<string>();
  const state = spec.nodes.map(() => 0); // 0 new, 1 on the path, 2 done
  const visit = (start: number) => {
    const stack: [number, number][] = [[start, 0]];
    state[start] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const [n, i] = top;
      if (i < out[n]!.length) {
        top[1]++;
        const m = out[n]![i]!;
        if (state[m] === 1) back.add(`${n}>${m}`);
        else if (state[m] === 0) {
          state[m] = 1;
          stack.push([m, 0]);
        }
      } else {
        state[n] = 2;
        stack.pop();
      }
    }
  };
  spec.nodes.forEach((_, i) => state[i] === 0 && visit(i));

  // Layers: longest path from the starts, over forward edges only.
  const forward = spec.edges
    .map((e) => [index.get(e.from)!, index.get(e.to)!] as const)
    .filter(([a, b]) => !back.has(`${a}>${b}`));
  const layer = spec.nodes.map(() => 0);
  for (let pass = 0; pass < spec.nodes.length; pass++) {
    let changed = false;
    for (const [a, b] of forward) {
      if (layer[b]! < layer[a]! + 1) {
        layer[b] = layer[a]! + 1;
        changed = true;
      }
    }
    if (!changed) break;
  }
  const depth = Math.max(0, ...layer) + 1;
  const rows: number[][] = Array.from({ length: depth }, () => []);
  spec.nodes.forEach((_, i) => rows[layer[i]!]!.push(i));

  // Order within layers: barycentre of neighbours, down then up, a few times.
  const pos = new Map<number, number>();
  const setPos = () => rows.forEach((r) => r.forEach((n, i) => pos.set(n, i)));
  setPos();
  const preds = spec.nodes.map(() => [] as number[]);
  const succs = spec.nodes.map(() => [] as number[]);
  forward.forEach(([a, b]) => {
    preds[b]!.push(a);
    succs[a]!.push(b);
  });
  const sortBy = (row: number[], near: number[][]) => {
    const key = (n: number) => {
      const ns = near[n]!;
      return ns.length ? ns.reduce((s, m) => s + pos.get(m)!, 0) / ns.length : pos.get(n)!;
    };
    row.sort((a, b) => key(a) - key(b) || pos.get(a)! - pos.get(b)!);
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let r = 1; r < depth; r++) {
      sortBy(rows[r]!, preds);
      setPos();
    }
    for (let r = depth - 2; r >= 0; r--) {
      sortBy(rows[r]!, succs);
      setPos();
    }
  }

  const lines = spec.nodes.map(wrap);
  const heightOf = (i: number) => lines[i]!.length * LINE_H + PAD_Y * 2;
  const widest = Math.max(...rows.map((r) => r.length));
  const width = widest * NODE_W + (widest - 1) * GAP_X + 2 * GAP_X;
  const placed = new Map<number, PlacedNode>();
  let y = 8;
  for (const row of rows) {
    const rowH = Math.max(...row.map(heightOf));
    const rowW = row.length * NODE_W + (row.length - 1) * GAP_X;
    let x = (width - rowW) / 2;
    for (const n of row) {
      const h = heightOf(n);
      placed.set(n, {
        name: spec.nodes[n]!,
        lines: lines[n]!,
        x,
        y: y + (rowH - h) / 2,
        w: NODE_W,
        h,
      });
      x += NODE_W + GAP_X;
    }
    y += rowH + GAP_Y;
  }
  const height = y - GAP_Y + 8;

  const edges: PlacedEdge[] = spec.edges.map((e) => {
    const a = placed.get(index.get(e.from)!)!;
    const b = placed.get(index.get(e.to)!)!;
    const isBack = back.has(`${index.get(e.from)}>${index.get(e.to)}`);
    if (isBack || layer[index.get(e.to)!]! <= layer[index.get(e.from)!]!) {
      // Around the right side: out of the source's side, into the target's side.
      const sx = a.x + a.w;
      const sy = a.y + a.h / 2;
      const tx = b.x + b.w;
      const ty = b.y + b.h / 2;
      const bulge = Math.max(sx, tx) + GAP_X * 0.8;
      return {
        from: e.from,
        to: e.to,
        label: e.label,
        back: true,
        path: `M${sx},${sy} C${bulge},${sy} ${bulge},${ty} ${tx + 2},${ty}`,
        labelAt: { x: bulge, y: (sy + ty) / 2 },
      };
    }
    const sx = a.x + a.w / 2;
    const sy = a.y + a.h;
    const tx = b.x + b.w / 2;
    const ty = b.y - 2;
    const my = (sy + ty) / 2;
    return {
      from: e.from,
      to: e.to,
      label: e.label,
      back: false,
      path: `M${sx},${sy} C${sx},${my} ${tx},${my} ${tx},${ty}`,
      labelAt: { x: (sx + tx) / 2, y: my },
    };
  });

  // Arrows back around the right side, and their labels, must stay inside the picture.
  const right = Math.max(
    width,
    ...edges
      .filter((e) => e.back)
      .map((e) => e.labelAt.x + (e.label ? e.label.length * 3.4 + 6 : 0) + 8),
  );
  return { nodes: [...placed.values()], edges, width: Math.ceil(right), height };
}
