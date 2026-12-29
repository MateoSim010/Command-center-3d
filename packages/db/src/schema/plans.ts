import {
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
import { projects } from './projects.js';
import { users } from './users.js';

/** A goal the orchestrator broke into steps (Phase 3 · M14); runs only after approval. */
export const plans = pgTable(
  'plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    repositoryId: uuid('repository_id').references(() => projectResources.id, {
      onDelete: 'set null',
    }),
    goal: text('goal').notNull(),
    summary: text('summary'),
    status: text('status', {
      enum: ['planning', 'draft', 'running', 'succeeded', 'failed', 'canceled'],
    }).notNull(),
    error: text('error'),
    model: text('model'),
    planningCostUsd: numeric('planning_cost_usd', { precision: 12, scale: 6, mode: 'number' })
      .notNull()
      .default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('plans_owner_time_idx').on(t.ownerId, t.createdAt)],
);

export const planSteps = pgTable(
  'plan_steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    title: text('title').notNull(),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    agentName: text('agent_name').notNull(),
    task: text('task').notNull(),
    dependsOn: jsonb('depends_on').$type<number[]>().notNull().default([]),
    status: text('status', {
      enum: ['waiting', 'running', 'review', 'succeeded', 'failed', 'skipped', 'canceled'],
    })
      .notNull()
      .default('waiting'),
    note: text('note'),
    /** Tries so far (M56): a step whose run failed for a passing reason is run again. */
    attempt: integer('attempt').notNull().default(1),
    runId: uuid('run_id').references(() => agentRuns.id, { onDelete: 'set null' }),
  },
  (t) => [
    uniqueIndex('plan_steps_position_idx').on(t.planId, t.position),
    index('plan_steps_run_idx').on(t.runId),
  ],
);
