import { z } from 'zod';

/**
 * Diagrams and charts in replies (Phase 7 · M43, TDR 0049). A reply only describes what to show,
 * in a fenced block; the app checks the description and draws it. Nothing in a block runs.
 */

export const MAX_SERIES = 6;
export const MAX_POINTS = 60;
export const MAX_NODES = 40;
export const MAX_EDGES = 80;

const label = z.string().trim().min(1).max(60);

export const chartSpecSchema = z
  .object({
    /** bar: one bar per category (also for several series); line: values along an order. */
    type: z.enum(['bar', 'line']),
    title: z.string().trim().max(120).optional(),
    /** Shown with each value, such as "€" or "%". */
    unit: z.string().trim().max(12).optional(),
    x: z
      .array(z.union([label, z.number().transform(String)]))
      .min(1)
      .max(MAX_POINTS),
    series: z
      .array(
        z.object({
          name: label,
          values: z.array(z.number().finite().nullable()).max(MAX_POINTS),
        }),
      )
      .min(1)
      .max(MAX_SERIES),
  })
  .refine((c) => c.series.every((s) => s.values.length === c.x.length), {
    message: 'Each series needs one value per x',
  })
  .refine((c) => new Set(c.series.map((s) => s.name)).size === c.series.length, {
    message: 'Each series once',
  });
export type ChartSpec = z.infer<typeof chartSpecSchema>;

export function parseChart(text: string): ChartSpec | null {
  try {
    const r = chartSpecSchema.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

export interface DiagramSpec {
  nodes: string[];
  edges: { from: string; to: string; label: string | null }[];
}

/**
 * A ```diagram block: one step per line, "A -> B" or "A -> B: label". A line with only a name
 * adds a step without arrows. Names are the step's text (up to 60 characters).
 */
export function parseDiagram(text: string): DiagramSpec | null {
  const nodes: string[] = [];
  const seen = new Set<string>();
  const edges: DiagramSpec['edges'] = [];
  const add = (n: string) => {
    const name = n.trim().slice(0, 60);
    if (!name) return null;
    if (!seen.has(name)) {
      seen.add(name);
      nodes.push(name);
    }
    return name;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('%%') || line.startsWith('//')) continue;
    const m = /^(.+?)\s*-+>\s*([^:]+?)\s*(?::\s*(.+))?$/.exec(line);
    if (m) {
      const from = add(m[1]!);
      const to = add(m[2]!);
      if (from && to && from !== to)
        edges.push({ from, to, label: m[3]?.trim().slice(0, 40) || null });
    } else {
      add(line);
    }
    if (nodes.length > MAX_NODES || edges.length > MAX_EDGES) return null;
  }
  return nodes.length >= 2 || edges.length >= 1 ? { nodes, edges } : null;
}
