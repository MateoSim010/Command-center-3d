import { jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { projects } from './projects.js';
import { users } from './users.js';

/**
 * Saved workspace layouts (Phase 5 · M33, spec §5.3): an arrangement of project panels the
 * owner can apply to any project. Applying copies it; later changes stay with the project.
 */
export const workspaceLayouts = pgTable(
  'workspace_layouts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** { panels: [{ id, size, pinned, hidden }], adaptive }. */
    workspace: jsonb('workspace').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('workspace_layouts_owner_name').on(t.ownerId, t.name)],
);

/** A project's own arrangement of panels. No row: the default arrangement. */
export const projectWorkspaces = pgTable(
  'project_workspaces',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspace: jsonb('workspace').notNull(),
    /** The saved layout it was last set from, while unchanged since. */
    layoutId: uuid('layout_id').references(() => workspaceLayouts.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId] })],
);
