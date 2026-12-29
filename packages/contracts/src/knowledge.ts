import { z } from 'zod';
import { localModelNameSchema } from './providers.js';

/** Kinds of linked resources (spec §6.4). Repositories are not indexed; they open in Git. */
export const RESOURCE_KINDS = ['obsidian', 'folder', 'repository'] as const;
export const resourceKindSchema = z.enum(RESOURCE_KINDS);
export type ResourceKind = z.infer<typeof resourceKindSchema>;

export const SYNC_STATUSES = ['never', 'ok', 'partial', 'error'] as const;

export const resourceSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  kind: resourceKindSchema,
  deviceId: z.uuid(),
  deviceName: z.string(),
  root: z.string(),
  path: z.string(),
  label: z.string(),
  createdAt: z.iso.datetime(),
  lastSyncedAt: z.iso.datetime().nullable(),
  syncStatus: z.enum(SYNC_STATUSES),
  syncMessage: z.string().nullable(),
  documentCount: z.number().int().nonnegative(),
});
export type Resource = z.infer<typeof resourceSchema>;

export const listResourcesResponseSchema = z.object({ resources: z.array(resourceSchema) });

const relativePath = z
  .string()
  .trim()
  .max(1024)
  .transform((p) => p.replaceAll('\\', '/').replace(/^\/+|\/+$/g, ''))
  .refine((p) => !p.split('/').includes('..'), 'Path may not contain ".."');

export const createResourceRequestSchema = z.object({
  kind: resourceKindSchema,
  deviceId: z.uuid(),
  root: z.string().min(1).max(64),
  path: relativePath.default(''),
  label: z.string().trim().min(1).max(100),
});
export type CreateResourceRequest = z.input<typeof createResourceRequestSchema>;

export const syncResultSchema = z.object({
  added: z.number().int(),
  updated: z.number().int(),
  removed: z.number().int(),
  unchanged: z.number().int(),
  /** Files that could not be indexed (too large, not text, unreadable). */
  skipped: z.number().int(),
  /** True when the folder has more files than are indexed. */
  truncated: z.boolean(),
});
export type SyncResult = z.infer<typeof syncResultSchema>;

export const syncResponseSchema = z.object({ resource: resourceSchema, result: syncResultSchema });

export const documentSummarySchema = z.object({
  resourceId: z.uuid(),
  path: z.string(),
  title: z.string(),
  tags: z.array(z.string()),
  modifiedAt: z.iso.datetime(),
});
export type DocumentSummary = z.infer<typeof documentSummarySchema>;

export const listDocumentsResponseSchema = z.object({ documents: z.array(documentSummarySchema) });

export const documentSchema = documentSummarySchema.extend({
  resourceLabel: z.string(),
  projectId: z.uuid(),
  frontmatter: z.record(z.string(), z.unknown()),
  content: z.string(),
  size: z.number().int(),
  indexedAt: z.iso.datetime(),
  /** Outgoing [[links]]; `path` is null when no note in the resource matches. */
  links: z.array(z.object({ target: z.string(), path: z.string().nullable() })),
  /** Notes in the same resource that link here. */
  backlinks: z.array(z.object({ path: z.string(), title: z.string() })),
});
export type KnowledgeDocument = z.infer<typeof documentSchema>;

export const documentResponseSchema = z.object({ document: documentSchema });

export const documentQuerySchema = z.object({ path: z.string().min(1).max(1024) });

export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  /** Search one project; omit to search all projects (an explicit choice in the UI). */
  projectId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SearchQuery = z.input<typeof searchQuerySchema>;

/** Highlight markers in snippets; the UI renders the text between them as a highlight. */
export const SNIPPET_MARK = { start: '\u0002', end: '\u0003' } as const;

export const searchHitSchema = documentSummarySchema.extend({
  resourceLabel: z.string(),
  projectId: z.uuid(),
  projectName: z.string(),
  snippet: z.string(),
  score: z.number(),
  /** Found by its words, by meaning (embeddings), or both. Absent: by words. */
  match: z.enum(['words', 'meaning', 'both']).optional(),
});
export type SearchHit = z.infer<typeof searchHitSchema>;

export const searchResponseSchema = z.object({ results: z.array(searchHitSchema) });

/**
 * Meaning-based search (M11): embeddings of note sections, computed by a local Ollama model.
 * `state` says what the owner sees: off, why it cannot run, still indexing, or ready.
 */
/** Embedding models offered in Settings (Ollama library names), with their download size. */
export const EMBEDDING_MODELS = [
  { name: 'embeddinggemma', sizeMb: 620, multilingual: true },
  { name: 'nomic-embed-text', sizeMb: 275, multilingual: false },
  { name: 'bge-m3', sizeMb: 1200, multilingual: true },
] as const;

export const SEMANTIC_STATES = [
  'off',
  'no_ollama',
  'unreachable',
  'not_installed',
  'indexing',
  'ready',
  'error',
] as const;
export const semanticSearchSchema = z.object({
  model: z.string().nullable(),
  state: z.enum(SEMANTIC_STATES),
  /** Sections of the owner's indexed notes, and how many have an embedding from `model`. */
  sections: z.number().int(),
  embedded: z.number().int(),
  error: z.string().nullable(),
});
export type SemanticSearch = z.infer<typeof semanticSearchSchema>;
export const semanticSearchResponseSchema = z.object({ semanticSearch: semanticSearchSchema });

/** Chooses the embedding model (null turns meaning-based search off and drops embeddings). */
export const setEmbeddingModelRequestSchema = z.object({ model: localModelNameSchema.nullable() });
export type SetEmbeddingModelRequest = z.input<typeof setEmbeddingModelRequestSchema>;
