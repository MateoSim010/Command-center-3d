import { z } from 'zod';

/**
 * Memory (Phase 10 · M57, TDR 0063): what the assistant and the agents remember about the owner
 * and their work. The owner sees, changes and deletes every memory; agents can only propose one.
 */

export const MEMORY_KINDS = [
  /** Something true about the owner or their work. */
  'fact',
  /** How the owner wants things done. */
  'preference',
  /** What earlier work taught (often proposed by an agent). */
  'lesson',
  /** Kept from a conversation. */
  'conversation',
] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const MEMORY_STATUSES = ['approved', 'proposed'] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

/** A memory is short: one thing to remember, not a document. */
export const MAX_MEMORY_TEXT = 1000;
/** At most this many memories go along with one reply or run. */
export const MEMORIES_IN_CONTEXT = 8;

export const memorySchema = z.object({
  id: z.uuid(),
  kind: z.enum(MEMORY_KINDS),
  text: z.string(),
  status: z.enum(MEMORY_STATUSES),
  pinned: z.boolean(),
  /** Null: everywhere. */
  projectId: z.uuid().nullable(),
  projectName: z.string().nullable(),
  sourceKind: z.enum(['user', 'agent_run', 'conversation']),
  sourceId: z.uuid().nullable(),
  /** How often it went along with a reply or run, and when last. */
  uses: z.number().int(),
  lastUsedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Memory = z.infer<typeof memorySchema>;

const memoryText = z.string().trim().min(1).max(MAX_MEMORY_TEXT);

export const createMemoryRequestSchema = z.object({
  kind: z.enum(MEMORY_KINDS).default('fact'),
  text: memoryText,
  projectId: z.uuid().nullable().optional(),
  pinned: z.boolean().default(false),
  /** Kept from a conversation: which one. */
  conversationId: z.uuid().optional(),
});
export type CreateMemoryRequest = z.input<typeof createMemoryRequestSchema>;

export const updateMemoryRequestSchema = z
  .object({
    kind: z.enum(MEMORY_KINDS),
    text: memoryText,
    projectId: z.uuid().nullable(),
    pinned: z.boolean(),
    /** Keep a proposed memory. */
    status: z.literal('approved'),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateMemoryRequest = z.input<typeof updateMemoryRequestSchema>;

export const listMemoriesQuerySchema = z.object({
  kind: z.enum(MEMORY_KINDS).optional(),
  status: z.enum(MEMORY_STATUSES).optional(),
  /** Words to look for. */
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const memoryResponseSchema = z.object({ memory: memorySchema });
export const listMemoriesResponseSchema = z.object({ memories: z.array(memorySchema) });

/** The words of a question as an OR query for Postgres full-text search; null when none. */
export function memoryQuery(text: string): string | null {
  const words = [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= 3).slice(0, 40),
    ),
  ];
  return words.length ? words.join(' | ') : null;
}
