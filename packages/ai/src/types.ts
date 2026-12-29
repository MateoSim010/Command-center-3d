/**
 * Provider-neutral contracts (spec §7.1–7.2). The server only talks to providers through
 * ProviderAdapter, so adding a provider means adding an adapter, not changing callers.
 */

export type ProviderId = 'anthropic' | 'ollama' | 'omniroute' | 'claude-code';

export interface ModelInfo {
  id: string;
  provider: ProviderId;
  displayName: string;
  /** Rough capability tier used by routing (M4). */
  tier: 'frontier' | 'balanced' | 'fast';
  contextWindow: number;
  /** USD per million tokens (first-party list price). */
  inputPricePerMTok: number;
  outputPricePerMTok: number;
  /** Price of cache reads, USD per million tokens. */
  cacheReadPricePerMTok: number;
  description: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  /** The stored credential: an API key, or for local providers the server's base URL. */
  apiKey: string;
  model: string;
  system: string;
  messages: ChatTurn[];
  signal?: AbortSignal;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

export type ChatEvent =
  | { type: 'text'; text: string }
  | {
      type: 'done';
      /** The model that actually produced the reply (may differ after a refusal fallback). */
      model: string;
      stopReason: string | null;
      usage: TokenUsage;
    };

/** Failure categories callers can act on. Messages are safe to show to the user. */
export type ProviderErrorKind =
  | 'invalid_key'
  | 'permission'
  | 'rate_limited'
  | 'overloaded'
  | 'bad_request'
  | 'unavailable'
  | 'refused'
  | 'aborted';

export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
  ) {
    super(message);
  }
}

/** Progress of a model download, as reported by a local provider. */
export interface PullProgress {
  status: string;
  completed?: number | undefined;
  total?: number | undefined;
}

export interface ProviderAdapter {
  id: ProviderId;
  displayName: string;
  /**
   * What connecting asks for: an API key, the address of a server (local providers), or the
   * program to start (Claude Code, for a Claude subscription).
   */
  credential: 'api_key' | 'url' | 'command';
  /** Runs on the user's own hardware: no per-token cost, nothing leaves the network. */
  local: boolean;
  /** Fixed model list; empty for providers whose models are discovered (listModels). */
  models: ModelInfo[];
  defaultModel: string;
  /** Checks a credential without spending tokens. Throws ProviderError('invalid_key') if rejected. */
  verifyKey(apiKey: string): Promise<void>;
  /** Models available right now (local providers: the models installed). */
  listModels?(apiKey: string): Promise<ModelInfo[]>;
  /** Whether a model id belongs to this provider (for ids of discovered models). */
  ownsModel?(id: string): boolean;
  /** Downloads a model. Only ever called after the owner confirmed it. */
  pullModel?(
    apiKey: string,
    name: string,
    onProgress: (p: PullProgress) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  deleteModel?(apiKey: string, name: string): Promise<void>;
  /** Names of every installed model, embedding models included (local providers). */
  installedModels?(apiKey: string): Promise<string[]>;
  /**
   * Embedding vectors for `inputs`, in order, for meaning-based search. Only local providers
   * offer this, so note text never leaves the user's own network to be embedded.
   */
  embed?(
    apiKey: string,
    model: string,
    inputs: string[],
    signal?: AbortSignal,
  ): Promise<number[][]>;
  /** Streams a reply. Throws ProviderError on failure (including mid-stream). */
  streamChat(request: ChatRequest): AsyncIterable<ChatEvent>;
  /** Runs agents with tools (Phase 3); absent when the provider cannot. */
  agent?: AgentDriver;
}

// ── Agents (Phase 3) ───────────────────────────────────────────────────────────────────────

/** A tool an agent may call: name, what it does, and a JSON Schema for its input. */
export interface AgentToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AgentToolCall {
  id: string;
  name: string;
  /** Parsed input as the model produced it; validate before running. */
  input: unknown;
}

/** A picture a tool hands back to the model (a desktop screenshot, M26). */
export interface AgentToolImage {
  mediaType: 'image/jpeg' | 'image/png';
  /** Base64. */
  data: string;
}

export interface AgentToolResult {
  id: string;
  /** Plain text shown to the model. */
  content: string;
  isError: boolean;
  /** Only sent to drivers with `vision`. */
  image?: AgentToolImage;
}

/**
 * A provider's own message list for one agent run. It is only ever appended to (never edited),
 * so reasoning blocks some models require back unchanged stay intact, and caching keeps working.
 */
export type AgentTranscript = unknown[];

export interface AgentTurnRequest {
  apiKey: string;
  model: string;
  system: string;
  tools: AgentToolSpec[];
  transcript: AgentTranscript;
  signal?: AbortSignal;
}

export interface AgentTurn {
  /** Messages to append to the transcript (the assistant's turn). */
  append: unknown[];
  /** Visible text of this turn (progress notes or the final answer). */
  text: string;
  calls: AgentToolCall[];
  /** done: final answer; tool_use: run `calls` next; truncated: output limit hit. */
  stop: 'done' | 'tool_use' | 'truncated';
  model: string;
  usage: TokenUsage;
}

/** Agent support of a provider: turns with tools, in the provider's own message format. */
export interface AgentDriver {
  /** The transcript's first message: the task. */
  start(task: string): AgentTranscript;
  /** One model turn. Throws ProviderError (refusals included). */
  turn(request: AgentTurnRequest): Promise<AgentTurn>;
  /** Messages to append that carry the results of a turn's tool calls. */
  results(results: AgentToolResult[]): unknown[];
  /** The model can look at images in tool results (desktop control, M26). */
  vision?: boolean;
  /**
   * Screenshots in a transcript: when there are more than `max`, all but the newest `keep` are
   * replaced by a short note (a copy is returned). Old screens are out of date and costly to send
   * again; trimming only past `max` keeps most turns' prompt cache intact. `max` 0 removes all,
   * for storing a transcript without pictures of the owner's screen.
   */
  trimImages?(transcript: AgentTranscript, max: number, keep: number): AgentTranscript;
}
