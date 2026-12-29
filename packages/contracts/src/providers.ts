import { z } from 'zod';
import { messageSchema } from './conversations.js';

export const providerModelSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  tier: z.enum(['frontier', 'balanced', 'fast']),
  description: z.string(),
  contextWindow: z.number().int(),
  inputPricePerMTok: z.number(),
  outputPricePerMTok: z.number(),
});
export type ProviderModel = z.infer<typeof providerModelSchema>;

export const providerConnectionSchema = z.object({
  id: z.uuid(),
  /**
   * Last four characters of the key (the key itself is never returned); for local providers,
   * the server address.
   */
  keyHint: z.string(),
  status: z.enum(['active', 'invalid']),
  lastCheckedAt: z.iso.datetime(),
});
export type ProviderConnection = z.infer<typeof providerConnectionSchema>;

export const providerSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  /**
   * What connecting asks for: an API key, a server address (local providers), or the program
   * to start (Claude Code, for a Claude subscription).
   */
  credential: z.enum(['api_key', 'url', 'command']),
  /** Runs on the user's own computer: free, and nothing leaves their network. */
  local: z.boolean(),
  defaultModel: z.string(),
  /** For local providers: the models installed right now (empty when unreachable). */
  models: z.array(providerModelSchema),
  connection: providerConnectionSchema.nullable(),
  /** Set when a connected local provider cannot be reached right now. */
  unreachable: z.string().nullable(),
});
export type Provider = z.infer<typeof providerSchema>;

export const listProvidersResponseSchema = z.object({ providers: z.array(providerSchema) });
export const providerResponseSchema = z.object({ provider: providerSchema });

export const connectProviderRequestSchema = z.union([
  z.object({
    apiKey: z.string().trim().min(8, 'That does not look like an API key').max(512),
  }),
  z.object({ baseUrl: z.url('Enter an address like http://127.0.0.1:11434').max(512) }),
  z.object({ command: z.string().trim().min(1, 'Enter the Claude Code program').max(512) }),
]);
export type ConnectProviderRequest = z.input<typeof connectProviderRequestSchema>;

export const respondRequestSchema = z.object({
  /** Omit for automatic routing (or the project default); set to override. */
  model: z.string().min(1).max(100).optional(),
  /** Include relevant notes from the project's linked folders (default on). */
  useNotes: z.boolean().default(true),
  /**
   * Answer from the web now (M46). Without it the model may still ask for a search when the
   * owner has a search service; the answering call then sees only the question and the pages.
   */
  web: z.boolean().default(false),
});
export type RespondRequest = z.input<typeof respondRequestSchema>;

/**
 * Server-sent events of POST /api/v1/conversations/:id/respond, in order:
 * `start` once, `delta` zero or more times, then exactly one of `done` or `error`.
 */
export const chatStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start'), message: messageSchema }),
  z.object({ type: z.literal('delta'), text: z.string() }),
  z.object({ type: z.literal('done'), message: messageSchema }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
    /** The stored assistant message, if one was created (keeps any partial text). */
    assistantMessage: messageSchema.nullable(),
  }),
]);
export type ChatStreamEvent = z.infer<typeof chatStreamEventSchema>;

// ── Local models (Ollama) ───────────────────────────────────────────────────────────────────

/** Ollama model names, e.g. "llama3.2:3b" or "library/qwen2.5:7b-instruct-q4_K_M". */
export const localModelNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*(:[a-zA-Z0-9._-]+)?$/, 'Not a valid model name');

export const pullModelRequestSchema = z.object({
  name: localModelNameSchema,
  /** The owner saw the download size and agreed. Required: nothing downloads without it. */
  confirmed: z.literal(true, 'Confirm the download first'),
});
export type PullModelRequest = z.input<typeof pullModelRequestSchema>;

export const modelPullSchema = z.object({
  name: z.string(),
  status: z.enum(['downloading', 'done', 'failed', 'canceled']),
  /** Ollama's step, e.g. "pulling manifest", "verifying sha256 digest". */
  detail: z.string(),
  completedBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
  error: z.string().nullable(),
  startedAt: z.iso.datetime(),
});
export type ModelPull = z.infer<typeof modelPullSchema>;

export const listModelPullsResponseSchema = z.object({ pulls: z.array(modelPullSchema) });
