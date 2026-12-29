import { sql } from 'drizzle-orm';
import {
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { devices } from './devices.js';
import { projects } from './projects.js';
import { users } from './users.js';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/**
 * pgvector column without a fixed size: the size depends on the embedding model the owner
 * chose, so every query also filters on `embedding_model` (vectors of one model match in size).
 */
const vector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector',
  toDriver: (v) => `[${v.join(',')}]`,
  fromDriver: (v) => JSON.parse(v) as number[],
});

/**
 * A folder on a paired computer linked to a project (spec §6.4): an Obsidian vault (or part of
 * one) or a plain folder. Addressed exactly like the agent addresses files: (device, root, path).
 * Unlinking removes the index only; files on the computer are never touched.
 */
export const projectResources = pgTable(
  'project_resources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['obsidian', 'folder', 'repository'] }).notNull(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    /** Name of the allowed folder in the agent's config. */
    root: text('root').notNull(),
    /** Sub-folder inside the root, "/"-separated; "" for the whole root. */
    path: text('path').notNull().default(''),
    label: text('label').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    syncStatus: text('sync_status', { enum: ['never', 'ok', 'partial', 'error'] })
      .notNull()
      .default('never'),
    syncMessage: text('sync_message'),
    documentCount: integer('document_count').notNull().default(0),
  },
  (t) => [
    uniqueIndex('project_resources_location_uq').on(t.projectId, t.deviceId, t.root, t.path),
    index('project_resources_owner_idx').on(t.ownerId),
  ],
);

/**
 * Indexed copy of a text note in a linked resource, for search and retrieval (spec §6.5). The
 * file on the user's computer stays the source of truth; this is refreshed by syncing.
 */
export const knowledgeDocuments = pgTable(
  'knowledge_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    resourceId: uuid('resource_id')
      .notNull()
      .references(() => projectResources.id, { onDelete: 'cascade' }),
    /** Relative to the resource's folder, "/"-separated. */
    path: text('path').notNull(),
    title: text('title').notNull(),
    frontmatter: jsonb('frontmatter').$type<Record<string, unknown>>().notNull().default({}),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Link targets, normalised (lower case, no ".md"), as written: "note" or "folder/note". */
    links: text('links')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    content: text('content').notNull(),
    contentHash: text('content_hash').notNull(),
    size: integer('size').notNull(),
    modifiedAt: timestamp('modified_at', { withTimezone: true }).notNull(),
    indexedAt: timestamp('indexed_at', { withTimezone: true }).notNull().defaultNow(),
    /** Version of the chunker that produced this note's chunks; older ones are redone on sync. */
    chunkVersion: integer('chunk_version').notNull().default(0),
    /**
     * English and Dutch stems of title (weight A) and content, so a search in either language
     * finds the note. Content is capped to stay within Postgres' tsvector size limit.
     */
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('dutch', title), 'A') || to_tsvector('english', left(content, 200000)) || to_tsvector('dutch', left(content, 200000))`,
    ),
  },
  (t) => [
    uniqueIndex('knowledge_documents_resource_path_uq').on(t.resourceId, t.path),
    index('knowledge_documents_search_idx').using('gin', t.searchVector),
    index('knowledge_documents_links_idx').using('gin', t.links),
  ],
);

/**
 * Sections of an indexed note (split by heading, then by paragraph), searched to give the model
 * relevant excerpts instead of whole notes (spec §6.5 "never load the entire vault").
 */
export const knowledgeChunks = pgTable(
  'knowledge_chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => knowledgeDocuments.id, { onDelete: 'cascade' }),
    resourceId: uuid('resource_id')
      .notNull()
      .references(() => projectResources.id, { onDelete: 'cascade' }),
    ordinal: integer('ordinal').notNull(),
    /** Heading path of the section, "A › B"; null for text before the first heading. */
    heading: text('heading'),
    content: text('content').notNull(),
    /** Meaning of the section (M11), from the owner's local embedding model; null until done. */
    embedding: vector('embedding'),
    /** The model that produced `embedding`; only vectors of the current model are compared. */
    embeddingModel: text('embedding_model'),
    searchVector: tsvector('search_vector').generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(heading, '')), 'A') || setweight(to_tsvector('dutch', coalesce(heading, '')), 'A') || to_tsvector('english', content) || to_tsvector('dutch', content)`,
    ),
  },
  (t) => [
    uniqueIndex('knowledge_chunks_document_ordinal_uq').on(t.documentId, t.ordinal),
    index('knowledge_chunks_resource_idx').on(t.resourceId),
    index('knowledge_chunks_search_idx').using('gin', t.searchVector),
  ],
);
