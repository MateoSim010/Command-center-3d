import {
  type AnyPgColumn,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { projects } from './projects.js';
import { users } from './users.js';

export const DECISION_STATUSES = [
  'proposed',
  'under_review',
  'approved',
  'rejected',
  'superseded',
  'deprecated',
] as const;

/**
 * Decision Registry (Phase 5 · M32, spec §6.6): what a project decided, why, and what was
 * rejected. An approved decision's content is never edited: it is superseded by a new decision
 * or deprecated, and every change is kept in `decision_events`.
 */
export const decisions = pgTable(
  'decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** The question or situation the decision answers. */
    context: text('context').notNull().default(''),
    /** What was decided. */
    decision: text('decision').notNull(),
    reasons: text('reasons').notNull().default(''),
    /** Options considered and why each was not chosen: [{ option, reason }]. */
    alternatives: jsonb('alternatives').notNull().default([]),
    status: text('status', { enum: DECISION_STATUSES }).notNull(),
    /** The decision that replaced this one. */
    supersededBy: uuid('superseded_by').references((): AnyPgColumn => decisions.id, {
      onDelete: 'set null',
    }),
    /** Who or what proposed it: the owner, or an agent run. */
    sourceKind: text('source_kind', { enum: ['user', 'agent_run'] }).notNull(),
    sourceId: uuid('source_id'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('decisions_project_idx').on(t.projectId, t.status)],
);

/** History of a decision: every status change and every edit, with who made it. */
export const decisionEvents = pgTable(
  'decision_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    decisionId: uuid('decision_id')
      .notNull()
      .references(() => decisions.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['created', 'edited', 'status'] }).notNull(),
    fromStatus: text('from_status', { enum: DECISION_STATUSES }),
    toStatus: text('to_status', { enum: DECISION_STATUSES }),
    /** Edited fields with their earlier values: { field: before }. */
    changes: jsonb('changes'),
    note: text('note'),
    actorType: text('actor_type', { enum: ['user', 'agent'] }).notNull(),
    actorId: uuid('actor_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('decision_events_decision_idx').on(t.decisionId, t.createdAt)],
);
