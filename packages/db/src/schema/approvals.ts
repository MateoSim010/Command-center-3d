import { sql } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { devices } from './devices.js';
import { projectResources } from './knowledge.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * An operation on the owner's computer that waits for their approval (spec §9): a Git write or a
 * local task run. `params` is exactly what the agent will receive, fixed when it is requested;
 * approving runs it once (pending → running is a single conditional update), and the outcome is
 * kept with it. Pending approvals lapse at `expires_at`.
 */
export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    resourceId: uuid('resource_id').references(() => projectResources.id, {
      onDelete: 'set null',
    }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    kind: text('kind', {
      enum: [
        'git.commit',
        'git.switch',
        'git.pull',
        'git.push',
        'task.run',
        'agent.merge',
        'workflow.approve',
      ],
    }).notNull(),
    status: text('status', {
      enum: ['pending', 'rejected', 'expired', 'running', 'succeeded', 'failed', 'canceled'],
    })
      .notNull()
      .default('pending'),
    summary: text('summary').notNull(),
    /** Risk level and reasons (M15); decides how much confirmation approving needs. */
    risk: text('risk', { enum: ['low', 'medium', 'high', 'critical'] })
      .notNull()
      .default('medium'),
    riskReasons: jsonb('risk_reasons')
      .$type<{ code: string; level: string; detail: string | null }[]>()
      .notNull()
      .default([]),
    params: jsonb('params').$type<Record<string, unknown>>().notNull(),
    result: jsonb('result').$type<Record<string, unknown>>(),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('approvals_owner_created_idx').on(t.ownerId, t.createdAt),
    index('approvals_resource_idx').on(t.resourceId, t.createdAt),
    index('approvals_pending_idx')
      .on(t.ownerId)
      .where(sql`${t.status} = 'pending'`),
  ],
);
