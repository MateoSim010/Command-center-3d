import { boolean, date, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { secrets } from './ai.js';
import { projects } from './projects.js';
import { users } from './users.js';

export const MARKETING_CHANNELS = [
  'linkedin',
  'google',
  'website',
  'email',
  'print',
  'other',
] as const;
export const MARKETING_ITEM_STATUSES = ['idea', 'draft', 'approved', 'posted'] as const;

/**
 * The owner's marketing setup (TDR 0032): which project holds the marketing agents and
 * workflows, and the connection to the product whose numbers the Marketing page shows. The
 * connection token is stored encrypted in `secrets`; only its SHA-256 is kept here, to show the
 * owner what the product must recognise.
 */
export const marketingSettings = pgTable('marketing_settings', {
  ownerId: uuid('owner_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
  /** Null until the owner enters their product's address: nothing is asked before that. */
  statsUrl: text('stats_url'),
  tokenSecretId: uuid('token_secret_id').references(() => secrets.id, { onDelete: 'set null' }),
  tokenHash: text('token_hash'),
  /** Agents may read the product's numbers (M55); off until the owner allows it. */
  agentsReadNumbers: boolean('agents_read_numbers').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One piece of marketing: a post, article, e-mail or print item, from idea to posted. Nothing
 * here is published by the Command Center; "posted" is what the owner marks after posting it.
 */
export const marketingItems = pgTable(
  'marketing_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    channel: text('channel', { enum: MARKETING_CHANNELS }).notNull(),
    status: text('status', { enum: MARKETING_ITEM_STATUSES }).notNull().default('idea'),
    plannedFor: date('planned_for', { mode: 'string' }),
    body: text('body').notNull().default(''),
    notes: text('notes').notNull().default(''),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('marketing_items_owner_idx').on(t.ownerId, t.plannedFor)],
);
