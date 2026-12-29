import {
  type AgentDriver,
  type ChatEvent,
  type ChatRequest,
  type ModelInfo,
  type ProviderAdapter,
  ProviderError,
  type TokenUsage,
} from './types.js';

/**
 * OmniRoute (https://github.com/cheaper-inference/OmniRoute): a gateway on the owner's computer
 * that forwards requests to the AI providers configured in it (for example free NVIDIA or
 * OpenRouter models) and falls back between them. The connection stores its address; the
 * models offered are the owner's OmniRoute *combos*, read from the public `/v1/combos`.
 *
 * The gateway runs locally, but the requests it forwards leave the network, so OmniRoute is a
 * cloud provider here (`local: false`). See TDR 0029.
 */

export const OMNIROUTE_DEFAULT_URL = 'http://127.0.0.1:20128';
export const OMNIROUTE_PREFIX = 'omniroute/';

/** Context assumed for a combo: OmniRoute does not report it, and a combo mixes models. */
export const OMNIROUTE_CONTEXT = 32_768;

/**
 * Sent with every request. Reasoning models such as Nemotron otherwise spend the whole output
 * budget on hidden thinking and return no text.
 */
export const OMNIROUTE_REASONING_EFFORT = 'none';

const REQUEST_TIMEOUT_MS = 10_000;

interface CombosResponse {
  data?: { name?: string; models?: { model?: string }[] }[];
}

/**
 * The owner chooses how capable a combo is by its name: `…-frontier` or `…-balanced`.
 * Without a suffix a combo is "fast", so the router only sends it short, simple requests and
 * never silently gives demanding work to free models (spec §7.3).
 */
export function comboTier(name: string): ModelInfo['tier'] {
  if (/[-_]frontier$/i.test(name)) return 'frontier';
  if (/[-_]balanced$/i.test(name)) return 'balanced';
  return 'fast';
}

function toModel(combo: NonNullable<CombosResponse['data']>[number] & { name: string }): ModelInfo {
  const inside = (combo.models ?? []).map((m) => m.model).filter(Boolean);
  return {
    id: `${OMNIROUTE_PREFIX}${combo.name}`,
    provider: 'omniroute',
    displayName: `${combo.name} (OmniRoute)`,
    tier: comboTier(combo.name),
    contextWindow: OMNIROUTE_CONTEXT,
    // What the providers behind OmniRoute charge is not known here (free tiers cost nothing).
    inputPricePerMTok: 0,
    outputPricePerMTok: 0,
    cacheReadPricePerMTok: 0,
    description:
      `OmniRoute combo${inside.length ? `: ${inside.join(', ')}` : ''}. ` +
      'Requests go to the providers configured in OmniRoute; their own terms apply.',
  };
}

const url = (base: string, path: string) => new URL(path, base.endsWith('/') ? base : `${base}/`);

function unreachable(base: string) {
  return new ProviderError(
    'unavailable',
    `OmniRoute is not reachable at ${base}. Start it (omniroute --no-open) and try again.`,
  );
}

function errorKind(status: number): ProviderError['kind'] {
  if (status === 401) return 'invalid_key';
  if (status === 403) return 'permission';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 404 || status === 422) return 'bad_request';
  if (status === 503) return 'overloaded';
  return 'unavailable';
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
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    const message = body?.error?.message ?? `OmniRoute returned HTTP ${res.status}`;
    throw new ProviderError(errorKind(res.status), `OmniRoute: ${message}`.slice(0, 300));
  }
  return res;
}

/** Reads the `data:` lines of a server-sent event stream, up to `[DONE]`. */
async function* sse(res: Response): AsyncIterable<Record<string, unknown>> {
  if (!res.body) return;
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (line: string) => {
    if (!line.startsWith('data:')) return null;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return null;
    return JSON.parse(data) as Record<string, unknown>;
  };
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const event = parse(buffer.slice(0, nl).trim());
      buffer = buffer.slice(nl + 1);
      if (event) yield event;
    }
  }
  const event = parse(buffer.trim());
  if (event) yield event;
}

interface OpenAiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

interface StreamChunk {
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: OpenAiUsage | null;
}

function toUsage(usage: OpenAiUsage | undefined): TokenUsage {
  const cached = Number(usage?.prompt_tokens_details?.cached_tokens ?? 0);
  return {
    inputTokens: Number(usage?.prompt_tokens ?? 0) - cached,
    outputTokens: Number(usage?.completion_tokens ?? 0),
    cacheReadInputTokens: cached,
    cacheCreationInputTokens: 0,
  };
}

const comboName = (model: string) =>
  model.startsWith(OMNIROUTE_PREFIX) ? model.slice(OMNIROUTE_PREFIX.length) : model;

