import { jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './users.js';

/**
 * Installed plugins (Phase 6 · M41): what each one added, so removing it takes exactly that
 * away again.
 */
export const plugins = pgTable(
  'plugins',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    version: text('version').notNull(),
    description: text('description').notNull().default(''),
    hash: text('hash').notNull(),
    /** { agents: uuid[], integrations: uuid[], workflows: { repositoryId, file }[] } */
    items: jsonb('items')
      .$type<{
        agents: string[];
        integrations: string[];
        workflows: { repositoryId: string; file: string }[];
      }>()
      .notNull(),
    installedAt: timestamp('installed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('plugins_owner_name_uq').on(t.ownerId, t.name)],
);
