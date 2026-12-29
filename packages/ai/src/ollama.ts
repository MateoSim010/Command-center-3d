import {
  type AgentDriver,
  type ChatEvent,
  type ChatRequest,
  type ModelInfo,
  type ProviderAdapter,
  ProviderError,
  type PullProgress,
} from './types.js';

/**
 * Ollama (https://ollama.com): AI models running on the user's own computer. The connection
 * stores the address of the Ollama server instead of an API key; models are whatever is
 * installed there, and new ones are downloaded only when the owner confirms it.
 */

export const OLLAMA_DEFAULT_URL = 'http://127.0.0.1:11434';
export const OLLAMA_PREFIX = 'ollama/';

/**
 * Context window requested from Ollama for every chat. Ollama's own default is small; this
 * fits a conversation plus project notes, at a memory cost most computers can carry.
 */
export const OLLAMA_CONTEXT = 8192;

const REQUEST_TIMEOUT_MS = 10_000;
const EMBED_TIMEOUT_MS = 120_000;

interface TagsResponse {
  models?: {
    name: string;
    size?: number;
    details?: { parameter_size?: string; family?: string; quantization_level?: string };
  }[];
}

/** "3.2B" → 3.2, "270M" → 0.27; null when unknown. */
export function parameterBillions(size: string | undefined): number | null {
  const m = /^([\d.]+)\s*([BMK])$/i.exec(size?.trim() ?? '');
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'B').toUpperCase();
  return unit === 'B' ? n : unit === 'M' ? n / 1000 : n / 1_000_000;
}

/** Local models are never "frontier": small ones are fast, larger ones balanced. */
export function localTier(billions: number | null): ModelInfo['tier'] {
  return billions !== null && billions <= 4 ? 'fast' : 'balanced';
}

function toModel(m: NonNullable<TagsResponse['models']>[number]): ModelInfo {
  const params = m.details?.parameter_size;
  const sizeGb = m.size ? ` · ${(m.size / 1e9).toFixed(1)} GB` : '';
  return {
    id: `${OLLAMA_PREFIX}${m.name}`,
    provider: 'ollama',
    displayName: `${m.name} (local)`,
    tier: localTier(parameterBillions(params)),
    contextWindow: OLLAMA_CONTEXT,
    inputPricePerMTok: 0,
    outputPricePerMTok: 0,
    cacheReadPricePerMTok: 0,
    description: `Runs on your computer${params ? ` · ${params} parameters` : ''}${sizeGb}. Free; nothing leaves your network.`,
  };
}

const url = (base: string, path: string) => new URL(path, base.endsWith('/') ? base : `${base}/`);

function unreachable(base: string) {
  return new ProviderError(
    'unavailable',
    `Ollama is not reachable at ${base}. Start Ollama on this computer and try again.`,
  );
}

async function call(base: string, path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url(base, path), {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { 'content-type': 'application/json', ...init.headers },
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError' && init.signal?.aborted) {
      throw new ProviderError('aborted', 'The response was stopped.');
    }
    throw unreachable(base);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    const message = body?.error ?? `Ollama returned HTTP ${res.status}`;
    throw new ProviderError(
      res.status === 404 || res.status === 400 ? 'bad_request' : 'unavailable',
      `Ollama: ${message}`.slice(0, 300),
    );
  }
  return res;
}

/** Reads a newline-delimited JSON stream. */
async function* ndjson(res: Response): AsyncIterable<Record<string, unknown>> {
  if (!res.body) return;
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) yield JSON.parse(line) as Record<string, unknown>;
    }
  }
  const rest = buffer.trim();
  if (rest) yield JSON.parse(rest) as Record<string, unknown>;
}

/** Only plain http(s) addresses are accepted for the Ollama server. */
export function normaliseOllamaUrl(input: string): string {
  const u = new URL(input.trim());
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new ProviderError('invalid_key', 'Use an http:// or https:// address');
  }
  if (u.username || u.password) {
    throw new ProviderError('invalid_key', 'The address may not contain a user name or password');
  }
  return u.origin;
}

interface OllamaChatResponse {
  message?: {
    content?: string;
    tool_calls?: { function?: { name?: string; arguments?: unknown } }[];
  };
  model?: string;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
}

/** Agents on a local model (models with tool support, e.g. qwen2.5 or llama3.1+). */
const ollamaAgent: AgentDriver = {
  start: (task) => [{ role: 'user', content: task }],
  results: (results) =>
    results.map((r) => ({
      role: 'tool',
      content: r.isError ? `Error: ${r.content}` : r.content,
    })),
  async turn(request) {
    const name = request.model.slice(OLLAMA_PREFIX.length);
    const res = await call(request.apiKey, 'api/chat', {
      method: 'POST',
      body: JSON.stringify({
        model: name,
        stream: false,
        messages: [{ role: 'system', content: request.system }, ...request.transcript],
        tools: request.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.inputSchema },
        })),
        options: { num_ctx: OLLAMA_CONTEXT },
      }),
      signal: request.signal ?? new AbortController().signal,
    });
    const body = (await res.json()) as OllamaChatResponse;
    const text = body.message?.content ?? '';
    // Ollama gives tool calls no ids; number them within the turn.
    const calls = (body.message?.tool_calls ?? []).map((c, i) => ({
      id: `call_${i}`,
      name: c.function?.name ?? '',
      input: c.function?.arguments ?? {},
    }));
    return {
      append: [{ role: 'assistant', content: text, tool_calls: body.message?.tool_calls ?? [] }],
      text,
      calls,
      stop: body.done_reason === 'length' ? 'truncated' : calls.length > 0 ? 'tool_use' : 'done',
      model: request.model,
      usage: {
        inputTokens: Number(body.prompt_eval_count ?? 0),
        outputTokens: Number(body.eval_count ?? 0),
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
    };
  },
};

