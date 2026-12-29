import { z } from 'zod';

/**
 * Result workspace (Phase 7 · M45, spec §18): what the AI made, or files of the owner's, kept as
 * results with a preview per kind, versions, comparing, approval and export.
 */

export const RESULT_KINDS = [
  /** Markdown, with tables, charts, diagrams and 3D scenes (M42–M44). */
  'document',
  'code',
  /** CSV: shown as a table. */
  'table',
  'chart',
  'diagram',
  'scene',
  'image',
  'pdf',
  'model',
  /** Anything else: download only. */
  'file',
] as const;
export type ResultKind = (typeof RESULT_KINDS)[number];

/** Text kinds are kept in the Command Center, can be edited and compared. */
export const TEXT_RESULT_KINDS: readonly ResultKind[] = [
  'document',
  'code',
  'table',
  'chart',
  'diagram',
  'scene',
];

/**
 * generated: made by the AI (a reply, an agent run, research); input: a file of the owner's,
 * from a paired computer, shown read-only as it is there.
 */
export const RESULT_ORIGINS = ['generated', 'input'] as const;
export type ResultOrigin = (typeof RESULT_ORIGINS)[number];

export const MAX_RESULT_TEXT = 1024 * 1024;

const EXTENSIONS: Record<string, ResultKind> = {
  md: 'document',
  markdown: 'document',
  txt: 'document',
  csv: 'table',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  pdf: 'pdf',
  glb: 'model',
  gltf: 'model',
  stl: 'model',
  obj: 'model',
};
const CODE = new Set([
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'java',
  'go',
  'rs',
  'c',
  'h',
  'cpp',
  'cs',
  'php',
  'rb',
  'swift',
  'kt',
  'sql',
  'sh',
  'ps1',
  'json',
  'yaml',
  'yml',
  'toml',
  'html',
  'css',
  'scss',
  'xml',
  'ini',
]);

export function resultKindForFile(name: string): ResultKind {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  return EXTENSIONS[ext] ?? (CODE.has(ext) ? 'code' : 'file');
}

/** A reply that is one chart, diagram or scene block is that kind; otherwise a document. */
export function resultKindForText(text: string): ResultKind {
  const m = /^```(chart|diagram|scene)[ \t]*\n[\s\S]*\n```\s*$/.exec(text.trim());
  return m ? (m[1] as ResultKind) : 'document';
}

export const resultSourceSchema = z.discriminatedUnion('type', [
  /** An assistant reply in a conversation. */
  z.object({ type: z.literal('message'), id: z.uuid() }),
  /** An agent run's final answer. */
  z.object({ type: z.literal('run'), id: z.uuid() }),
  /** A research report (by its run id). */
  z.object({ type: z.literal('research'), id: z.uuid() }),
  /** A file in an allowed folder of a paired computer. */
  z.object({
    type: z.literal('file'),
    deviceId: z.uuid(),
    root: z.string().min(1).max(64),
    path: z.string().min(1).max(1024),
  }),
]);
export type ResultSource = z.infer<typeof resultSourceSchema>;

export const resultVersionSchema = z.object({
  version: z.number().int().positive(),
  /** Text kinds; null for files, which are read from the computer when shown. */
  content: z.string().nullable(),
  /** File kinds: where it is and what it was when saved. */
  file: z
    .object({
      deviceId: z.uuid(),
      deviceName: z.string(),
      root: z.string(),
      path: z.string(),
      size: z.number().int().nonnegative(),
      sha256: z.string(),
    })
    .nullable(),
  source: z.object({ type: z.string(), id: z.string().nullable(), label: z.string() }),
  note: z.string(),
  approvedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type ResultVersion = z.infer<typeof resultVersionSchema>;

export const resultSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  kind: z.enum(RESULT_KINDS),
  origin: z.enum(RESULT_ORIGINS),
  projectId: z.uuid().nullable(),
  projectName: z.string().nullable(),
  versions: z.number().int(),
  /** The newest approved version, if any. */
  approvedVersion: z.number().int().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ResultSummary = z.infer<typeof resultSummarySchema>;

export const resultDetailSchema = resultSummarySchema.extend({
  /** Newest first. */
  history: z.array(resultVersionSchema),
});
export type ResultDetail = z.infer<typeof resultDetailSchema>;

export const listResultsResponseSchema = z.object({ results: z.array(resultSummarySchema) });
export const resultResponseSchema = z.object({ result: resultDetailSchema });

export const saveResultRequestSchema = z.object({
  source: resultSourceSchema,
  /** A new result, or a new version of this one (same kind). */
  resultId: z.uuid().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  /** Defaults to the source's project. */
  projectId: z.uuid().nullable().optional(),
  note: z.string().trim().max(500).optional(),
});
export type SaveResultRequest = z.input<typeof saveResultRequestSchema>;

/** The owner's edit of a text result: a new version. */
export const editResultRequestSchema = z.object({
  content: z.string().max(MAX_RESULT_TEXT),
  note: z.string().trim().max(500).optional(),
});
export type EditResultRequest = z.input<typeof editResultRequestSchema>;

export const updateResultRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    projectId: z.uuid().nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateResultRequest = z.input<typeof updateResultRequestSchema>;

/** The file name a version downloads as. */
export function resultFileName(title: string, kind: ResultKind, version: number, path?: string) {
  const base =
    title
      .replace(/[^\p{L}\p{N} _.-]/gu, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 80) || 'result';
  if (path) {
    const name = path.split('/').pop() ?? path;
    const dot = name.lastIndexOf('.');
    return dot > 0 ? `${base}-v${version}${name.slice(dot)}` : `${base}-v${version}`;
  }
  const ext = kind === 'table' ? '.csv' : kind === 'code' ? '.txt' : '.md';
  return `${base}-v${version}${ext}`;
}
