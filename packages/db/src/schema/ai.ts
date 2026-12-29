import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { agentRuns } from './agents.js';
import { conversations, messages, projects } from './projects.js';
import { users } from './users.js';

/**
 * Encrypted credentials (TDR 0006). Plaintext never touches the database: only AES-256-GCM
 * ciphertext and the data key wrapped by the master key.
 */
export const secrets = pgTable('secrets', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  /** What the secret is for, e.g. "provider:anthropic". Bound into the ciphertext (AAD). */
  purpose: text('purpose').notNull(),
  ciphertext: text('ciphertext').notNull(),
  iv: text('iv').notNull(),
  authTag: text('auth_tag').notNull(),
  wrappedDek: text('wrapped_dek').notNull(),
  keyVersion: integer('key_version').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** A user's authorized connection to an AI provider (spec §7.2 "Connection"). */
export const providerConnections = pgTable(
  'provider_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    secretId: uuid('secret_id')
      .notNull()
      .references(() => secrets.id, { onDelete: 'cascade' }),
    /** Last four characters of the key, for recognition in the UI. */
    keyHint: text('key_hint').notNull(),
    status: text('status', { enum: ['active', 'invalid'] })
      .notNull()
      .default('active'),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('provider_connections_owner_provider_uq').on(t.ownerId, t.provider)],
);

/**
 * One row per reply that consumed tokens (spec §29). Costs are estimated at list prices when
 * recorded; `estimated` marks rows whose token counts were themselves estimated (stopped or
 * failed replies, where the provider reports no usage).
 */
export const usageRecords = pgTable(
  'usage_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    messageId: uuid('message_id').references(() => messages.id, { onDelete: 'set null' }),
    /** Set for spending by an agent run (Phase 3); conversation and message are then null. */
    agentRunId: uuid('agent_run_id').references((): AnyPgColumn => agentRuns.id, {
      onDelete: 'set null',
    }),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull(),
    estimated: boolean('estimated').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('usage_records_owner_time_idx').on(t.ownerId, t.createdAt),
    index('usage_records_project_time_idx').on(t.projectId, t.createdAt),
  ],
);

/**
 * Monthly spending limits (spec §29): one global budget per owner (project_id NULL) and at most
 * one per project. A hard limit blocks new replies once reached; otherwise it only warns.
 */
export const budgets = pgTable(
  'budgets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    monthlyLimitUsd: numeric('monthly_limit_usd', {
      precision: 12,
      scale: 2,
      mode: 'number',
    }).notNull(),
    alertThresholdPct: integer('alert_threshold_pct').notNull().default(80),
    hardLimit: boolean('hard_limit').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('budgets_owner_global_uq')
      .on(t.ownerId)
      .where(sql`${t.projectId} is null`),
    uniqueIndex('budgets_owner_project_uq')
      .on(t.ownerId, t.projectId)
      .where(sql`${t.projectId} is not null`),
  ],
);
