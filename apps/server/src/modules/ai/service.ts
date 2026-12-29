import {
  type ChatTurn,
  type ModelInfo,
  normaliseClaudeCommand,
  normaliseOllamaUrl,
  type ProviderAdapter,
  ProviderError,
  type ProviderErrorKind,
  type RoutingDecision,
  RoutingError,
  routeModel,
} from '@acc/ai';
import {
  connectProviderRequestSchema,
  type ModelPull,
  type Provider,
  pullModelRequestSchema,
  localModelNameSchema,
} from '@acc/contracts';
import { type Database, schema } from '@acc/db';
import { and, eq } from 'drizzle-orm';
import { AppError } from '../../http/errors.js';
import type { AuditService } from '../audit/service.js';
import type { SecretsService } from '../secrets/service.js';

const { providerConnections } = schema;

/** Whether any of the adapters offers (or, for discovered models, could offer) this model. */
export function isKnownModel(adapters: ProviderAdapter[], id: string): boolean {
  return adapters.some((a) => a.models.some((m) => m.id === id) || a.ownsModel?.(id) === true);
}

/** Installed local models are looked up at most this often. */
const MODEL_CACHE_MS = 15_000;

interface PullJob extends ModelPull {
  controller: AbortController;
}

const toView = (job: PullJob): ModelPull => ({
  name: job.name,
  status: job.status,
  detail: job.detail,
  completedBytes: job.completedBytes,
  totalBytes: job.totalBytes,
  error: job.error,
  startedAt: job.startedAt,
});

export type AiService = ReturnType<typeof createAiService>;

/** HTTP status for provider failures surfaced through our API. */
export function providerErrorStatus(kind: ProviderErrorKind): number {
  switch (kind) {
    case 'invalid_key':
    case 'bad_request':
      return 400;
    case 'permission':
      return 403;
    case 'rate_limited':
      return 429;
    case 'refused':
      return 422;
    case 'aborted':
      return 499;
    default:
      return 502;
  }
}

/**
 * Provider registry, connections and credential access (spec §7.1–7.2). Raw API keys stay
 * inside this module: callers get a ready-to-use credential, the client only a masked hint.
 */
