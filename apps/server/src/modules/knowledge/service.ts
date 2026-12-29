import { createHash } from 'node:crypto';
import {
  createResourceRequestSchema,
  documentQuerySchema,
  type DocumentSummary,
  gitStatusSchema,
  type KnowledgeDocument,
  type MessageRetrieval,
  type MessageSource,
  listFilesResultSchema,
  readFileResultSchema,
  type Resource,
  searchQuerySchema,
  type SearchHit,
  SNIPPET_MARK,
  type SyncResult,
  walkResultSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { AgentHub } from '../devices/hub.js';
import { projectNotFound } from '../projects/service.js';
import { CHUNK_VERSION, chunkNote } from './chunks.js';
import { type EmbeddingService, vectorParam } from './embeddings.js';
import { keysForPath, linkKey, parseNote } from './markdown.js';

const { projectResources, knowledgeDocuments, knowledgeChunks, devices, projects } = schema;

/** What each kind of resource indexes. */
const KIND_RULES: Record<
  Exclude<Resource['kind'], 'repository'>,
  { extensions: readonly string[]; ignore: readonly string[] }
> = {
  obsidian: { extensions: ['.md'], ignore: ['.obsidian', '.trash'] },
  folder: { extensions: ['.md', '.txt'], ignore: [] },
};

export const MAX_DOCUMENTS_PER_RESOURCE = 5000;
const READ_CONCURRENCY = 6;

const resourceNotFound = () => new AppError(404, 'resource_not_found', 'Resource not found');

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

/** Runs `fn` over `items` with at most `limit` in flight. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export type KnowledgeService = ReturnType<typeof createKnowledgeService>;

/** Limits for context retrieval: a few focused excerpts, never whole folders (spec §6.5). */
export const RETRIEVAL_LIMITS = { excerpts: 6, perNote: 2, maxChars: 7000, candidates: 40 };

/**
 * Meaning matches are kept only when they are close enough: above an absolute floor, and not
 * far behind the best one (a vector search always returns *something*, related or not).
 */
export const MEANING_LIMITS = { minSimilarity: 0.35, window: 0.2 };

/**
 * Reciprocal rank fusion: each list adds 1 / (K + rank). Robust when the two scores (word rank
 * and cosine similarity) are on different scales.
 */
const RRF_K = 60;
export function fuseRanks<T>(lists: T[][], key: (item: T) => string): { item: T; score: number }[] {
  const fused = new Map<string, { item: T; score: number }>();
  for (const list of lists) {
    list.forEach((item, rank) => {
      const k = key(item);
      const entry = fused.get(k) ?? { item, score: 0 };
      entry.score += 1 / (RRF_K + rank + 1);
      fused.set(k, entry);
    });
  }
  return [...fused.values()].sort((a, b) => b.score - a.score);
}

/** Keeps meaning matches close enough to count (see MEANING_LIMITS); input sorted best first. */
export function closeEnough<T extends { similarity: number }>(rows: T[]): T[] {
  const best = rows[0]?.similarity ?? 0;
  const floor = Math.max(MEANING_LIMITS.minSimilarity, best - MEANING_LIMITS.window);
  return rows.filter((r) => r.similarity >= floor);
}

/** An excerpt given to the model, numbered for citation. */
export interface Excerpt {
  n: number;
  title: string;
  path: string;
  heading: string | null;
  content: string;
}

/**
 * Linked project resources and their read-only index (spec §6.3–6.5). Files are only ever read
 * through the user's local agent; the index is a searchable copy, refreshed by syncing.
 */
export function createKnowledgeService(deps: {
  db: Database;
  audit: AuditService;
  hub: AgentHub;
  /** Meaning-based search (M11); without it, search and retrieval use words alone. */
  embeddings?: Pick<EmbeddingService, 'schedule' | 'embedQuery'>;
}) {
  const { db, audit, hub, embeddings } = deps;
  const syncing = new Set<string>();

  /** Replaces a note's sections (used for retrieval) and records the chunker version. */
  async function writeChunks(documentId: string, resourceId: string, content: string) {
    const chunks = chunkNote(content);
    await db.transaction(async (tx) => {
      await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.documentId, documentId));
      if (chunks.length > 0) {
        await tx
          .insert(knowledgeChunks)
          .values(chunks.map((c) => ({ ...c, documentId, resourceId })));
      }
      await tx
        .update(knowledgeDocuments)
        .set({ chunkVersion: CHUNK_VERSION })
        .where(eq(knowledgeDocuments.id, documentId));
    });
  }

  const resourceColumns = {
    id: projectResources.id,
    projectId: projectResources.projectId,
    kind: projectResources.kind,
    deviceId: projectResources.deviceId,
    deviceName: devices.name,
    root: projectResources.root,
    path: projectResources.path,
    label: projectResources.label,
    createdAt: projectResources.createdAt,
    lastSyncedAt: projectResources.lastSyncedAt,
    syncStatus: projectResources.syncStatus,
    syncMessage: projectResources.syncMessage,
    documentCount: projectResources.documentCount,
  };
  type ResourceRow = Omit<Resource, 'createdAt' | 'lastSyncedAt'> & {
    createdAt: Date;
    lastSyncedAt: Date | null;
  };
  const toResource = (r: ResourceRow): Resource => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    lastSyncedAt: r.lastSyncedAt?.toISOString() ?? null,
  });

  async function ownedResource(ownerId: string, resourceId: string) {
    const [row] = await db
      .select(resourceColumns)
      .from(projectResources)
      .innerJoin(devices, eq(devices.id, projectResources.deviceId))
      .where(and(eq(projectResources.id, resourceId), eq(projectResources.ownerId, ownerId)))
      .limit(1);
    if (!row) throw resourceNotFound();
    return row;
  }

  async function ownedProject(ownerId: string, projectId: string) {
    const [row] = await db
      .select({ id: projects.id, archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
      .limit(1);
    if (!row) throw projectNotFound();
    return row;
  }

  async function sync(ownerId: string, resourceId: string): Promise<SyncResult> {
    const resource = await ownedResource(ownerId, resourceId);
    if (resource.kind === 'repository') {
      throw new AppError(400, 'not_indexed', 'Repositories are not indexed; open them in Git');
    }
    if (syncing.has(resourceId)) {
      throw new AppError(409, 'sync_in_progress', 'This resource is already being synced');
    }
    syncing.add(resourceId);
    const device = { id: resource.deviceId, ownerId };
    const result: SyncResult = {
      added: 0,
      updated: 0,
      removed: 0,
      unchanged: 0,
      skipped: 0,
      truncated: false,
    };
    try {
      const rules = KIND_RULES[resource.kind];
      const walk = walkResultSchema.parse(
        await hub.request(
          device,
          'fs.walk',
          {
            root: resource.root,
            path: resource.path,
            extensions: rules.extensions,
            ignore: rules.ignore,
            maxFiles: MAX_DOCUMENTS_PER_RESOURCE,
          },
          60_000,
        ),
      );
      result.truncated = walk.truncated;
      const prefix = resource.path ? `${resource.path}/` : '';
      const onDisk = new Map(walk.files.map((f) => [f.path.slice(prefix.length), f]));

      const indexed = await db
        .select({
          id: knowledgeDocuments.id,
          path: knowledgeDocuments.path,
          size: knowledgeDocuments.size,
          modifiedAt: knowledgeDocuments.modifiedAt,
          contentHash: knowledgeDocuments.contentHash,
          chunkVersion: knowledgeDocuments.chunkVersion,
        })
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.resourceId, resourceId));
      const known = new Map(indexed.map((d) => [d.path, d]));

      // Gone from disk (or no longer matching): drop from the index.
      const gone = indexed.filter((d) => !onDisk.has(d.path)).map((d) => d.id);
      if (gone.length > 0 && !walk.truncated) {
        await db.delete(knowledgeDocuments).where(inArray(knowledgeDocuments.id, gone));
        result.removed = gone.length;
      }

      // Change detection: size and modification time first; content hash decides.
      const changed = [...onDisk.entries()].filter(([rel, f]) => {
        const doc = known.get(rel);
        const same =
          doc && doc.size === f.size && doc.modifiedAt.getTime() === Date.parse(f.modifiedAt);
        if (same) result.unchanged += 1;
        return !same;
      });

      await pool(changed, READ_CONCURRENCY, async ([rel, f]) => {
        let file;
        try {
          file = readFileResultSchema.parse(
            await hub.request(device, 'fs.read', { root: resource.root, path: f.path }),
          );
        } catch (err) {
          if (err instanceof AppError && err.code === 'device_offline') throw err;
          result.skipped += 1;
          return;
        }
        const contentHash = hash(file.content);
        const doc = known.get(rel);
        const modifiedAt = new Date(file.modifiedAt);
        if (doc && doc.contentHash === contentHash) {
          await db
            .update(knowledgeDocuments)
            .set({ size: file.size, modifiedAt })
            .where(eq(knowledgeDocuments.id, doc.id));
          if (doc.chunkVersion < CHUNK_VERSION) await writeChunks(doc.id, resourceId, file.content);
          result.unchanged += 1;
          return;
        }
        const note = parseNote(rel, file.content);
        const values = {
          title: note.title,
          frontmatter: note.frontmatter,
          tags: note.tags,
          links: note.links,
          content: file.content,
          contentHash,
          size: file.size,
          modifiedAt,
          indexedAt: new Date(),
        };
        const [saved] = await db
          .insert(knowledgeDocuments)
          .values({ resourceId, path: rel, ...values })
          .onConflictDoUpdate({
            target: [knowledgeDocuments.resourceId, knowledgeDocuments.path],
            set: values,
          })
          .returning({ id: knowledgeDocuments.id });
        if (saved) await writeChunks(saved.id, resourceId, file.content);
        if (doc) result.updated += 1;
        else result.added += 1;
      });

      // Notes indexed by an older chunker: redo their sections from the stored copy.
      const changedPaths = new Set(changed.map(([rel]) => rel));
      const stale = indexed.filter(
        (d) => d.chunkVersion < CHUNK_VERSION && onDisk.has(d.path) && !changedPaths.has(d.path),
      );
      for (const d of stale) {
        const [row] = await db
          .select({ content: knowledgeDocuments.content })
          .from(knowledgeDocuments)
          .where(eq(knowledgeDocuments.id, d.id));
        if (row) await writeChunks(d.id, resourceId, row.content);
      }

      const [{ count } = { count: 0 }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.resourceId, resourceId));
      const partial = result.skipped > 0 || result.truncated;
      await db
        .update(projectResources)
        .set({
          lastSyncedAt: new Date(),
          syncStatus: partial ? 'partial' : 'ok',
          syncMessage: partial
            ? [
                result.skipped > 0 ? `${result.skipped} files could not be indexed` : '',
                result.truncated ? `only the first ${MAX_DOCUMENTS_PER_RESOURCE} files` : '',
              ]
                .filter(Boolean)
                .join('; ')
            : null,
          documentCount: count,
        })
        .where(eq(projectResources.id, resourceId));
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'resource.sync',
        targetType: 'resource',
        targetId: resourceId,
        metadata: { label: resource.label, ...result },
      });
      // New and changed sections get their embeddings in the background.
      embeddings?.schedule(ownerId);
      return result;
    } catch (err) {
      await db
        .update(projectResources)
        .set({
          syncStatus: 'error',
          syncMessage: err instanceof AppError ? err.message : 'Sync failed',
        })
        .where(eq(projectResources.id, resourceId));
      throw err;
    } finally {
      syncing.delete(resourceId);
    }
  }

  return {
    async list(ownerId: string, projectId: string): Promise<Resource[]> {
      await ownedProject(ownerId, projectId);
      const rows = await db
        .select(resourceColumns)
        .from(projectResources)
        .innerJoin(devices, eq(devices.id, projectResources.deviceId))
        .where(
          and(
            eq(projectResources.projectId, projectId),
            eq(projectResources.ownerId, ownerId),
            isNull(devices.revokedAt),
          ),
        )
        .orderBy(asc(projectResources.createdAt));
      return rows.map(toResource);
    },

    /** Links a folder on a paired, online computer; checks it exists inside an allowed root. */
    async create(ownerId: string, projectId: string, input: unknown): Promise<Resource> {
      const req = createResourceRequestSchema.parse(input);
      const project = await ownedProject(ownerId, projectId);
      if (project.archivedAt) {
        throw new AppError(409, 'project_archived', 'This project is archived');
      }
      const [device] = await db
        .select({ id: devices.id })
        .from(devices)
        .where(
          and(
            eq(devices.id, req.deviceId),
            eq(devices.ownerId, ownerId),
            isNull(devices.revokedAt),
          ),
        )
        .limit(1);
      if (!device) throw new AppError(404, 'device_not_found', 'Device not found');
      // The agent checks the folder is inside an allowed root (and is a folder, or a repository).
      if (req.kind === 'repository') {
        gitStatusSchema.parse(
          await hub.request({ id: device.id, ownerId }, 'git.status', {
            root: req.root,
            path: req.path,
          }),
        );
      } else {
        listFilesResultSchema.parse(
          await hub.request({ id: device.id, ownerId }, 'fs.list', {
            root: req.root,
            path: req.path,
          }),
        );
      }
      const [row] = await db
        .insert(projectResources)
        .values({ ownerId, projectId, ...req })
        .onConflictDoNothing()
        .returning({ id: projectResources.id });
      if (!row) {
        throw new AppError(409, 'conflict', 'This folder is already linked to the project');
      }
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'resource.link',
        targetType: 'resource',
        targetId: row.id,
        metadata: { kind: req.kind, label: req.label, root: req.root, path: req.path },
      });
      return toResource(await ownedResource(ownerId, row.id));
    },

    /** Unlinks a resource and deletes its index. Files on the computer are not touched. */
    async remove(ownerId: string, resourceId: string): Promise<void> {
      const resource = await ownedResource(ownerId, resourceId);
      await db.delete(projectResources).where(eq(projectResources.id, resourceId));
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'resource.unlink',
        targetType: 'resource',
        targetId: resourceId,
        metadata: { label: resource.label },
      });
    },

    async sync(ownerId: string, resourceId: string) {
      const result = await sync(ownerId, resourceId);
      return { resource: toResource(await ownedResource(ownerId, resourceId)), result };
    },

    async documents(ownerId: string, resourceId: string): Promise<DocumentSummary[]> {
      await ownedResource(ownerId, resourceId);
      const rows = await db
        .select({
          path: knowledgeDocuments.path,
          title: knowledgeDocuments.title,
          tags: knowledgeDocuments.tags,
          modifiedAt: knowledgeDocuments.modifiedAt,
        })
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.resourceId, resourceId))
        .orderBy(asc(knowledgeDocuments.path))
        .limit(MAX_DOCUMENTS_PER_RESOURCE);
      return rows.map((r) => ({ ...r, resourceId, modifiedAt: r.modifiedAt.toISOString() }));
    },

    /** An indexed note with its resolved links and backlinks. */
    async document(
      ownerId: string,
      resourceId: string,
      query: unknown,
    ): Promise<KnowledgeDocument> {
      const { path } = documentQuerySchema.parse(query);
      const resource = await ownedResource(ownerId, resourceId);
      const [doc] = await db
        .select()
        .from(knowledgeDocuments)
        .where(
          and(eq(knowledgeDocuments.resourceId, resourceId), eq(knowledgeDocuments.path, path)),
        )
        .limit(1);
      if (!doc) throw new AppError(404, 'not_found', 'This note is not in the index');

      // Resolve outgoing links like Obsidian: exact path first, else the shortest matching name.
      const allPaths = await db
        .select({ path: knowledgeDocuments.path })
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.resourceId, resourceId));
      const byKey = new Map<string, string>();
      for (const { path: p } of allPaths.sort((a, b) => a.path.length - b.path.length)) {
        for (const key of keysForPath(p)) if (!byKey.has(key)) byKey.set(key, p);
      }
      for (const { path: p } of allPaths) byKey.set(linkKey(p), p);
      const keys = sql.join(
        keysForPath(path).map((k) => sql`${k}`),
        sql`, `,
      );
      const backlinks = await db
        .select({ path: knowledgeDocuments.path, title: knowledgeDocuments.title })
        .from(knowledgeDocuments)
        .where(
          and(
            eq(knowledgeDocuments.resourceId, resourceId),
            sql`${knowledgeDocuments.links} && ARRAY[${keys}]::text[]`,
            sql`${knowledgeDocuments.path} <> ${path}`,
          ),
        )
        .orderBy(asc(knowledgeDocuments.path))
        .limit(200);

      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'resource.read',
        targetType: 'resource',
        targetId: resourceId,
        metadata: { label: resource.label, path },
      });
      return {
        resourceId,
        resourceLabel: resource.label,
        projectId: resource.projectId,
        path: doc.path,
        title: doc.title,
        tags: doc.tags,
        modifiedAt: doc.modifiedAt.toISOString(),
        frontmatter: doc.frontmatter,
        content: doc.content,
        size: doc.size,
        indexedAt: doc.indexedAt.toISOString(),
        links: doc.links.map((target) => ({ target, path: byKey.get(target) ?? null })),
        backlinks,
      };
    },

    /**
     * Finds the sections of the project's notes most relevant to `question` (any of its words,
     * English or Dutch stems; headings weigh more). At most a few excerpts, two per note, within
     * a character budget. Nothing is read from the computer: only the synced index is used.
     */
    async retrieve(
      ownerId: string,
      projectId: string,
      question: string,
    ): Promise<{ retrieval: MessageRetrieval; excerpts: Excerpt[] }> {
      const started = performance.now();
      const done = (
        outcome: MessageRetrieval['outcome'],
        resourcesSearched: number,
        sources: MessageSource[] = [],
        excerpts: Excerpt[] = [],
        method?: MessageRetrieval['method'],
      ) => ({
        retrieval: {
          outcome,
          sources,
          resourcesSearched,
          durationMs: Math.round(performance.now() - started),
          retrievedAt: new Date().toISOString(),
          ...(method && { method }),
        },
        excerpts,
      });

      const resources = await db
        .select({ id: projectResources.id })
        .from(projectResources)
        .innerJoin(devices, eq(devices.id, projectResources.deviceId))
        .where(
          and(
            eq(projectResources.projectId, projectId),
            eq(projectResources.ownerId, ownerId),
            isNull(devices.revokedAt),
          ),
        );
      if (resources.length === 0) return done('no_resources', 0);

      const resourceIds = resources.map((r) => r.id);
      const columns = {
        id: knowledgeChunks.id,
        documentId: knowledgeChunks.documentId,
        heading: knowledgeChunks.heading,
        content: knowledgeChunks.content,
        path: knowledgeDocuments.path,
        title: knowledgeDocuments.title,
        modifiedAt: knowledgeDocuments.modifiedAt,
        resourceId: projectResources.id,
        resourceLabel: projectResources.label,
        kind: projectResources.kind,
        syncedAt: projectResources.lastSyncedAt,
        deviceName: devices.name,
      };
      // By words. Keep only words that are not stop words in either language: "the" means
      // nothing in English, but the Dutch stemmer would otherwise search for it (and "de" the
      // other way).
      const byWords = async () => {
        const [kept] = await db.execute<{ words: string }>(
          sql`select coalesce(string_agg(w, ' '), '') as words
              from unnest(regexp_split_to_array(lower(${question.slice(0, 2000)}), '[^[:alnum:]]+')) as w
              where length(w) > 1
                and numnode(plainto_tsquery('english', w)) > 0
                and numnode(plainto_tsquery('dutch', w)) > 0`,
        );
        const words = kept?.words ?? '';
        if (!words) return [];
        // Any word may match (OR), unlike the search page where all words must.
        const tsquery = sql`(replace(plainto_tsquery('english', ${words})::text, '&', '|')::tsquery || replace(plainto_tsquery('dutch', ${words})::text, '&', '|')::tsquery)`;
        const score = sql<number>`ts_rank_cd(${knowledgeChunks.searchVector}, ${tsquery}, 1)`;
        return db
          .select({ ...columns, score })
          .from(knowledgeChunks)
          .innerJoin(knowledgeDocuments, eq(knowledgeDocuments.id, knowledgeChunks.documentId))
          .innerJoin(projectResources, eq(projectResources.id, knowledgeChunks.resourceId))
          .innerJoin(devices, eq(devices.id, projectResources.deviceId))
          .where(
            and(
              inArray(knowledgeChunks.resourceId, resourceIds),
              sql`${knowledgeChunks.searchVector} @@ ${tsquery}`,
            ),
          )
          .orderBy(sql`${score} desc`, asc(knowledgeDocuments.path), asc(knowledgeChunks.ordinal))
          .limit(RETRIEVAL_LIMITS.candidates);
      };

      // By meaning: the sections whose embedding is closest to the question's.
      const byMeaning = async () => {
        const query = await embeddings?.embedQuery(ownerId, question);
        if (!query) return null;
        const distance = sql`${knowledgeChunks.embedding} <=> ${vectorParam(query.vector)}`;
        const rows = await db
          .select({ ...columns, similarity: sql<number>`1 - (${distance})` })
          .from(knowledgeChunks)
          .innerJoin(knowledgeDocuments, eq(knowledgeDocuments.id, knowledgeChunks.documentId))
          .innerJoin(projectResources, eq(projectResources.id, knowledgeChunks.resourceId))
          .innerJoin(devices, eq(devices.id, projectResources.deviceId))
          .where(
            and(
              inArray(knowledgeChunks.resourceId, resourceIds),
              eq(knowledgeChunks.embeddingModel, query.model),
            ),
          )
          .orderBy(distance, asc(knowledgeChunks.id))
          .limit(RETRIEVAL_LIMITS.candidates);
        return closeEnough(rows.map((r) => ({ ...r, similarity: Number(r.similarity) })));
      };

      const [wordRows, meaningRows] = await Promise.all([byWords(), byMeaning()]);
      const method = meaningRows ? 'words_and_meaning' : 'words';
      // One ranked list: by word rank alone, or both lists fused.
      type Row = Omit<(typeof wordRows)[number], 'score'>;
      const ranked: { row: Row; score: number }[] = meaningRows
        ? fuseRanks<Row>([wordRows, meaningRows], (r) => r.id).map(({ item, score }) => ({
            row: item,
            score,
          }))
        : wordRows.map((row) => ({ row, score: row.score }));
      if (ranked.length === 0) return done('no_matches', resources.length, [], [], method);

      const top = ranked[0]?.score || 1;
      const perNote = new Map<string, number>();
      const sources: MessageSource[] = [];
      const excerpts: Excerpt[] = [];
      let chars = 0;
      for (const { row: r, score } of ranked) {
        if (sources.length >= RETRIEVAL_LIMITS.excerpts) break;
        const used = perNote.get(r.documentId) ?? 0;
        if (used >= RETRIEVAL_LIMITS.perNote) continue;
        if (chars + r.content.length > RETRIEVAL_LIMITS.maxChars && sources.length > 0) continue;
        perNote.set(r.documentId, used + 1);
        chars += r.content.length;
        const n = sources.length + 1;
        const ratio = score / top;
        sources.push({
          n,
          resourceId: r.resourceId,
          resourceLabel: r.resourceLabel,
          // Only notes and folders are indexed; repositories have no documents.
          kind: r.kind as MessageSource['kind'],
          deviceName: r.deviceName,
          path: r.path,
          title: r.title,
          heading: r.heading,
          preview: r.content.slice(0, 240),
          modifiedAt: r.modifiedAt.toISOString(),
          syncedAt: r.syncedAt?.toISOString() ?? null,
          relevance: ratio >= 0.6 ? 'high' : ratio >= 0.3 ? 'medium' : 'low',
        });
        excerpts.push({ n, title: r.title, path: r.path, heading: r.heading, content: r.content });
      }
      return done('used', resources.length, sources, excerpts, method);
    },

    /**
     * Full-text search over indexed notes, in English and Dutch. Scoped to one project unless
     * the caller explicitly searches all projects.
     */
    async search(ownerId: string, query: unknown): Promise<SearchHit[]> {
      const q = searchQuerySchema.parse(query);
      if (q.projectId) await ownedProject(ownerId, q.projectId);
      const scope = and(
        eq(projectResources.ownerId, ownerId),
        isNull(devices.revokedAt),
        q.projectId ? eq(projectResources.projectId, q.projectId) : undefined,
      );
      const noteColumns = {
        documentId: knowledgeDocuments.id,
        resourceId: knowledgeDocuments.resourceId,
        path: knowledgeDocuments.path,
        title: knowledgeDocuments.title,
        tags: knowledgeDocuments.tags,
        modifiedAt: knowledgeDocuments.modifiedAt,
        resourceLabel: projectResources.label,
        projectId: projectResources.projectId,
        projectName: projects.name,
      };

      const byWords = async () => {
        const tsquery = sql`(websearch_to_tsquery('english', ${q.q}) || websearch_to_tsquery('dutch', ${q.q}))`;
        const score = sql<number>`ts_rank_cd(${knowledgeDocuments.searchVector}, ${tsquery})`;
        const rows = await db
          .select({
            ...noteColumns,
            score,
            snippetEn: sql<string>`ts_headline('english', left(${knowledgeDocuments.content}, 50000), ${tsquery}, ${`StartSel=${SNIPPET_MARK.start}, StopSel=${SNIPPET_MARK.end}, MaxWords=30, MinWords=12, MaxFragments=2, FragmentDelimiter=" … "`})`,
            snippetNl: sql<string>`ts_headline('dutch', left(${knowledgeDocuments.content}, 50000), ${tsquery}, ${`StartSel=${SNIPPET_MARK.start}, StopSel=${SNIPPET_MARK.end}, MaxWords=30, MinWords=12, MaxFragments=2, FragmentDelimiter=" … "`})`,
          })
          .from(knowledgeDocuments)
          .innerJoin(projectResources, eq(projectResources.id, knowledgeDocuments.resourceId))
          .innerJoin(projects, eq(projects.id, projectResources.projectId))
          .innerJoin(devices, eq(devices.id, projectResources.deviceId))
          .where(and(scope, sql`${knowledgeDocuments.searchVector} @@ ${tsquery}`))
          .orderBy(sql`${score} desc`, asc(knowledgeDocuments.path))
          .limit(q.limit);
        // Highlight with the language whose stems matched; English when both or neither did.
        return rows.map(({ snippetEn, snippetNl, ...r }) => ({
          ...r,
          snippet:
            !snippetEn.includes(SNIPPET_MARK.start) && snippetNl.includes(SNIPPET_MARK.start)
              ? snippetNl
              : snippetEn,
        }));
      };

      // By meaning: notes whose closest section is near the query; that section is the snippet.
      const byMeaning = async () => {
        const embedded = await embeddings?.embedQuery(ownerId, q.q);
        if (!embedded) return null;
        const distance = sql`${knowledgeChunks.embedding} <=> ${vectorParam(embedded.vector)}`;
        const rows = await db
          .select({
            ...noteColumns,
            similarity: sql<number>`1 - (${distance})`,
            content: knowledgeChunks.content,
          })
          .from(knowledgeChunks)
          .innerJoin(knowledgeDocuments, eq(knowledgeDocuments.id, knowledgeChunks.documentId))
          .innerJoin(projectResources, eq(projectResources.id, knowledgeChunks.resourceId))
          .innerJoin(projects, eq(projects.id, projectResources.projectId))
          .innerJoin(devices, eq(devices.id, projectResources.deviceId))
          .where(and(scope, eq(knowledgeChunks.embeddingModel, embedded.model)))
          .orderBy(distance, asc(knowledgeChunks.id))
          .limit(q.limit * 4);
        const best = new Map<string, (typeof rows)[number]>();
        for (const r of rows) if (!best.has(r.documentId)) best.set(r.documentId, r);
        return closeEnough(
          [...best.values()].map((r) => ({ ...r, similarity: Number(r.similarity) })),
        ).map(({ content, similarity, ...r }) => ({
          ...r,
          score: similarity,
          snippet: content.replace(/\s+/g, ' ').slice(0, 220),
        }));
      };

      const [wordHits, meaningHits] = await Promise.all([byWords(), byMeaning()]);
      const toHit = (
        { documentId: _id, ...r }: (typeof wordHits)[number],
        match: SearchHit['match'],
        score: number,
      ): SearchHit => ({ ...r, score, match, modifiedAt: r.modifiedAt.toISOString() });
      if (!meaningHits) return wordHits.map((h) => toHit(h, 'words', h.score));

      const inWords = new Set(wordHits.map((h) => h.documentId));
      const inMeaning = new Set(meaningHits.map((h) => h.documentId));
      // A note found both ways keeps its highlighted word snippet.
      return fuseRanks([wordHits, meaningHits], (h) => h.documentId)
        .slice(0, q.limit)
        .map(({ item, score }) => {
          const both = inWords.has(item.documentId) && inMeaning.has(item.documentId);
          const words = both ? wordHits.find((h) => h.documentId === item.documentId) : null;
          return toHit(
            words ?? item,
            both ? 'both' : inWords.has(item.documentId) ? 'words' : 'meaning',
            score,
          );
        });
    },
  };
}
