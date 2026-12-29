import { index, jsonb, numeric, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { agentRuns } from './agents.js';
import { users } from './users.js';

/** An independent review of an agent run's work (Phase 3 · M15): its quality report. */
export const reviews = pgTable(
  'reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['running', 'done', 'failed'] }).notNull(),
    verdict: text('verdict', { enum: ['approve', 'request_changes', 'reject'] }),
    summary: text('summary'),
    findings: jsonb('findings')
      .$type<{ severity: string; file: string | null; text: string }[]>()
      .notNull()
      .default([]),
    requirements: jsonb('requirements')
      .$type<{ requirement: string; met: string; note: string | null }[]>()
      .notNull()
      .default([]),
    risks: jsonb('risks').$type<string[]>().notNull().default([]),
    limitations: jsonb('limitations').$type<string[]>().notNull().default([]),
    /** Test evidence from the run's own events, at the time of the review. */
    checks: jsonb('checks')
      .$type<{ name: string; outcome: string; stale: boolean }[]>()
      .notNull()
      .default([]),
    model: text('model'),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }).notNull().default(0),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('reviews_run_idx').on(t.runId, t.createdAt)],
);
