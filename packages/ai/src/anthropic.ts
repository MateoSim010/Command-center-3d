import Anthropic from '@anthropic-ai/sdk';
import {
  type AgentDriver,
  type AgentToolCall,
  type ChatEvent,
  type ChatRequest,
  type ModelInfo,
  type ProviderAdapter,
  ProviderError,
} from './types.js';

/**
 * Anthropic models offered in the app. Prices are first-party list prices (USD / MTok),
 * checked 2026-12-09. Haiku 5.5 pricing applies to prompts up to 100K tokens.
 */
export const ANTHROPIC_MODELS: ModelInfo[] = [
  {
    id: 'claude-opus-5-5',
    provider: 'anthropic',
    displayName: 'Claude Opus 5.5',
    tier: 'frontier',
    contextWindow: 1_000_000,
    inputPricePerMTok: 4,
    outputPricePerMTok: 20,
    cacheReadPricePerMTok: 0.2,
    description: 'Most capable default for complex reasoning, coding and planning.',
  },
  {
    id: 'claude-sonnet-5-5',
    provider: 'anthropic',
    displayName: 'Claude Sonnet 5.5',
    tier: 'balanced',
    contextWindow: 1_000_000,
    inputPricePerMTok: 2,
    outputPricePerMTok: 10,
    cacheReadPricePerMTok: 0.1,
    description: 'Fast and capable for everyday work.',
  },
  {
    id: 'claude-haiku-5-5',
    provider: 'anthropic',
    displayName: 'Claude Haiku 5.5',
    tier: 'fast',
    contextWindow: 1_000_000,
    inputPricePerMTok: 0.1,
    outputPricePerMTok: 0.5,
    cacheReadPricePerMTok: 0.01,
    description: 'Cheapest and fastest for simple tasks.',
  },
];

/** Models with server-side refusal fallback support ("default" routing by refusal category). */
const SERVER_FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** Streaming lets long replies run without HTTP timeouts. */
const MAX_TOKENS = 64_000;

export interface AnthropicAdapterOptions {
  /** Override for tests (mock server). Defaults to the official API. */
  baseURL?: string;
  maxRetries?: number;
}

const IMAGE_REMOVED = '[An older screenshot was removed; it is out of date.]';

/** See AgentDriver.trimImages: images sit inside tool results of user messages. */
export function trimAnthropicImages(transcript: unknown[], max: number, keep: number): unknown[] {
  type Block = { type: string; content?: unknown };
  const isImage = (b: unknown) => (b as Block | null)?.type === 'image';
  const blocksOf = (m: unknown): Block[] => {
    const c = (m as { content?: unknown }).content;
    return Array.isArray(c) ? (c as Block[]) : [];
  };
  let count = 0;
  for (const m of transcript)
    for (const b of blocksOf(m))
      if (b.type === 'tool_result' && Array.isArray(b.content))
        count += (b.content as unknown[]).filter(isImage).length;
  if (count <= max) return transcript;
  let drop = count - keep;
  return transcript.map((m) => {
    if (drop <= 0) return m;
    const blocks = blocksOf(m);
    if (!blocks.some((b) => b.type === 'tool_result' && Array.isArray(b.content))) return m;
    return {
      ...(m as object),
      content: blocks.map((b) =>
        b.type === 'tool_result' && Array.isArray(b.content)
          ? {
              ...b,
              content: (b.content as unknown[]).map((part) => {
                if (!isImage(part) || drop <= 0) return part;
                drop -= 1;
                return { type: 'text', text: IMAGE_REMOVED };
              }),
            }
          : b,
      ),
    };
  });
}

