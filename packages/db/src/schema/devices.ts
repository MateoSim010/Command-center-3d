import { sql } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { conversations } from './projects.js';
import { users } from './users.js';

/**
 * A paired program on the owner's computer: a local agent (spec §10.2) or a voice satellite
 * (TDR 0030). It authenticates with a random token; only its SHA-256 hash is stored. Removing a
 * device sets revoked_at, which rejects the token at once. Each kind may only open its own
 * connection.
 */
export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['agent', 'voice'] })
      .notNull()
      .default('agent'),
    /** Voice satellites: the inbox conversation their spoken requests and replies go to. */
    voiceConversationId: uuid('voice_conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    platform: text('platform', { enum: ['win32', 'darwin', 'linux', 'other'] }).notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    index('devices_owner_idx')
      .on(t.ownerId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

/** One-time pairing codes, valid for a few minutes. Only the hash of the code is stored. */
export const devicePairingCodes = pgTable('device_pairing_codes', {
  codeHash: text('code_hash').primaryKey(),
  ownerId: uuid('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
