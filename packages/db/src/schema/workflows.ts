import {
  boolean,
  index,
  numeric,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { approvals } from './approvals.js';
import { projectResources } from './knowledge.js';
import { projects } from './projects.js';
import { users } from './users.js';

/** Schedules and webhooks that start a workflow (Phase 4 · M17). */
export const workflowTriggers = pgTable(
  'workflow_triggers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    resourceId: uuid('resource_id')
      .notNull()
      .references(() => projectResources.id, { onDelete: 'cascade' }),
    file: text('file').notNull(),
    kind: text('kind', { enum: ['schedule', 'webhook'] }).notNull(),
    cron: text('cron'),
    input: jsonb('input'),
    timeoutSec: integer('timeout_sec').notNull(),
    maxAttempts: integer('max_attempts').notNull().default(1),
    retryDelaySec: integer('retry_delay_sec').notNull().default(60),
    /** SHA-256 of a webhook's token; the token itself is shown once and never stored. */
    tokenHash: text('token_hash'),
    enabled: boolean('enabled').notNull().default(true),
    lastFiredAt: timestamp('last_fired_at', { withTimezone: true }),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('workflow_triggers_owner_idx').on(t.ownerId),
    index('workflow_triggers_due_idx').on(t.nextRunAt),
  ],
);

/** Versions of a workflow the owner approved (Phase 4 · M16): only these may run. */
export const workflowVersions = pgTable(
  'workflow_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    resourceId: uuid('resource_id')
      .notNull()
      .references(() => projectResources.id, { onDelete: 'cascade' }),
    file: text('file').notNull(),
    hash: text('hash').notNull(),
    approvalId: uuid('approval_id').references(() => approvals.id, { onDelete: 'set null' }),
    /** The approved code, to compare later versions with (M18). */
    content: text('content'),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('workflow_versions_unique_idx').on(t.resourceId, t.file, t.hash)],
);

/** One run of a workflow, with its output and result. */
export const workflowRuns = pgTable(
  'workflow_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    resourceId: uuid('resource_id').references(() => projectResources.id, {
      onDelete: 'set null',
    }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    file: text('file').notNull(),
    hash: text('hash').notNull(),
    trigger: text('trigger', { enum: ['manual', 'schedule', 'webhook', 'retry'] }).notNull(),
    triggerId: uuid('trigger_id').references(() => workflowTriggers.id, { onDelete: 'set null' }),
    attempt: integer('attempt').notNull().default(1),
    maxAttempts: integer('max_attempts').notNull().default(1),
    retryDelaySec: integer('retry_delay_sec').notNull().default(60),
    retryOf: uuid('retry_of'),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    status: text('status', {
      enum: ['awaiting_approval', 'running', 'succeeded', 'failed', 'canceled', 'interrupted'],
    }).notNull(),
    input: jsonb('input'),
    result: jsonb('result'),
    output: text('output'),
    truncated: boolean('truncated').notNull().default(false),
    exitCode: integer('exit_code'),
    error: text('error'),
    durationMs: integer('duration_ms'),
    timeoutSec: integer('timeout_sec').notNull(),
    approvalId: uuid('approval_id').references(() => approvals.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('workflow_runs_owner_time_idx').on(t.ownerId, t.createdAt),
    index('workflow_runs_file_idx').on(t.resourceId, t.file),
    index('workflow_runs_approval_idx').on(t.approvalId),
    index('workflow_runs_trigger_idx').on(t.triggerId),
    index('workflow_runs_retry_idx').on(t.nextRetryAt),
  ],
);

/** Code drafted with AI in the Studio (Phase 4 · M18): development cost, apart from running. */
export const workflowDrafts = pgTable(
  'workflow_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    resourceId: uuid('resource_id')
      .notNull()
      .references(() => projectResources.id, { onDelete: 'cascade' }),
    file: text('file').notNull(),
    instructions: text('instructions').notNull(),
    model: text('model').notNull(),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('workflow_drafts_file_idx').on(t.resourceId, t.file)],
);
