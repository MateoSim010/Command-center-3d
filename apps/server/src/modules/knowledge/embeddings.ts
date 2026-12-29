import { documentText, ProviderError, queryText, sameModel } from '@acc/ai';
import { type SemanticSearch, setEmbeddingModelRequestSchema } from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { AiService } from '../ai/service.js';
import type { AuditService } from '../audit/service.js';

const { knowledgeChunks, knowledgeDocuments, projectResources, userSettings } = schema;

/** Sections embedded per request to the local model. */
const BATCH = 32;
/** A question waits at most this long for its embedding; then words alone are used. */
const QUERY_TIMEOUT_MS = 8_000;
/** After a failure, background indexing is not retried for this long (unless asked). */
const RETRY_AFTER_MS = 60_000;

/** A pgvector literal for a query parameter. */
export const vectorParam = (v: number[]) => sql`${`[${v.join(',')}]`}::vector`;

interface Job {
  running: boolean;
  /** Asked to start while running: run once more afterwards (new sections, other model). */
  again: boolean;
  error: string | null;
  errorAt: number;
}

export type EmbeddingService = ReturnType<typeof createEmbeddingService>;

/**
 * Meaning-based search (M11): embeddings of note sections, computed in the background by the
 * owner's local Ollama model. Only a local provider is ever used, so note text stays on the
 * owner's own network. Everything works without it: search then uses words alone.
 */