export function createAiService(deps: {
  db: Database;
  audit: AuditService;
  secrets: SecretsService;
  adapters: ProviderAdapter[];
}) {
  const { db, audit, secrets } = deps;
  const adapters = new Map(deps.adapters.map((a) => [a.id as string, a]));
  const modelCache = new Map<string, { at: number; models: ModelInfo[] }>();
  /** Model downloads in progress or recently finished, per owner and model name. */
  const pulls = new Map<string, Map<string, PullJob>>();

  /** The provider's models: fixed, or (local providers) what is installed right now. */
  async function modelsOf(
    ownerId: string,
    adapter: ProviderAdapter,
    credential: string,
  ): Promise<ModelInfo[]> {
    if (!adapter.listModels) return adapter.models;
    const key = `${ownerId}:${adapter.id}`;
    const cached = modelCache.get(key);
    if (cached && Date.now() - cached.at < MODEL_CACHE_MS) return cached.models;
    const models = await adapter.listModels(credential);
    modelCache.set(key, { at: Date.now(), models });
    return models;
  }
  const forgetModels = (ownerId: string, providerId: string) =>
    modelCache.delete(`${ownerId}:${providerId}`);

  const getAdapter = (providerId: string): ProviderAdapter => {
    const adapter = adapters.get(providerId);
    if (!adapter) throw new AppError(404, 'not_found', 'Unknown provider');
    return adapter;
  };

  async function getConnection(ownerId: string, providerId: string) {
    const [row] = await db
      .select()
      .from(providerConnections)
      .where(
        and(eq(providerConnections.ownerId, ownerId), eq(providerConnections.provider, providerId)),
      )
      .limit(1);
    return row ?? null;
  }

  async function describe(ownerId: string, adapter: ProviderAdapter): Promise<Provider> {
    const conn = await getConnection(ownerId, adapter.id);
    let models = adapter.models;
    let unreachable: string | null = null;
    if (adapter.listModels) {
      models = [];
      if (conn) {
        try {
          models = await modelsOf(ownerId, adapter, await secrets.reveal(ownerId, conn.secretId));
        } catch (error) {
          unreachable = error instanceof ProviderError ? error.message : 'Not reachable';
        }
      }
    }
    return {
      id: adapter.id,
      displayName: adapter.displayName,
      credential: adapter.credential,
      local: adapter.local,
      unreachable,
      defaultModel: adapter.defaultModel || (models[0]?.id ?? ''),
      models: models.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        tier: m.tier,
        description: m.description,
        contextWindow: m.contextWindow,
        inputPricePerMTok: m.inputPricePerMTok,
        outputPricePerMTok: m.outputPricePerMTok,
      })),
      connection: conn
        ? {
            id: conn.id,
            keyHint: conn.keyHint,
            status: conn.status,
            lastCheckedAt: conn.lastCheckedAt.toISOString(),
          }
        : null,
    };
  }

  const verify = async (adapter: ProviderAdapter, apiKey: string) => {
    try {
      await adapter.verifyKey(apiKey);
    } catch (error) {
      const e = error instanceof ProviderError ? error : new ProviderError('unavailable', 'Error');
      throw new AppError(
        providerErrorStatus(e.kind),
        e.kind === 'invalid_key' ? 'invalid_api_key' : 'provider_error',
        e.message,
      );
    }
  };

  return {
    async listProviders(ownerId: string): Promise<Provider[]> {
      return Promise.all([...adapters.values()].map((a) => describe(ownerId, a)));
    },

    /** Verifies the key with the provider, then stores it encrypted (replacing any old key). */
    async connect(ownerId: string, providerId: string, input: unknown): Promise<Provider> {
      const adapter = getAdapter(providerId);
      const body = connectProviderRequestSchema.parse(input);
      let apiKey: string;
      let keyHint: string;
      if (adapter.credential === 'url') {
        if (!('baseUrl' in body)) {
          throw new AppError(400, 'validation_error', 'Enter the address of the server');
        }
        try {
          apiKey = normaliseOllamaUrl(body.baseUrl);
        } catch (error) {
          throw new AppError(400, 'validation_error', (error as Error).message);
        }
        keyHint = apiKey;
      } else if (adapter.credential === 'command') {
        if (!('command' in body)) {
          throw new AppError(400, 'validation_error', 'Enter the Claude Code program');
        }
        try {
          apiKey = normaliseClaudeCommand(body.command);
        } catch (error) {
          throw new AppError(400, 'validation_error', (error as Error).message);
        }
        keyHint = apiKey;
      } else {
        if (!('apiKey' in body)) throw new AppError(400, 'validation_error', 'Enter an API key');
        apiKey = body.apiKey;
        keyHint = apiKey.slice(-4);
      }
      await verify(adapter, apiKey);
      forgetModels(ownerId, providerId);

      const existing = await getConnection(ownerId, providerId);
      await db.transaction(async (tx) => {
        const secretId = await secrets.store(ownerId, `provider:${providerId}`, apiKey, tx);
        if (existing) {
          await tx
            .update(providerConnections)
            .set({ secretId, keyHint, status: 'active', lastCheckedAt: new Date() })
            .where(eq(providerConnections.id, existing.id));
          await secrets.remove(ownerId, existing.secretId, tx);
        } else {
          await tx
            .insert(providerConnections)
            .values({ ownerId, provider: providerId, secretId, keyHint });
        }
      });
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: existing ? 'provider.key_replaced' : 'provider.connect',
        targetType: 'provider',
        targetId: providerId,
        metadata: { keyHint },
      });
      return describe(ownerId, adapter);
    },

    async disconnect(ownerId: string, providerId: string): Promise<void> {
      const adapter = getAdapter(providerId);
      const conn = await getConnection(ownerId, adapter.id);
      if (!conn) throw new AppError(404, 'not_found', 'Provider is not connected');
      // Deleting the secret cascades to the connection.
      await secrets.remove(ownerId, conn.secretId);
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'provider.disconnect',
        targetType: 'provider',
        targetId: providerId,
      });
    },

    /** Re-checks the stored key and records the result. */
    async test(ownerId: string, providerId: string): Promise<Provider> {
      const adapter = getAdapter(providerId);
      const conn = await getConnection(ownerId, adapter.id);
      if (!conn) throw new AppError(404, 'not_found', 'Provider is not connected');
      const apiKey = await secrets.reveal(ownerId, conn.secretId);
      let status: 'active' | 'invalid' = 'active';
      try {
        await adapter.verifyKey(apiKey);
      } catch (error) {
        if (!(error instanceof ProviderError) || error.kind !== 'invalid_key') {
          throw new AppError(502, 'provider_error', 'Could not reach the provider to test the key');
        }
        status = 'invalid';
      }
      await db
        .update(providerConnections)
        .set({ status, lastCheckedAt: new Date() })
        .where(eq(providerConnections.id, conn.id));
      return describe(ownerId, adapter);
    },

    /** Marks a stored key invalid after the provider rejected it during use. */
    async markInvalid(ownerId: string, providerId: string): Promise<void> {
      await db
        .update(providerConnections)
        .set({ status: 'invalid', lastCheckedAt: new Date() })
        .where(
          and(
            eq(providerConnections.ownerId, ownerId),
            eq(providerConnections.provider, providerId),
          ),
        );
    },

    /**
     * Resolves which model to use and the credential for it. M3: the requested model or the
     * provider default; M4 replaces this with routing.
     */
    /**
     * Chooses the model for a reply (spec §7.3) among the owner's connected providers and
     * returns everything needed to call it. Throws before any provider is contacted when no
     * suitable model is available.
     */
    async route(
      ownerId: string,
      input: {
        turns: ChatTurn[];
        requested?: string | undefined;
        projectDefault?: string | null;
        minTier?: ModelInfo['tier'];
        minTierReason?: string;
      },
    ): Promise<{
      adapter: ProviderAdapter;
      model: ModelInfo;
      apiKey: string;
      decision: RoutingDecision;
    }> {
      const connected: {
        adapter: ProviderAdapter;
        credential: string;
        models: ModelInfo[];
      }[] = [];
      for (const adapter of adapters.values()) {
        const conn = await getConnection(ownerId, adapter.id);
        if (!conn) continue;
        const credential = await secrets.reveal(ownerId, conn.secretId);
        let models: ModelInfo[];
        try {
          models = await modelsOf(ownerId, adapter, credential);
        } catch (error) {
          // A local server that is not running only matters if its model was asked for.
          if (input.requested && adapter.ownsModel?.(input.requested)) {
            const e = error instanceof ProviderError ? error : null;
            throw new AppError(502, 'provider_error', e?.message ?? 'Provider not reachable');
          }
          models = [];
        }
        connected.push({ adapter, credential, models });
      }
      if (connected.length === 0) {
        if (input.requested && !isKnownModel([...adapters.values()], input.requested)) {
          throw new AppError(400, 'unknown_model', 'Unknown model');
        }
        throw new AppError(
          409,
          'provider_not_connected',
          'Connect an AI provider in Settings to get replies',
        );
      }
      const available = connected.flatMap((c) => c.models);
      if (available.length === 0) {
        const local = connected.find((c) => c.adapter.local);
        throw new AppError(
          409,
          local ? 'no_local_models' : 'provider_not_connected',
          local
            ? 'No model is available. Start Ollama, or download a model in Settings.'
            : 'Connect an AI provider in Settings to get replies',
        );
      }

      let decision: RoutingDecision;
      try {
        decision = routeModel({
          models: available,
          turns: input.turns,
          requested: input.requested,
          projectDefault: input.projectDefault,
          minTier: input.minTier,
          minTierReason: input.minTierReason,
        });
      } catch (error) {
        if (error instanceof RoutingError) throw new AppError(400, error.code, error.message);
        throw error;
      }
      const chosen = connected.find((c) => c.adapter.id === decision.model.provider);
      if (!chosen) throw new Error('routed to a provider that is not connected');
      return {
        adapter: chosen.adapter,
        model: decision.model,
        apiKey: chosen.credential,
        decision,
      };
    },

    /** Whether a model id exists at one of the providers (installed or not). */
    knowsModel: (id: string) => isKnownModel([...adapters.values()], id),

    /**
     * The owner's connected local provider that can compute embeddings, with its credential;
     * null when there is none. Cloud providers are never used: note text stays local.
     */
    async embedder(
      ownerId: string,
    ): Promise<{ adapter: ProviderAdapter; credential: string } | null> {
      for (const adapter of adapters.values()) {
        if (!adapter.local || !adapter.embed) continue;
        const conn = await getConnection(ownerId, adapter.id);
        if (conn) return { adapter, credential: await secrets.reveal(ownerId, conn.secretId) };
      }
      return null;
    },

    // ── Local models ─────────────────────────────────────────────────────────────────────

    /**
     * Starts downloading a model to the owner's local provider. Requires `confirmed: true`:
     * the app only sends it after the owner saw what will be downloaded and agreed.
     */
    async startPull(ownerId: string, providerId: string, input: unknown): Promise<ModelPull> {
      const adapter = getAdapter(providerId);
      const pull = adapter.pullModel?.bind(adapter);
      if (!pull) throw new AppError(404, 'not_found', 'This provider has no downloadable models');
      const { name } = pullModelRequestSchema.parse(input);
      const conn = await getConnection(ownerId, providerId);
      if (!conn) throw new AppError(409, 'provider_not_connected', 'Connect Ollama first');
      const credential = await secrets.reveal(ownerId, conn.secretId);
      const mine = pulls.get(ownerId) ?? new Map<string, PullJob>();
      pulls.set(ownerId, mine);
      if (mine.get(name)?.status === 'downloading') {
        throw new AppError(409, 'conflict', 'This model is already downloading');
      }
      const job: PullJob = {
        name,
        status: 'downloading',
        detail: 'starting',
        completedBytes: 0,
        totalBytes: 0,
        error: null,
        startedAt: new Date().toISOString(),
        controller: new AbortController(),
      };
      mine.set(name, job);
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'provider.model_pull',
        targetType: 'provider',
        targetId: providerId,
        metadata: { model: name },
      });

      void pull(
        credential,
        name,
        (p) => {
          job.detail = p.status;
          if (p.total) job.totalBytes = p.total;
          if (p.completed !== undefined) job.completedBytes = p.completed;
        },
        job.controller.signal,
      ).then(
        () => {
          job.status = 'done';
          job.detail = 'success';
          forgetModels(ownerId, providerId);
        },
        (error: unknown) => {
          job.status = job.controller.signal.aborted ? 'canceled' : 'failed';
          job.error = job.status === 'failed' ? (error as Error).message.slice(0, 300) : null;
        },
      );
      return toView(job);
    },

    listPulls(ownerId: string): ModelPull[] {
      return [...(pulls.get(ownerId)?.values() ?? [])].map(toView);
    },

    cancelPull(ownerId: string, name: string): void {
      const job = pulls.get(ownerId)?.get(name);
      if (job?.status !== 'downloading') {
        throw new AppError(409, 'not_running', 'This model is not downloading');
      }
      job.controller.abort();
    },

    async deleteModel(ownerId: string, providerId: string, rawName: string): Promise<void> {
      const adapter = getAdapter(providerId);
      const remove = adapter.deleteModel?.bind(adapter);
      if (!remove) throw new AppError(404, 'not_found', 'This provider has no removable models');
      const name = localModelNameSchema.parse(rawName);
      const conn = await getConnection(ownerId, providerId);
      if (!conn) throw new AppError(409, 'provider_not_connected', 'Connect Ollama first');
      try {
        await remove(await secrets.reveal(ownerId, conn.secretId), name);
      } catch (error) {
        const e = error instanceof ProviderError ? error : null;
        throw new AppError(502, 'provider_error', e?.message ?? 'Could not remove the model');
      }
      forgetModels(ownerId, providerId);
      await audit.record({
        actorType: 'user',
        actorId: ownerId,
        action: 'provider.model_delete',
        targetType: 'provider',
        targetId: providerId,
        metadata: { model: name },
      });
    },
  };
}
