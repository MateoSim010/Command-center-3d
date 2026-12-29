import { index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { devices } from './devices.js';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Result workspace (Phase 7 · M45, TDR 0051): results with their versions. Text results keep
 * their content here; file results point to a file on a paired computer, with its size and
 * SHA-256 when saved, so a change on the computer shows.
 */
export const results = pgTable(
  'results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    kind: text('kind').notNull(),
    origin: text('origin', { enum: ['generated', 'input'] }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('results_owner_idx').on(t.ownerId, t.updatedAt),
    index('results_project_idx').on(t.projectId),
  ],
);

export const resultVersions = pgTable(
  'result_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    resultId: uuid('result_id')
      .notNull()
      .references(() => results.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    content: text('content'),
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'set null' }),
    fileRoot: text('file_root'),
    filePath: text('file_path'),
    fileSize: integer('file_size'),
    fileSha256: text('file_sha256'),
    /** Where it came from: {type, id, label}. */
    source: jsonb('source').$type<{ type: string; id: string | null; label: string }>().notNull(),
    note: text('note').notNull().default(''),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('result_versions_number').on(t.resultId, t.version)],
);
