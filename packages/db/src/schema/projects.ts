import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './users.js';

/** Projects are the primary organizational unit (spec §6.1). Archived, never hard-deleted here. */
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    /** Model used for this project's replies unless the user picks one (spec §7.3). */
    defaultModel: text('default_model'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /**
     * Paused by the owner (TDR 0032): no agent run and no workflow run starts in this project,
     * whether started by hand, by a plan, a schedule, a webhook or a retry. Runs already going on
     * keep going until they end or are stopped.
     */
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('projects_owner_idx').on(t.ownerId, t.archivedAt)],
);

/** Optional grouping of conversations inside a project (spec §6.2). */
export const workstreams = pgTable(
  'workstreams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('workstreams_project_name_uq').on(t.projectId, sql`lower(${t.name})`)],
);

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** NULL = global inbox (spec §6.1). */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'no action' }),
    workstreamId: uuid('workstream_id').references(() => workstreams.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** Bumped on every new message; drives "recent" ordering. */
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('conversations_owner_recent_idx').on(t.ownerId, t.updatedAt),
    index('conversations_project_idx').on(t.projectId),
  ],
);

export const messageRole = pgEnum('message_role', ['user', 'assistant', 'system']);
export const messageStatus = pgEnum('message_status', ['complete', 'streaming', 'error']);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: messageRole('role').notNull(),
    content: text('content').notNull(),
    status: messageStatus('status').notNull().default('complete'),
    /** Assistant replies: the model that produced the reply and its token usage. */
    model: text('model'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    /** Safe, user-facing reason when status is 'error'. */
    error: text('error'),
    /** Estimated cost of the reply in USD at list prices (see usage_records). */
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }),
    /** Why this model was chosen (spec §7.3 "transparent routing explanations"). */
    routing: jsonb('routing').$type<MessageRouting>(),
    /** Project notes retrieved for this reply (shape: MessageRetrieval in @acc/contracts). */
    retrieval: jsonb('retrieval').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('messages_conversation_idx').on(t.conversationId, t.createdAt)],
);

/** Stored routing decision for an assistant reply. */
export interface MessageRouting {
  mode: 'auto' | 'manual' | 'project';
  model: string;
  reason: string;
  signals: string[];
  candidates: { model: string; selected: boolean; note: string }[];
}
