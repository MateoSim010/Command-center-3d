import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { approvals } from './approvals.js';
import { projects } from './projects.js';
import { projectResources } from './knowledge.js';
import { users } from './users.js';

/**
 * AI agents (Phase 3 · M12, spec §8.1): built-in specialists (`builtin` holds their key) and the
 * owner's own. Tools are names from a fixed catalogue; the server decides what each one can do.
 */
export const agents = pgTable(
  'agents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    builtin: text('builtin'),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    instructions: text('instructions').notNull(),
    /** Model id, or null: chosen per task by routing. */
    model: text('model'),
    tools: text('tools')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Integrations (M35) whose allowed tools it may use; removed here when one is deleted. */
    integrations: uuid('integrations')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /** Paused by the owner (M55): no new runs until resumed. */
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('agents_owner_idx').on(t.ownerId),
    uniqueIndex('agents_owner_builtin_uq')
      .on(t.ownerId, t.builtin)
      .where(sql`${t.builtin} is not null`),
  ],
);

/**
 * One agent working on one task. `transcript` is the provider's own message list, only ever
 * appended to; `agent_run_events` is the readable timeline shown in the Activity Center.
 */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    /** Kept so history reads well after the agent is deleted. */
    agentName: text('agent_name').notNull(),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    task: text('task').notNull(),
    status: text('status', {
      enum: ['running', 'succeeded', 'failed', 'stopped', 'interrupted'],
    }).notNull(),
    provider: text('provider'),
    model: text('model'),
    modelReason: text('model_reason'),
    steps: integer('steps').notNull().default(0),
    maxSteps: integer('max_steps').notNull(),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull().default(0),
    budgetUsd: numeric('budget_usd', { precision: 12, scale: 6, mode: 'number' }).notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    result: text('result'),
    error: text('error'),
    transcript: jsonb('transcript').$type<unknown[]>().notNull().default([]),
    // The run's Git worktree (M13), for agents that change files; null otherwise.
    workspaceResourceId: uuid('workspace_resource_id').references(() => projectResources.id, {
      onDelete: 'set null',
    }),
    workspaceBranch: text('workspace_branch'),
    workspaceBase: text('workspace_base'),
    /** The owner's branch when the run started: an approved merge goes there. */
    workspaceTarget: text('workspace_target'),
    workspaceState: text('workspace_state', { enum: ['active', 'review', 'empty', 'removed'] }),
    /** The run's changes as reviewed (files, diff, hash), kept after the worktree is gone. */
    workspaceChanges: jsonb('workspace_changes').$type<Record<string, unknown>>(),
    approvalId: uuid('approval_id').references(() => approvals.id, { onDelete: 'set null' }),
    /** The owner's rating (M15): 1 up, -1 down. */
    feedbackRating: smallint('feedback_rating'),
    feedbackNote: text('feedback_note'),
    /** A change to the Command Center itself (M53). */
    selfChange: boolean('self_change').notNull().default(false),
    /**
     * It failed for a reason that may pass (M56): the server restarted, or the model provider
     * was busy or down. Its task or plan step may try it again.
     */
    retryable: boolean('retryable').notNull().default(false),
    /** How its merge was decided: by the owner's rule, or waiting for them, and why. */
    selfDecision: jsonb('self_decision').$type<{ auto: boolean; reasons: string[] }>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('agent_runs_owner_time_idx').on(t.ownerId, t.createdAt),
    index('agent_runs_agent_idx').on(t.agentId),
  ],
);

export const agentRunEvents = pgTable(
  'agent_run_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    kind: text('kind', { enum: ['note', 'tool', 'answer', 'error'] }).notNull(),
    text: text('text'),
    tool: text('tool'),
    input: jsonb('input'),
    /** What the tool returned (capped), as the model saw it. */
    output: text('output'),
    isError: boolean('is_error').notNull().default(false),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('agent_run_events_run_seq_uq').on(t.runId, t.seq)],
);