export function createOllamaAdapter(): ProviderAdapter {
  return {
    agent: ollamaAgent,
    id: 'ollama',
    displayName: 'Ollama (local models)',
    credential: 'url',
    local: true,
    models: [],
    defaultModel: '',

    ownsModel: (id) => id.startsWith(OLLAMA_PREFIX),

    async verifyKey(base) {
      await call(base, 'api/version');
    },

    async listModels(base) {
      const res = await call(base, 'api/tags');
      const body = (await res.json()) as TagsResponse;
      return (body.models ?? [])
        .filter((m) => !/embed/i.test(m.name) && !/bert/i.test(m.details?.family ?? ''))
        .map(toModel)
        .sort((a, b) => a.id.localeCompare(b.id));
    },

    async pullModel(base, name, onProgress, signal) {
      const res = await call(base, 'api/pull', {
        method: 'POST',
        body: JSON.stringify({ model: name, stream: true }),
        // Downloads take minutes; only the caller's signal ends them.
        signal: signal ?? new AbortController().signal,
      });
      for await (const event of ndjson(res)) {
        if (typeof event.error === 'string') {
          throw new ProviderError('bad_request', `Ollama: ${event.error}`.slice(0, 300));
        }
        const progress: PullProgress = {
          status: typeof event.status === 'string' ? event.status : '',
        };
        if (typeof event.completed === 'number') progress.completed = event.completed;
        if (typeof event.total === 'number') progress.total = event.total;
        onProgress(progress);
      }
    },

    async installedModels(base) {
      const res = await call(base, 'api/tags');
      const body = (await res.json()) as TagsResponse;
      return (body.models ?? []).map((m) => m.name);
    },

    async embed(base, model, inputs, signal) {
      if (inputs.length === 0) return [];
      const res = await call(base, 'api/embed', {
        method: 'POST',
        // Inputs longer than the model's window are cut, not refused.
        body: JSON.stringify({ model, input: inputs, truncate: true }),
        // The first call loads the model, which can take a while on a slow disk.
        signal: signal ?? AbortSignal.timeout(EMBED_TIMEOUT_MS),
      });
      const body = (await res.json()) as { embeddings?: unknown };
      const vectors = body.embeddings;
      if (
        !Array.isArray(vectors) ||
        vectors.length !== inputs.length ||
        !vectors.every((v) => Array.isArray(v) && v.length > 0 && v.every(Number.isFinite))
      ) {
        throw new ProviderError('unavailable', 'Ollama returned no usable embeddings.');
      }
      return vectors as number[][];
    },

    async deleteModel(base, name) {
      await call(base, 'api/delete', { method: 'DELETE', body: JSON.stringify({ model: name }) });
    },

    async *streamChat(request: ChatRequest): AsyncIterable<ChatEvent> {
      const name = request.model.slice(OLLAMA_PREFIX.length);
      const res = await call(request.apiKey, 'api/chat', {
        method: 'POST',
        body: JSON.stringify({
          model: name,
          stream: true,
          messages: [{ role: 'system', content: request.system }, ...request.messages],
          options: { num_ctx: OLLAMA_CONTEXT },
        }),
        // A local model may take a while to load; only Stop ends the request.
        signal: request.signal ?? new AbortController().signal,
      });
      try {
        for await (const event of ndjson(res)) {
          if (typeof event.error === 'string') {
            throw new ProviderError('unavailable', `Ollama: ${event.error}`.slice(0, 300));
          }
          const message = event.message as { content?: string } | undefined;
          if (message?.content) yield { type: 'text', text: message.content };
          if (event.done === true) {
            yield {
              type: 'done',
              model: request.model,
              stopReason: typeof event.done_reason === 'string' ? event.done_reason : null,
              usage: {
                inputTokens: Number(event.prompt_eval_count ?? 0),
                outputTokens: Number(event.eval_count ?? 0),
                cacheReadInputTokens: 0,
                cacheCreationInputTokens: 0,
              },
            };
            return;
          }
        }
        throw new ProviderError('unavailable', 'Ollama ended the reply unexpectedly.');
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        if (request.signal?.aborted)
          throw new ProviderError('aborted', 'The response was stopped.');
        throw new ProviderError('unavailable', 'The connection to Ollama was lost.');
      }
    },
  };
}