interface ToolCall {
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface CompletionResponse {
  choices?: {
    finish_reason?: string | null;
    message?: { content?: string | null; tool_calls?: ToolCall[] };
  }[];
  usage?: OpenAiUsage;
}

function parseArguments(raw: string | undefined): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // Handed to the tool's own validation, which reports the problem to the model.
    return raw;
  }
}

/** Agents through OmniRoute: OpenAI-style function calling on `/v1/chat/completions`. */
const omnirouteAgent: AgentDriver = {
  start: (task) => [{ role: 'user', content: task }],
  results: (results) =>
    results.map((r) => ({
      role: 'tool',
      tool_call_id: r.id,
      content: r.isError ? `Error: ${r.content}` : r.content,
    })),
  async turn(request) {
    const res = await call(request.apiKey, 'v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({
        model: comboName(request.model),
        stream: false,
        reasoning_effort: OMNIROUTE_REASONING_EFFORT,
        messages: [{ role: 'system', content: request.system }, ...request.transcript],
        tools: request.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.inputSchema },
        })),
      }),
      // A turn with tools can take a while; only the run's own limits end it.
      signal: request.signal ?? new AbortController().signal,
    });
    const body = (await res.json()) as CompletionResponse;
    const choice = body.choices?.[0];
    const text = choice?.message?.content ?? '';
    const toolCalls = choice?.message?.tool_calls ?? [];
    const calls = toolCalls.map((c, i) => ({
      id: c.id ?? `call_${i}`,
      name: c.function?.name ?? '',
      input: parseArguments(c.function?.arguments),
    }));
    // Ids are filled in so each tool result can refer to its call.
    const assistant: Record<string, unknown> = { role: 'assistant', content: text };
    if (toolCalls.length > 0) {
      assistant.tool_calls = toolCalls.map((c, i) => ({
        id: c.id ?? `call_${i}`,
        type: 'function',
        function: { name: c.function?.name ?? '', arguments: c.function?.arguments ?? '{}' },
      }));
    }
    return {
      append: [assistant],
      text,
      calls,
      stop:
        choice?.finish_reason === 'length' ? 'truncated' : calls.length > 0 ? 'tool_use' : 'done',
      model: request.model,
      usage: toUsage(body.usage),
    };
  },
};

export function createOmniRouteAdapter(): ProviderAdapter {
  async function combos(base: string): Promise<ModelInfo[]> {
    const res = await call(base, 'v1/combos');
    const body = (await res.json()) as CombosResponse;
    return (body.data ?? [])
      .filter((c): c is typeof c & { name: string } => typeof c.name === 'string' && c.name !== '')
      .map(toModel)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  return {
    agent: omnirouteAgent,
    id: 'omniroute',
    displayName: 'OmniRoute (gateway)',
    credential: 'url',
    local: false,
    models: [],
    defaultModel: '',

    ownsModel: (id) => id.startsWith(OMNIROUTE_PREFIX),

    async verifyKey(base) {
      await combos(base);
    },

    listModels: combos,

    async *streamChat(request: ChatRequest): AsyncIterable<ChatEvent> {
      const res = await call(request.apiKey, 'v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({
          model: comboName(request.model),
          stream: true,
          stream_options: { include_usage: true },
          reasoning_effort: OMNIROUTE_REASONING_EFFORT,
          messages: [{ role: 'system', content: request.system }, ...request.messages],
        }),
        // The first reply of a cold provider may take a while; only Stop ends the request.
        signal: request.signal ?? new AbortController().signal,
      });
      let stopReason: string | null = null;
      let usage: OpenAiUsage | undefined;
      let received = false;
      try {
        for await (const event of sse(res)) {
          const error = event.error as { message?: string } | undefined;
          if (error) {
            throw new ProviderError(
              'unavailable',
              `OmniRoute: ${error.message ?? 'error'}`.slice(0, 300),
            );
          }
          const chunk = event as StreamChunk;
          const choice = chunk.choices?.[0];
          if (choice?.delta?.content) {
            received = true;
            yield { type: 'text', text: choice.delta.content };
          }
          if (choice?.finish_reason) stopReason = choice.finish_reason;
          if (chunk.usage) usage = chunk.usage;
        }
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        if (request.signal?.aborted)
          throw new ProviderError('aborted', 'The response was stopped.');
        throw new ProviderError('unavailable', 'The connection to OmniRoute was lost.');
      }
      // Some providers end without a finish reason; a stream with neither text nor an ending
      // is a failure, not an empty reply.
      if (stopReason === null && !received) {
        throw new ProviderError('unavailable', 'OmniRoute ended the reply unexpectedly.');
      }
      yield { type: 'done', model: request.model, stopReason, usage: toUsage(usage) };
    },
  };
}
