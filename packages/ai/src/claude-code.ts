import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  type AgentDriver,
  type AgentToolCall,
  type AgentToolResult,
  type AgentToolSpec,
  type AgentTranscript,
  type AgentTurn,
  type AgentTurnRequest,
  type ChatEvent,
  type ChatRequest,
  type ChatTurn,
  type ModelInfo,
  type ProviderAdapter,
  ProviderError,
  type ProviderErrorKind,
  type TokenUsage,
} from './types.js';

/**
 * Claude through the owner's own Claude subscription (Pro or Max): the server runs the Claude
 * Code program (`claude -p`) that the owner installed and signed in to on this computer, so
 * replies count against the subscription's limits instead of an API key's per-token bill.
 *
 * Only for the owner's own use on their own computer: a subscription sign-in may not be offered
 * to other people through an app. See TDR 0033.
 *
 * Agents (TDR 0034): Claude Code's own tools stay off. Each agent turn is one `claude -p` run
 * that answers with structured output (`--json-schema`): a note and the tool calls it wants.
 * This app runs those calls itself, with its own permissions, approvals and audit, exactly as
 * for the other providers, and sends the results in the next turn.
 */

export const CLAUDE_CODE_PREFIX = 'claude-code/';
export const CLAUDE_CODE_DEFAULT_COMMAND = 'claude';

/** Claude Code's model aliases always mean the latest model of each family. */
const FAMILIES = [
  { alias: 'opus', name: 'Opus', tier: 'frontier' },
  { alias: 'sonnet', name: 'Sonnet', tier: 'balanced' },
  { alias: 'haiku', name: 'Haiku', tier: 'fast' },
] as const;

/** Assumed context: what every current model holds, kept low so long chats route elsewhere. */
export const CLAUDE_CODE_CONTEXT = 200_000;

export const CLAUDE_CODE_MODELS: ModelInfo[] = FAMILIES.map((f) => ({
  id: `${CLAUDE_CODE_PREFIX}${f.alias}`,
  provider: 'claude-code',
  displayName: `Claude ${f.name} (subscription)`,
  tier: f.tier,
  contextWindow: CLAUDE_CODE_CONTEXT,
  // Paid by the subscription, not per token.
  inputPricePerMTok: 0,
  outputPricePerMTok: 0,
  cacheReadPricePerMTok: 0,
  description:
    `The latest Claude ${f.name}, through your Claude subscription (Claude Code on this ` +
    'computer). Counts against the subscription’s usage limits.',
}));

const VERIFY_TIMEOUT_MS = 20_000;

/**
 * The stored "credential" is the program to start. Only Claude Code itself is accepted: the
 * name `claude`, or a full path to a file named `claude` or `claude.exe`. It is started
 * without a shell, so nothing in it is interpreted.
 */
export function normaliseClaudeCommand(input: string): string {
  const command = input.trim();
  if (command === '') throw new Error('Enter the Claude Code program, usually: claude');
  // Windows and Unix paths alike, whatever system the server runs on.
  const name = (command.split(/[\\/]/).pop() ?? '').toLowerCase();
  const absolute = win32.isAbsolute(command) || posix.isAbsolute(command);
  const valid =
    (name === 'claude' || name === 'claude.exe') && (absolute || command.toLowerCase() === name);
  if (!valid) {
    throw new Error('Enter "claude" or the full path to claude.exe');
  }
  return command;
}

/**
 * Environment for Claude Code: settings that would send it to an API key or another
 * provider are removed, so it always uses the subscription it is signed in with.
 */
export function subscriptionEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith('ANTHROPIC_') || key.startsWith('CLAUDE_CODE_USE_')) continue;
    clean[key] = value;
  }
  return clean;
}

/**
 * Claude Code takes one prompt, so earlier turns are written into it. The prompt never starts
 * with the owner's text, so a message such as "/clear" is not run as a Claude Code command.
 */
export function conversationPrompt(messages: ChatTurn[]): string {
  const turns = messages.map((m) => `<${m.role}>\n${m.content}\n</${m.role}>`).join('\n');
  return (
    'The conversation so far, oldest first:\n<conversation>\n' +
    `${turns}\n</conversation>\n\n` +
    'Write the assistant’s next reply to the last user message. Reply with the text only.'
  );
}

export interface SpawnedProcess {
  stdin: { end(data: string): void } | null;
  stdout: AsyncIterable<Buffer | string> | null;
  stderr: AsyncIterable<Buffer | string> | null;
  kill(): boolean;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: (code: number | null) => void): unknown;
}

export type SpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => SpawnedProcess;

const defaultSpawn: SpawnFn = (command, args, options) =>
  nodeSpawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

