import { sql } from 'drizzle-orm';
import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './users.js';

/** The owner's inbox (Phase 10 · M58): what happened and what needs them. */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', {
      enum: [
        'approval_needed',
        'task_failed',
        'task_completed',
        'schedule_failed',
        'decision_proposed',
        'memory_proposed',
        'daily_briefing',
      ],
    }).notNull(),
    priority: text('priority', { enum: ['low', 'normal', 'high', 'urgent'] })
      .notNull()
      .default('normal'),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    link: text('link'),
    /** What it is about (a task, a decision, a memory…), to mark it read once dealt with. */
    sourceType: text('source_type'),
    sourceId: uuid('source_id'),
    /** One notification per event: a second call with the same key does nothing. */
    dedupeKey: text('dedupe_key'),
    alert: boolean('alert').notNull().default(false),
    /** The alert has not gone to devices yet: quiet hours, or bundled with others (M65). */
    alertWaiting: boolean('alert_waiting').notNull().default(false),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('notifications_owner_idx').on(t.ownerId, t.createdAt),
    index('notifications_waiting_idx')
      .on(t.ownerId)
      .where(sql`${t.alertWaiting}`),
    uniqueIndex('notifications_dedupe_idx').on(t.ownerId, t.dedupeKey),
  ],
);
