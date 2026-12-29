import { jsonb, boolean, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Stored lowercased; uniqueness is enforced on this column. */
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  'sessions',
  {
    /** SHA-256 hash (hex) of the session token. The raw token is never stored. */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    ip: text('ip'),
    userAgent: text('user_agent'),
  },
  (t) => [index('sessions_user_id_idx').on(t.userId)],
);

/** Per-user preferences (spec §5.1 theme, §5.3 languages). One row per user, created on demand. */
export const userSettings = pgTable('user_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  theme: text('theme', { enum: ['dark', 'light', 'system'] })
    .notNull()
    .default('dark'),
  language: text('language', { enum: ['en', 'nl', 'de'] })
    .notNull()
    .default('en'),
  /** The assistant's name, personality and the owner's wishes for its tone (M49). */
  assistantName: text('assistant_name').notNull().default('Jarvis'),
  personality: text('personality', { enum: ['butler', 'friendly', 'plain'] })
    .notNull()
    .default('butler'),
  personaNotes: text('persona_notes').notNull().default(''),
  /** Local (Ollama) embedding model for meaning-based search; null: off (M11). */
  embeddingModel: text('embedding_model'),
  /** Plans whose steps only read start without approval (M54). */
  autoStartPlans: boolean('auto_start_plans').notNull().default(true),
  /** Replies and agents get the memories that fit (M57). */
  useMemory: boolean('use_memory').notNull().default(true),
  /** Per notification kind: off, inbox or alert (M58); missing kinds use the defaults. */
  notify: jsonb('notify').$type<Record<string, string>>().notNull().default({}),
  /** When the owner last marked the briefing seen (M59): the next one starts there. */
  briefingSeenAt: timestamp('briefing_seen_at', { withTimezone: true }),
  /** The daily briefing (M64): "HH:MM" in its time zone (null: off), spoken or not. */
  dailyBriefingTime: text('daily_briefing_time'),
  dailyBriefingTimeZone: text('daily_briefing_time_zone'),
  dailyBriefingSpeak: boolean('daily_briefing_speak').notNull().default(true),
  /** The owner's local date it was last sent on, so it comes once a day. */
  dailyBriefingLast: text('daily_briefing_last'),
  /** Quiet hours (M65): "HH:MM" to "HH:MM" in their time zone; no start: none. */
  quietFrom: text('quiet_from'),
  quietUntil: text('quiet_until'),
  quietTimeZone: text('quiet_time_zone'),
  /** When an alert last went to devices, so the next ones shortly after it go together. */
  alertsSentAt: timestamp('alerts_sent_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