function errorKind(status: number | undefined): ProviderErrorKind {
  if (status === 401) return 'invalid_key';
  if (status === 403) return 'permission';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 404) return 'bad_request';
  if (status === 529 || status === 503) return 'overloaded';
  return 'unavailable';
}

const notFound = (command: string) =>
  new ProviderError(
    'unavailable',
    `Claude Code (${command}) was not found on this computer. Install it from claude.com/claude-code.`,
  );

/** Lines of the process's output, as they arrive. */
async function* lines(stream: AsyncIterable<Buffer | string>): AsyncIterable<string> {
  let buffer = '';
  for await (const chunk of stream) {
    buffer += chunk.toString();
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) yield line;
    }
  }
  if (buffer.trim()) yield buffer.trim();
}

async function collect(stream: AsyncIterable<Buffer | string> | null): Promise<string> {
  if (!stream) return '';
  let text = '';
  for await (const chunk of stream) text += chunk.toString();
  return text;
}

interface CliUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

const toUsage = (u: CliUsage | undefined): TokenUsage => ({
  inputTokens: Number(u?.input_tokens ?? 0),
  outputTokens: Number(u?.output_tokens ?? 0),
  cacheReadInputTokens: Number(u?.cache_read_input_tokens ?? 0),
  cacheCreationInputTokens: Number(u?.cache_creation_input_tokens ?? 0),
});

interface CliEvent {
  type?: string;
  event?: {
    type?: string;
    message?: { model?: string };
    delta?: { type?: string; text?: string };
  };
  rate_limit_info?: { status?: string; rateLimitType?: string };
  is_error?: boolean;
  result?: string;
  stop_reason?: string | null;
  api_error_status?: number | null;
  usage?: CliUsage;
}

// ── Agents (TDR 0034) ──────────────────────────────────────────────────────────────────────

/** This adapter's own transcript: plain records, written into each turn's prompt as JSON. */
type AgentEntry =
  | { type: 'task'; text: string }
  | { type: 'assistant'; text: string; calls: AgentToolCall[] }
  | { type: 'tool_results'; results: AgentToolResult[] };

/** JSON for inside the prompt: `<` is escaped, so no text can close a tag of the prompt. */
const promptJson = (value: unknown) => JSON.stringify(value, null, 1).replace(/</g, '\\u003c');

/** The structured reply of one turn: a note, and the tool calls (only tools of this run). */
export function agentReplySchema(tools: AgentToolSpec[]): Record<string, unknown> {
  const call =
    tools.length > 0
      ? {
          type: 'object',
          properties: {
            name: { type: 'string', enum: tools.map((t) => t.name) },
            input: { type: 'object' },
          },
          required: ['name', 'input'],
          additionalProperties: false,
        }
      : { type: 'object' };
  return {
    type: 'object',
    properties: {
      text: { type: 'string' },
      calls: tools.length > 0 ? { type: 'array', items: call } : { type: 'array', maxItems: 0 },
    },
    required: ['text', 'calls'],
    additionalProperties: false,
  };
}

/**
 * The prompt of one agent turn. It starts with fixed text (never with the task, so a task such
 * as "/clear" is not a Claude Code command), lists the tools and gives the run so far as JSON.
 */
export function agentPrompt(tools: AgentToolSpec[], transcript: AgentTranscript): string {
  const toolText =
    tools.length > 0
      ? 'Tools you can use, with the JSON Schema of their input:\n<tools>\n' +
        `${promptJson(tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })))}\n</tools>\n\n`
      : 'There are no tools in this run: leave `calls` empty.\n\n';
  return (
    'You work as an agent of the AI Command Center. You cannot run tools yourself in this ' +
    'session: the Command Center runs them for you, within the owner’s permissions, and asks ' +
    'the owner where needed.\n\n' +
    'Answer with a JSON object with `text` and `calls`:\n' +
    '- To use tools, list them in `calls`, each with the tool’s `name` and an `input` that ' +
    'matches its schema. You may list several; their results come back in the next message.\n' +
    '- Use `text` for a short note on what you are doing.\n' +
    '- When the task is done, or you cannot go on, leave `calls` empty and put your final ' +
    'answer in `text`.\n\n' +
    toolText +
    'The run so far, oldest first (the task, your earlier replies and the tool results):\n' +
    `<run>\n${promptJson(transcript)}\n</run>\n\n` +
    'Write your next reply.'
  );
}

interface CliJsonResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  stop_reason?: string | null;
  api_error_status?: number | null;
  usage?: CliUsage;
  modelUsage?: Record<string, unknown>;
  structured_output?: unknown;
}

