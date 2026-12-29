import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { projects } from './projects.js';
import { users } from './users.js';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/**
 * The owner's memory (Phase 10 · M57): facts and preferences, lessons from earlier work and
 * things kept from conversations. Only approved memories reach a reply or an agent, and only the
 * ones that fit the question (full-text search in English and Dutch, in Postgres).
 */
export const memories = pgTable(
  'memories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Null: everywhere; set: only for work in that project. */
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['fact', 'preference', 'lesson', 'conversation'] }).notNull(),
    text: text('text').notNull(),
    /** proposed: an agent suggested it, the owner has not kept it yet; only approved is used. */
    status: text('status', { enum: ['approved', 'proposed'] })
      .notNull()
      .default('approved'),
    /** Always sent along, whatever the question. */
    pinned: boolean('pinned').notNull().default(false),
    sourceKind: text('source_kind', {
      enum: ['user', 'agent_run', 'conversation'],
    }).notNull(),
    sourceId: uuid('source_id'),
    uses: integer('uses').notNull().default(0),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`to_tsvector('english', text) || to_tsvector('dutch', text)`,
    ),
  },
  (t) => [
    index('memories_owner_idx').on(t.ownerId, t.status),
    index('memories_search_idx').using('gin', t.searchVector),
  ],
);
