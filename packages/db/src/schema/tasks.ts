import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { agentRuns, agents } from './agents.js';
import { projectResources } from './knowledge.js';
import { plans } from './plans.js';
import { projects } from './projects.js';
import { users } from './users.js';

const STATUSES = [
  'pending',
  'planning',
  'assigned',
  'running',
  'review',
  'waiting_for_approval',
  'completed',
  'failed',
  'cancelled',
] as const;

/** One piece of work with one lifecycle (Phase 10 · M54): a plan or a single agent run. */
export const tasks = pgTable(
  'tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['plan', 'run'] }).notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    priority: text('priority', { enum: ['low', 'normal', 'high', 'urgent'] })
      .notNull()
      .default('normal'),
    status: text('status', { enum: STATUSES }).notNull().default('pending'),
    planId: uuid('plan_id').references(() => plans.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').references(() => agentRuns.id, { onDelete: 'cascade' }),
    agents: jsonb('agents').$type<string[]>().notNull().default([]),
    result: text('result'),
    error: text('error'),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull().default(0),
    /** What was seen last (step statuses of a plan), so the history records only changes. */
    seen: jsonb('seen').$type<Record<string, string>>().notNull().default({}),
    // Background work (M56).
    /** The agent of a run task, to start it from the queue or try it again. */
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    repositoryId: uuid('repository_id').references(() => projectResources.id, {
      onDelete: 'set null',
    }),
    /** This is try number `attempt` of at most `max_attempts` (temporary errors only). */
    attempt: integer('attempt').notNull().default(1),
    maxAttempts: integer('max_attempts').notNull().default(3),
    /** Earlier runs of this task, oldest first, and what they cost together. */
    earlierRuns: jsonb('earlier_runs').$type<string[]>().notNull().default([]),
    earlierCostUsd: numeric('earlier_cost_usd', { precision: 12, scale: 6, mode: 'number' })
      .notNull()
      .default(0),
    /** Stopped when the work costs more than this, all tries together. */
    budgetUsd: numeric('budget_usd', { precision: 12, scale: 6, mode: 'number' })
      .notNull()
      .default(5),
    /** Stopped when it runs longer than this after it started. */
    timeoutMin: integer('timeout_min').notNull().default(120),
    startedAt: timestamp('started_at', { withTimezone: true }),
    /** A queued run task starts from this moment on (a retry waits a little). */
    notBefore: timestamp('not_before', { withTimezone: true }),
    /** Why the Command Center ended it: over its time or its budget. */
    endedBy: text('ended_by', { enum: ['timeout', 'budget'] }),
    scheduleId: uuid('schedule_id').references(() => taskSchedules.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('tasks_owner_time_idx').on(t.ownerId, t.createdAt),
    uniqueIndex('tasks_plan_idx').on(t.planId),
    uniqueIndex('tasks_run_idx').on(t.runId),
  ],
);

/** Work that comes back (M56): a task made on a cron schedule, in the owner's local time. */
export const taskSchedules = pgTable(
  'task_schedules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** One agent does it; null: the orchestrator makes a plan each time. */
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
    repositoryId: uuid('repository_id').references(() => projectResources.id, {
      onDelete: 'set null',
    }),
    priority: text('priority', { enum: ['low', 'normal', 'high', 'urgent'] })
      .notNull()
      .default('normal'),
    budgetUsd: numeric('budget_usd', { precision: 12, scale: 6, mode: 'number' })
      .notNull()
      .default(5),
    cron: text('cron').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('task_schedules_due_idx').on(t.enabled, t.nextRunAt)],
);

/** A task's history: every change of status, and what happened in its steps. */
export const taskEvents = pgTable(
  'task_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    taskId: uuid('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    status: text('status', { enum: STATUSES }).notNull(),
    /** status: the task's status changed; step: a step of its plan; auto_started: by rule. */
    kind: text('kind', { enum: ['status', 'step', 'auto_started', 'retry', 'scheduled'] })
      .notNull()
      .default('status'),
    step: jsonb('step').$type<{
      number: number;
      title: string;
      agent: string;
      status: 'waiting' | 'running' | 'review' | 'succeeded' | 'failed' | 'skipped' | 'canceled';
    }>(),
    /** Why it failed or was skipped, in the words of the run or plan. */
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('task_events_task_idx').on(t.taskId, t.createdAt)],
);