export function createEmbeddingService(deps: {
  db: Database;
  audit: AuditService;
  ai: Pick<AiService, 'embedder'>;
}) {
  const { db, audit, ai } = deps;
  const jobs = new Map<string, Job>();
  const jobOf = (ownerId: string) => {
    let job = jobs.get(ownerId);
    if (!job) jobs.set(ownerId, (job = { running: false, again: false, error: null, errorAt: 0 }));
    return job;
  };

  async function modelOf(ownerId: string): Promise<string | null> {
    const [row] = await db
      .select({ model: userSettings.embeddingModel })
      .from(userSettings)
      .where(eq(userSettings.userId, ownerId))
      .limit(1);
    return row?.model ?? null;
  }

  /** The owner's sections (all projects), as a sub-select of chunk ids' resources. */
  const ownedResources = (ownerId: string) =>
    db
      .select({ id: projectResources.id })
      .from(projectResources)
      .where(eq(projectResources.ownerId, ownerId));

  async function counts(ownerId: string, model: string | null) {
    const [row] = await db
      .select({
        sections: sql<number>`count(*)::int`,
        embedded: sql<number>`(count(*) filter (where ${knowledgeChunks.embeddingModel} = ${model ?? ''}))::int`,
      })
      .from(knowledgeChunks)
      .where(inArray(knowledgeChunks.resourceId, ownedResources(ownerId)));
    return { sections: row?.sections ?? 0, embedded: row?.embedded ?? 0 };
  }

  /** Whether the chosen model can be used right now, and the means to call it. */
  async function availability(ownerId: string, model: string) {
    const embedder = await ai.embedder(ownerId);
    if (!embedder?.adapter.installedModels) return { state: 'no_ollama' as const };
    try {
      const names = await embedder.adapter.installedModels(embedder.credential);
      if (!names.some((n) => sameModel(n, model))) return { state: 'not_installed' as const };
    } catch {
      return { state: 'unreachable' as const };
    }
    return { state: 'ok' as const, embedder };
  }

  /** Embeds the owner's sections that have no embedding from `model`, a batch at a time. */
  async function backfill(
    ownerId: string,
    model: string,
    embedder: NonNullable<Awaited<ReturnType<AiService['embedder']>>>,
  ) {
    const embed = embedder.adapter.embed?.bind(embedder.adapter);
    if (!embed) return;
    for (;;) {
      // The owner may switch model or turn it off meanwhile: stop, the new choice takes over.
      if ((await modelOf(ownerId)) !== model) return;
      const rows = await db
        .select({
          id: knowledgeChunks.id,
          heading: knowledgeChunks.heading,
          content: knowledgeChunks.content,
          title: knowledgeDocuments.title,
        })
        .from(knowledgeChunks)
        .innerJoin(knowledgeDocuments, eq(knowledgeDocuments.id, knowledgeChunks.documentId))
        .where(
          and(
            inArray(knowledgeChunks.resourceId, ownedResources(ownerId)),
            sql`${knowledgeChunks.embeddingModel} is distinct from ${model}`,
          ),
        )
        .orderBy(asc(knowledgeChunks.id))
        .limit(BATCH);
      if (rows.length === 0) return;
      const vectors = await embed(
        embedder.credential,
        model,
        rows.map((r) => documentText(model, r)),
      );
      await db.transaction(async (tx) => {
        for (const [i, r] of rows.entries()) {
          await tx
            .update(knowledgeChunks)
            .set({ embedding: vectors[i] ?? null, embeddingModel: model })
            .where(eq(knowledgeChunks.id, r.id));
        }
      });
    }
  }

  /**
   * Starts embedding new or changed sections in the background, unless that is already
   * running, meaning-based search is off, or it failed a moment ago (`force` retries anyway).
   */
  function schedule(ownerId: string, force = false): void {
    const job = jobOf(ownerId);
    if (job.running) {
      job.again = true;
      return;
    }
    if (!force && job.error && Date.now() - job.errorAt < RETRY_AFTER_MS) return;
    job.running = true;
    void (async () => {
      try {
        const model = await modelOf(ownerId);
        if (!model) return;
        const ready = await availability(ownerId, model);
        if (ready.state !== 'ok') return;
        await backfill(ownerId, model, ready.embedder);
        job.error = null;
      } catch (error) {
        job.error =
          error instanceof ProviderError ? error.message : 'Could not compute the embeddings';
        job.errorAt = Date.now();
      } finally {
        job.running = false;
        if (job.again) {
          job.again = false;
          schedule(ownerId);
        }
      }
    })();
  }

  async function status(ownerId: string): Promise<SemanticSearch> {
    const model = await modelOf(ownerId);
    const { sections, embedded } = await counts(ownerId, model);
    const base = { model, sections, embedded, error: null };
    if (!model) return { ...base, state: 'off' };
    const ready = await availability(ownerId, model);
    if (ready.state !== 'ok') return { ...base, state: ready.state };
    const job = jobOf(ownerId);
    if (job.running) return { ...base, state: 'indexing' };
    if (job.error && embedded < sections) return { ...base, state: 'error', error: job.error };
    if (embedded < sections) {
      schedule(ownerId);
      return { ...base, state: 'indexing' };
    }
    return { ...base, state: 'ready' };
  }

  return {
    status,
    schedule,

    /** Chooses the embedding model, or turns meaning-based search off (dropping embeddings). */
    async setModel(ownerId: string, input: unknown): Promise<SemanticSearch> {
      const { model } = setEmbeddingModelRequestSchema.parse(input);
      await db
        .insert(userSettings)
        .values({ userId: ownerId, embeddingModel: model })
        .onConflictDoUpdate({
          target: userSettings.userId,
          set: { embeddingModel: model, updatedAt: new Date() },
        });
      // Vectors of other models are never compared; drop them so they take no space.
      await db
        .update(knowledgeChunks)
        .set({ embedding: null, embeddingModel: null })
        .where(
          and(
            inArray(knowledgeChunks.resourceId, ownedResources(ownerId)),
            model
              ? sql`${knowledgeChunks.embeddingModel} <> ${model}`
              : isNotNull(knowledgeChunks.embeddingModel),
          ),
        );
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'settings.embedding_model',
        metadata: { model },
      });
      jobOf(ownerId).error = null;
      schedule(ownerId, true);
      return status(ownerId);
    },

    /** Starts indexing again after a failure. */
    async retry(ownerId: string): Promise<SemanticSearch> {
      schedule(ownerId, true);
      return status(ownerId);
    },

    /**
     * The embedding of a question, with the model it belongs to; null when meaning-based
     * search is off or the local model does not answer in time (words are used alone then).
     */
    async embedQuery(
      ownerId: string,
      question: string,
    ): Promise<{ model: string; vector: number[] } | null> {
      const model = await modelOf(ownerId);
      if (!model) return null;
      const embedder = await ai.embedder(ownerId);
      const embed = embedder?.adapter.embed?.bind(embedder.adapter);
      if (!embedder || !embed) return null;
      try {
        const [vector] = await embed(
          embedder.credential,
          model,
          [queryText(model, question)],
          AbortSignal.timeout(QUERY_TIMEOUT_MS),
        );
        return vector ? { model, vector } : null;
      } catch {
        return null;
      }
    },
  };
}