export function createAnthropicAdapter(options: AnthropicAdapterOptions = {}): ProviderAdapter {
  const client = (apiKey: string) =>
    new Anthropic({
      apiKey,
      // Never fall back to ambient credentials (env vars, `ant` profiles): only the key the
      // user stored for this connection may be used.
      authToken: null,
      ...(options.baseURL !== undefined && { baseURL: options.baseURL }),
      maxRetries: options.maxRetries ?? 2,
    });

  /** Agents: one model turn with tools, appended to an append-only transcript. */
  const agent: AgentDriver = {
    start: (task) => [{ role: 'user', content: task } satisfies Anthropic.Beta.BetaMessageParam],

    results: (results) => [
      {
        role: 'user',
        // All results of a turn go back in one message (keeps parallel tool use working).
        content: results.map((r) => ({
          type: 'tool_result' as const,
          tool_use_id: r.id,
          content: r.image
            ? [
                { type: 'text' as const, text: r.content },
                {
                  type: 'image' as const,
                  source: {
                    type: 'base64' as const,
                    media_type: r.image.mediaType,
                    data: r.image.data,
                  },
                },
              ]
            : r.content,
          ...(r.isError && { is_error: true }),
        })),
      } satisfies Anthropic.Beta.BetaMessageParam,
    ],

    vision: true,
    trimImages: trimAnthropicImages,

    async turn(request) {
      const withFallback = SERVER_FALLBACK_MODELS.has(request.model);
      const tools: Anthropic.Beta.BetaTool[] = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
        // Large inputs stream as they are generated; the caller validates every input.
        eager_input_streaming: true,
      }));
      // A tool input that could not be parsed (or a dropped connection) re-issues the turn.
      for (let attempt = 0; ; attempt++) {
        let final: Anthropic.Beta.BetaMessage;
        try {
          const stream = client(request.apiKey).beta.messages.stream(
            {
              model: request.model,
              max_tokens: MAX_TOKENS,
              system: request.system,
              tools,
              messages: request.transcript as Anthropic.Beta.BetaMessageParam[],
              // The transcript only grows: cache it, so each turn re-reads it cheaply.
              cache_control: { type: 'ephemeral' },
              // Multi-step tool work benefits from more thinking than a chat reply.
              output_config: { effort: 'high' },
              ...(withFallback && { betas: [FALLBACK_BETA], fallbacks: 'default' as const }),
            },
            { ...(request.signal && { signal: request.signal }) },
          );
          final = await stream.finalMessage();
        } catch (error) {
          if (error instanceof Anthropic.APIError || request.signal?.aborted || attempt >= 2) {
            throw toProviderError(error);
          }
          continue;
        }
        if (final.stop_reason === 'refusal') {
          throw new ProviderError('refused', 'The model declined to continue this task.');
        }
        const calls: AgentToolCall[] = final.content
          .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
          .map((b) => ({ id: b.id, name: b.name, input: b.input }));
        const text = final.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('');
        return {
          // The whole content goes back unchanged (thinking blocks included).
          append: [{ role: 'assistant', content: final.content }],
          text,
          calls,
          // An input cut off at the output limit must never run.
          stop:
            final.stop_reason === 'max_tokens'
              ? 'truncated'
              : calls.length > 0
                ? 'tool_use'
                : 'done',
          model: final.model,
          usage: {
            inputTokens: final.usage.input_tokens,
            outputTokens: final.usage.output_tokens,
            cacheReadInputTokens: final.usage.cache_read_input_tokens ?? 0,
            cacheCreationInputTokens: final.usage.cache_creation_input_tokens ?? 0,
          },
        };
      }
    },
  };

  return {
    agent,
    id: 'anthropic',
    displayName: 'Anthropic',
    credential: 'api_key',
    local: false,
    models: ANTHROPIC_MODELS,
    defaultModel: 'claude-opus-5-5',

    async verifyKey(apiKey) {
      try {
        // Metadata lookup: validates the key without spending tokens.
        await client(apiKey).models.retrieve('claude-opus-5-5');
      } catch (error) {
        throw toProviderError(error);
      }
    },

    async *streamChat(request: ChatRequest): AsyncIterable<ChatEvent> {
      const withFallback = SERVER_FALLBACK_MODELS.has(request.model);
      try {
        const stream = client(request.apiKey).beta.messages.stream(
          {
            model: request.model,
            max_tokens: MAX_TOKENS,
            system: request.system,
            messages: request.messages,
            // Thinking stays at the model default (adaptive). Effort is explicit because the
            // defaults differ per model (Opus 5.5 / Haiku 5.5: medium, Sonnet 5.5: high).
            output_config: { effort: 'medium' },
            ...(withFallback && { betas: [FALLBACK_BETA], fallbacks: 'default' as const }),
          },
          { ...(request.signal && { signal: request.signal }) },
        );

        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            yield { type: 'text', text: event.delta.text };
          }
        }

        const final = await stream.finalMessage();
        if (final.stop_reason === 'refusal') {
          throw new ProviderError('refused', 'The model declined to answer this request.');
        }
        yield {
          type: 'done',
          model: final.model,
          stopReason: final.stop_reason,
          usage: {
            inputTokens: final.usage.input_tokens,
            outputTokens: final.usage.output_tokens,
            cacheReadInputTokens: final.usage.cache_read_input_tokens ?? 0,
            cacheCreationInputTokens: final.usage.cache_creation_input_tokens ?? 0,
          },
        };
      } catch (error) {
        throw toProviderError(error);
      }
    },
  };
}

/** Maps SDK errors (typed classes, most specific first) to safe, user-facing categories. */
export function toProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (error instanceof Anthropic.APIUserAbortError) {
    return new ProviderError('aborted', 'The response was stopped.');
  }
  if (error instanceof Anthropic.AuthenticationError) {
    return new ProviderError('invalid_key', 'Anthropic rejected the API key.');
  }
  if (error instanceof Anthropic.PermissionDeniedError) {
    return new ProviderError('permission', 'This API key is not allowed to use that model.');
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new ProviderError('rate_limited', 'Anthropic rate limit reached. Try again shortly.');
  }
  if (error instanceof Anthropic.BadRequestError) {
    return new ProviderError('bad_request', 'Anthropic could not process this request.');
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new ProviderError('unavailable', 'Could not reach Anthropic.');
  }
  if (error instanceof Anthropic.APIError) {
    // Mid-stream errors arrive as a generic APIError; classify by status or error type.
    const type = (error as { type?: string }).type;
    if (error.status === 529 || type === 'overloaded_error') {
      return new ProviderError('overloaded', 'Anthropic is overloaded. Try again shortly.');
    }
    if (type === 'rate_limit_error') {
      return new ProviderError('rate_limited', 'Anthropic rate limit reached. Try again shortly.');
    }
    return new ProviderError('unavailable', 'Anthropic returned an error.');
  }
  return new ProviderError('unavailable', 'Unexpected error while contacting Anthropic.');
}
