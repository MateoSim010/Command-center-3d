import { jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { secrets } from './ai.js';
import { devices } from './devices.js';
import { users } from './users.js';

export const INTEGRATION_KINDS = ['mcp_http', 'mcp_local'] as const;
export const INTEGRATION_STATUSES = ['ok', 'error'] as const;

/**
 * Connections to other applications (Phase 5 · M35, spec §16). The first kind is an MCP server
 * over HTTP. `tools` is what the server offered at the last check; `permissions` is the owner's
 * choice per tool name (off, ask, allow). A tool missing from `permissions` is "ask".
 */
export const integrations = pgTable(
  'integrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind', { enum: INTEGRATION_KINDS }).notNull(),
    /** mcp_http: the server's address. */
    url: text('url'),
    /** mcp_local (M36): the computer, and the name of the MCP server set up on it. */
    deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'cascade' }),
    localServer: text('local_server'),
    /** Bearer token, encrypted in `secrets`. */
    secretId: uuid('secret_id').references(() => secrets.id, { onDelete: 'set null' }),
    /** [{ name, description, readOnly, inputSchema }] as last listed by the server. */
    tools: jsonb('tools').notNull().default([]),
    permissions: jsonb('permissions').notNull().default({}),
    status: text('status', { enum: INTEGRATION_STATUSES }).notNull(),
    lastError: text('last_error'),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('integrations_owner_name').on(t.ownerId, t.name)],
);
