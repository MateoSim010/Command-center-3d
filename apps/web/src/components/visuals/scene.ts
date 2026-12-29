import { z } from 'zod';

/**
 * 3D explanations (Phase 7 · M44, TDR 0050): a ```scene block describes simple shapes, arrows and
 * labels; the app checks it and draws it. Y points up. Nothing in a block runs or is fetched.
 */

export const SCENE_COLORS = [
  'blue',
  'orange',
  'aqua',
  'yellow',
  'magenta',
  'green',
  'gray',
] as const;
export type SceneColor = (typeof SCENE_COLORS)[number];
export const MAX_SCENE_OBJECTS = 80;
export const MAX_SCENE_ARROWS = 40;
export const MODEL_KINDS = ['glb', 'gltf', 'stl', 'obj'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

const n = z.number().finite().min(-1000).max(1000);
const vec = z.tuple([n, n, n]);
const positive = z.number().finite().positive().max(1000);
const text = z.string().trim().min(1).max(60);

export const sceneSchema = z.object({
  title: z.string().trim().max(120).optional(),
  objects: z
    .array(
      z.object({
        shape: z.enum(['box', 'sphere', 'cylinder', 'cone', 'torus', 'plane']),
        at: vec.default([0, 0, 0]),
        /** box: width, height, depth; plane: width and depth (the third is ignored). */
        size: z.tuple([positive, positive, positive]).optional(),
        radius: positive.optional(),
        height: positive.optional(),
        /** Degrees around x, y and z. */
        rotate: vec.optional(),
        color: z.enum(SCENE_COLORS).optional(),
        opacity: z.number().min(0.1).max(1).optional(),
        label: text.optional(),
      }),
    )
    .max(MAX_SCENE_OBJECTS)
    .default([]),
  arrows: z
    .array(
      z.object({
        from: vec,
        to: vec,
        color: z.enum(SCENE_COLORS).optional(),
        label: text.optional(),
      }),
    )
    .max(MAX_SCENE_ARROWS)
    .default([]),
});
export type SceneSpec = z.infer<typeof sceneSchema>;

export function parseScene(raw: string): SceneSpec | null {
  try {
    const r = sceneSchema.safeParse(JSON.parse(raw));
    if (!r.success) return null;
    return r.data.objects.length + r.data.arrows.length > 0 ? r.data : null;
  } catch {
    return null;
  }
}

/** The parts of a scene in words, for screen readers and when 3D cannot be shown. */
export function describeScene(s: SceneSpec): string[] {
  return [
    ...s.objects.map((o) => `${o.label ?? o.shape} (${o.shape}, ${o.at.join(', ')})`),
    ...s.arrows.map(
      (a) => `${a.label ? `${a.label}: ` : ''}${a.from.join(', ')} → ${a.to.join(', ')}`,
    ),
  ];
}

export function modelKind(fileName: string): ModelKind | null {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase();
  return (MODEL_KINDS as readonly string[]).includes(ext ?? '') ? (ext as ModelKind) : null;
}
