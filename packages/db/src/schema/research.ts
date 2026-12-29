import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { agentRuns } from './agents.js';
import { secrets } from './ai.js';
import { projectResources } from './knowledge.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * The owner's web search provider (M27, TDR 0036). An API key is stored encrypted in `secrets`;
 * SearXNG needs only the address of the owner's own instance.
 */
export const searchSettings = pgTable('search_settings', {
  ownerId: uuid('owner_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider', { enum: ['searxng', 'brave', 'tavily'] }).notNull(),
  baseUrl: text('base_url'),
  secretId: uuid('secret_id').references(() => secrets.id, { onDelete: 'set null' }),
  keyHint: text('key_hint'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Research repeated on a schedule (M27 · spec §15 optional scheduled monitoring). Each run is a
 * new research with the same question; the page compares its sources with the previous run's.
 */
export const researchMonitors = pgTable(
  'research_monitors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    kind: text('kind', {
      enum: ['general', 'scientific', 'technical', 'market', 'product', 'fact_check'],
    }).notNull(),
    every: text('every', { enum: ['daily', 'weekly'] }).notNull(),
    maxSteps: integer('max_steps').notNull(),
    budgetUsd: doublePrecision('budget_usd').notNull(),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull(),
    /** Why the last scheduled start did not happen, in plain words; null when it did. */
    lastError: text('last_error'),
    /** Stopped schedules stay, so earlier runs keep their comparison. */
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('research_monitors_due_idx').on(t.nextRunAt)],
);

/**
 * A piece of research (M27): the question and the report of the agent run that did it (same
 * id). Made when the research starts, or by the run's first web tool when an agent with web
 * tools runs outside the Research page.
 */
export const research = pgTable(
  'research',
  {
    runId: uuid('run_id')
      .primaryKey()
      .references(() => agentRuns.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    kind: text('kind', {
      enum: ['general', 'scientific', 'technical', 'market', 'product', 'fact_check'],
    })
      .notNull()
      .default('general'),
    /** The last report handed in (researchReportSchema), and the server's check of its quotes. */
    report: jsonb('report'),
    verification: jsonb('verification'),
    /** The schedule this research belongs to, if any. */
    monitorId: uuid('monitor_id').references(() => researchMonitors.id, { onDelete: 'set null' }),
    /** Where the owner saved it as a note (an Obsidian vault or folder of the project). */
    savedResourceId: uuid('saved_resource_id').references(() => projectResources.id, {
      onDelete: 'set null',
    }),
    savedNotePath: text('saved_note_path'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('research_owner_idx').on(t.ownerId, t.createdAt),
    index('research_monitor_idx').on(t.monitorId, t.createdAt),
  ],
);

/**
 * A public web page a research run read, kept as it was read: the text snapshot and its SHA-256
 * make the research reproducible and let the server check every quote.
 */
export const researchSources = pgTable(
  'research_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => research.runId, { onDelete: 'cascade' }),
    n: integer('n').notNull(),
    url: text('url').notNull(),
    finalUrl: text('final_url').notNull(),
    title: text('title').notNull(),
    domain: text('domain').notNull(),
    contentType: text('content_type').notNull(),
    contentHash: text('content_hash').notNull(),
    /** The readable text of the page, at most MAX_SOURCE_TEXT characters. */
    text: text('text').notNull(),
    signals: jsonb('signals').notNull(),
    rating: smallint('rating'),
    ratingReason: text('rating_reason'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('research_sources_run_n_uq').on(t.runId, t.n),
    uniqueIndex('research_sources_run_url_uq').on(t.runId, t.finalUrl),
  ],
);
