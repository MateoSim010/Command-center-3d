import { boolean, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { projectResources } from './knowledge.js';
import { users } from './users.js';

/** Changing the Command Center itself (M53): which repository holds its code, and the rule. */
export const selfChangeConfig = pgTable('self_change_config', {
  ownerId: uuid('owner_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  repositoryId: uuid('repository_id').references(() => projectResources.id, {
    onDelete: 'set null',
  }),
  checkTask: text('check_task'),
  autoMerge: boolean('auto_merge').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
