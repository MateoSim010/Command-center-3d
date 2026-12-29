import { integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users.js';

/** When and how many backups the server makes (Phase 6 · M37). One row per owner. */
export const backupSettings = pgTable('backup_settings', {
  ownerId: uuid('owner_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  schedule: text('schedule', { enum: ['off', 'daily', 'weekly'] })
    .notNull()
    .default('daily'),
  keep: integer('keep').notNull().default(7),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
