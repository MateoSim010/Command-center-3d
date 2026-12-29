import { z } from 'zod';

export const MESSAGE_MAX_LENGTH = 100_000;
export const DEFAULT_CONVERSATION_TITLE = 'New conversation';

/** A note excerpt that was given to the model with a reply (spec §6.5 "show retrieved sources"). */
export const messageSourceSchema = z.object({
  /** Number the model was asked to cite, as [n]. */
  n: z.number().int().min(1),
  resourceId: z.uuid(),
  resourceLabel: z.string(),
  kind: z.enum(['obsidian', 'folder']),
  deviceName: z.string(),
  path: z.string(),
  title: z.string(),
  /** Heading of the section the excerpt comes from, "A › B"; null for text before any heading. */
  heading: z.string().nullable(),
  /** Start of the excerpt, for display. The full excerpt is what the model saw. */
  preview: z.string(),
  /** When the note last changed, and when it was last synced (freshness). */
  modifiedAt: z.iso.datetime(),
  syncedAt: z.iso.datetime().nullable(),
  /** Relevance compared with the best match for this question. */
  relevance: z.enum(['high', 'medium', 'low']),
});
export type MessageSource = z.infer<typeof messageSourceSchema>;

export const messageRetrievalSchema = z.object({
  /** Why nothing was retrieved, when nothing was. */
  outcome: z.enum(['used', 'off', 'no_resources', 'no_matches']),
  sources: z.array(messageSourceSchema),
  /** Linked folders searched (all of the project's). */
  resourcesSearched: z.number().int(),
  durationMs: z.number().int(),
  retrievedAt: z.iso.datetime(),
  /** How sections were found: by their words, or by words and meaning (embeddings). */
  method: z.enum(['words', 'words_and_meaning']).optional(),
});
export type MessageRetrieval = z.infer<typeof messageRetrievalSchema>;

export const messageSchema = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
  status: z.enum(['complete', 'streaming', 'error']),
  /** Assistant replies only. */
  model: z.string().nullable(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  /** Why a reply failed or stopped (status 'error'); safe to display. */
  error: z.string().nullable(),
  /** Estimated cost in USD at list prices. */
  costUsd: z.number().nullable(),
  /** How the model was chosen (spec §7.3). */
  routing: z
    .object({
      mode: z.enum(['auto', 'manual', 'project']),
      /** The model routing chose; `model` above is the one that answered. */
      model: z.string(),
      reason: z.string(),
      signals: z.array(z.string()),
      candidates: z.array(z.object({ model: z.string(), selected: z.boolean(), note: z.string() })),
    })
    .nullable(),
  /** Project notes given to the model with this reply; null for inbox conversations. */
  retrieval: messageRetrievalSchema.nullable(),
  createdAt: z.iso.datetime(),
});
export type MessageRouting = NonNullable<z.infer<typeof messageSchema>['routing']>;
export type Message = z.infer<typeof messageSchema>;

export const conversationSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid().nullable(),
  workstreamId: z.uuid().nullable(),
  title: z.string(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Conversation = z.infer<typeof conversationSchema>;

export const conversationDetailSchema = conversationSchema.extend({
  messages: z.array(messageSchema),
});
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;

const boolParam = z.enum(['true', 'false']).transform((v) => v === 'true');

export const listConversationsQuerySchema = z.object({
  /** Filter to one project. */
  projectId: z.uuid().optional(),
  /** Only conversations without a project. */
  inbox: boolParam.optional(),
  archived: boolParam.default(false),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type ListConversationsQuery = z.input<typeof listConversationsQuerySchema>;

export const listConversationsResponseSchema = z.object({
  conversations: z.array(conversationSchema),
});

export const createConversationRequestSchema = z.object({
  projectId: z.uuid().nullable().default(null),
  workstreamId: z.uuid().nullable().default(null),
  title: z.string().trim().min(1).max(200).optional(),
});
export type CreateConversationRequest = z.input<typeof createConversationRequestSchema>;

export const updateConversationRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    /** Move between projects or to the inbox (null). Clears the workstream unless one is given. */
    projectId: z.uuid().nullable(),
    workstreamId: z.uuid().nullable(),
    archived: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateConversationRequest = z.input<typeof updateConversationRequestSchema>;

export const conversationResponseSchema = z.object({ conversation: conversationDetailSchema });

export const createMessageRequestSchema = z.object({
  content: z.string().trim().min(1, 'Message is empty').max(MESSAGE_MAX_LENGTH),
});
export type CreateMessageRequest = z.input<typeof createMessageRequestSchema>;
export const messageResponseSchema = z.object({ message: messageSchema });