export function createClaudeCodeAdapter(options: { spawn?: SpawnFn } = {}): ProviderAdapter {
  const spawn = options.spawn ?? defaultSpawn;

  /** Starts Claude Code in an empty folder, so no project instructions are read. */
  const run = (command: string, args: string[], dir: string): SpawnedProcess =>
    spawn(command, args, { cwd: dir, env: subscriptionEnv(process.env) });

  /** Resolves when the process has ended; rejects when it could not be started. */
  function ended(child: SpawnedProcess, command: string): Promise<number | null> {
    return new Promise((resolve, reject) => {
      child.on('error', (error) =>
        reject((error as NodeJS.ErrnoException).code === 'ENOENT' ? notFound(command) : error),
      );
      child.on('close', resolve);
    });
  }

  function createAgentDriver(): AgentDriver {
    return {
      start: (task) => [{ type: 'task', text: task } satisfies AgentEntry],

      results: (results) => [{ type: 'tool_results', results } satisfies AgentEntry],

      async turn(request: AgentTurnRequest): Promise<AgentTurn> {
        const command = request.apiKey;
        const alias = request.model.startsWith(CLAUDE_CODE_PREFIX)
          ? request.model.slice(CLAUDE_CODE_PREFIX.length)
          : request.model;
        if (request.signal?.aborted) throw new ProviderError('aborted', 'The run was stopped.');
        const dir = await mkdtemp(join(tmpdir(), 'acc-claude-'));
        const systemFile = join(dir, 'system.md');
        await writeFile(systemFile, request.system, 'utf8');
        const child = run(
          command,
          [
            '-p',
            '--output-format',
            'json',
            '--model',
            alias,
            '--system-prompt-file',
            systemFile,
            '--json-schema',
            JSON.stringify(agentReplySchema(request.tools)),
            '--tools',
            '',
            '--strict-mcp-config',
            '--setting-sources',
            '',
            '--no-session-persistence',
          ],
          dir,
        );
        const done = ended(child, command);
        done.catch(() => undefined);
        const stderr = collect(child.stderr).catch(() => '');
        const onAbort = () => child.kill();
        request.signal?.addEventListener('abort', onAbort, { once: true });
        child.stdin?.end(agentPrompt(request.tools, request.transcript));
        try {
          const out = await collect(child.stdout);
          const code = await done;
          if (request.signal?.aborted) throw new ProviderError('aborted', 'The run was stopped.');
          let result: CliJsonResult | null = null;
          // The JSON result is the last line; anything before it is ignored.
          for (const line of out.trim().split('\n').reverse()) {
            try {
              const parsed = JSON.parse(line) as CliJsonResult;
              if (parsed.type === 'result') {
                result = parsed;
                break;
              }
            } catch {
              // not JSON
            }
          }
          if (!result) {
            const detail = (await stderr).trim().split('\n').pop() ?? '';
            throw new ProviderError(
              'unavailable',
              `Claude Code stopped without a reply (exit ${code})${detail ? `: ${detail}` : ''}`.slice(
                0,
                300,
              ),
            );
          }
          if (result.is_error) {
            if (result.api_error_status === 429) {
              throw new ProviderError(
                'rate_limited',
                'Your Claude subscription’s usage limit is reached. Try again later or pick another model.',
              );
            }
            throw new ProviderError(
              errorKind(result.api_error_status ?? undefined),
              `Claude Code: ${result.result ?? result.subtype ?? 'error'}`.slice(0, 300),
            );
          }
          const reply = result.structured_output as { text?: unknown; calls?: unknown } | undefined;
          if (!reply || typeof reply !== 'object') {
            throw new ProviderError('unavailable', 'Claude Code gave no structured reply.');
          }
          const text = typeof reply.text === 'string' ? reply.text : '';
          const calls: AgentToolCall[] = (Array.isArray(reply.calls) ? reply.calls : [])
            .filter(
              (c): c is { name: string; input?: unknown } =>
                !!c && typeof (c as { name?: unknown }).name === 'string',
            )
            .map((c) => ({
              id: `call_${randomUUID()}`,
              // An unknown name is kept: the run reports it to the model as an error.
              name: c.name,
              input: c.input ?? {},
            }));
          const entry: AgentEntry = { type: 'assistant', text, calls };
          return {
            append: [entry],
            text,
            calls,
            stop: calls.length > 0 ? 'tool_use' : 'done',
            model: Object.keys(result.modelUsage ?? {})[0] ?? request.model,
            usage: toUsage(result.usage),
          };
        } catch (error) {
          if (error instanceof ProviderError) throw error;
          if (request.signal?.aborted) throw new ProviderError('aborted', 'The run was stopped.');
          throw new ProviderError('unavailable', 'The connection to Claude Code was lost.');
        } finally {
          request.signal?.removeEventListener('abort', onAbort);
          child.kill();
          await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
      },
    };
  }

  return {
    id: 'claude-code',
    displayName: 'Claude (your subscription)',
    credential: 'command',
    local: false,
    models: CLAUDE_CODE_MODELS,
    defaultModel: `${CLAUDE_CODE_PREFIX}sonnet`,

    /** Asks Claude Code whether it is signed in with a subscription; spends no tokens. */
    async verifyKey(command) {
      const child = run(command, ['auth', 'status', '--json'], tmpdir());
      child.stdin?.end('');
      const timer = setTimeout(() => child.kill(), VERIFY_TIMEOUT_MS);
      try {
        const [out] = await Promise.all([collect(child.stdout), ended(child, command)]);
        let status: { loggedIn?: boolean; authMethod?: string };
        try {
          status = JSON.parse(out) as typeof status;
        } catch {
          throw new ProviderError('unavailable', 'Claude Code did not report its sign-in.');
        }
        if (!status.loggedIn || status.authMethod !== 'claude.ai') {
          throw new ProviderError(
            'invalid_key',
            'Claude Code is not signed in with a Claude subscription. Run "claude", type /login and choose your Claude account.',
          );
        }
      } finally {
        clearTimeout(timer);
      }
    },

    agent: createAgentDriver(),

    async *streamChat(request: ChatRequest): AsyncIterable<ChatEvent> {
      const command = request.apiKey;
      const alias = request.model.startsWith(CLAUDE_CODE_PREFIX)
        ? request.model.slice(CLAUDE_CODE_PREFIX.length)
        : request.model;
      if (request.signal?.aborted) throw new ProviderError('aborted', 'The response was stopped.');

      // The system prompt can be long (notes): a file avoids the command line's length limit.
      const dir = await mkdtemp(join(tmpdir(), 'acc-claude-'));
      const systemFile = join(dir, 'system.md');
      await writeFile(systemFile, request.system, 'utf8');
      const child = run(
        command,
        [
          '-p',
          '--output-format',
          'stream-json',
          '--verbose',
          '--include-partial-messages',
          '--model',
          alias,
          '--system-prompt-file',
          systemFile,
          '--tools',
          '',
          '--strict-mcp-config',
          '--setting-sources',
          '',
          '--no-session-persistence',
        ],
        dir,
      );
      const done = ended(child, command);
      // An error before the output is read surfaces through `done` below.
      done.catch(() => undefined);
      const stderr = collect(child.stderr).catch(() => '');
      const onAbort = () => child.kill();
      request.signal?.addEventListener('abort', onAbort, { once: true });
      child.stdin?.end(conversationPrompt(request.messages));

      let model = request.model;
      let limited: string | null = null;
      let result: CliEvent | null = null;
      try {
        if (child.stdout) {
          for await (const line of lines(child.stdout)) {
            let event: CliEvent;
            try {
              event = JSON.parse(line) as CliEvent;
            } catch {
              continue;
            }
            if (event.type === 'stream_event') {
              const inner = event.event;
              if (inner?.type === 'message_start' && inner.message?.model) {
                model = inner.message.model;
              } else if (
                inner?.type === 'content_block_delta' &&
                inner.delta?.type === 'text_delta' &&
                inner.delta.text
              ) {
                yield { type: 'text', text: inner.delta.text };
              }
            } else if (event.type === 'rate_limit_event') {
              if (event.rate_limit_info?.status === 'rejected') {
                limited = event.rate_limit_info.rateLimitType ?? 'usage';
              }
            } else if (event.type === 'result') {
              result = event;
            }
          }
        }
        const code = await done;
        if (request.signal?.aborted)
          throw new ProviderError('aborted', 'The response was stopped.');
        if (limited) {
          throw new ProviderError(
            'rate_limited',
            'Your Claude subscription’s usage limit is reached. Try again later or pick another model.',
          );
        }
        if (!result) {
          const detail = (await stderr).trim().split('\n').pop() ?? '';
          throw new ProviderError(
            'unavailable',
            `Claude Code stopped without a reply (exit ${code})${detail ? `: ${detail}` : ''}`.slice(
              0,
              300,
            ),
          );
        }
        if (result.is_error) {
          throw new ProviderError(
            errorKind(result.api_error_status ?? undefined),
            `Claude Code: ${result.result ?? 'error'}`.slice(0, 300),
          );
        }
        yield {
          type: 'done',
          model,
          stopReason: result.stop_reason ?? null,
          usage: toUsage(result.usage),
        };
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        if (request.signal?.aborted)
          throw new ProviderError('aborted', 'The response was stopped.');
        throw new ProviderError('unavailable', 'The connection to Claude Code was lost.');
      } finally {
        request.signal?.removeEventListener('abort', onAbort);
        child.kill();
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}
