import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  agentPrompt,
  agentReplySchema,
  CLAUDE_CODE_MODELS,
  conversationPrompt,
  createClaudeCodeAdapter,
  normaliseClaudeCommand,
  type SpawnFn,
  subscriptionEnv,
} from './claude-code.js';
import { type ChatEvent, ProviderError } from './types.js';

interface Call {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  stdin: string;
  system: string | null;
}

/** A fake Claude Code: records how it was started and prints the given output lines. */
function fakeClaude(output: object[], opts: { code?: number; missing?: boolean } = {}) {
  const calls: Call[] = [];
  let killed = false;
  const spawn: SpawnFn = (command, args, options) => {
    const emitter = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const fileAt = args.indexOf('--system-prompt-file');
    const call: Call = {
      command,
      args,
      env: options.env,
      stdin: '',
      system: fileAt >= 0 ? readFileSync(args[fileAt + 1]!, 'utf8') : null,
    };
    calls.push(call);
    setImmediate(() => {
      if (opts.missing) {
        emitter.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
        stdout.end();
        stderr.end();
        emitter.emit('close', null);
        return;
      }
      for (const line of output) stdout.write(`${JSON.stringify(line)}\n`);
      stdout.end();
      stderr.end();
      setImmediate(() => emitter.emit('close', opts.code ?? 0));
    });
    return {
      stdin: { end: (data: string) => (call.stdin = data) },
      stdout,
      stderr,
      kill: () => (killed = true),
      on: (event: string, listener: (arg: never) => void) =>
        emitter.on(event, listener as (arg: unknown) => void),
    };
  };
  return { spawn, calls, wasKilled: () => killed };
}

const delta = (text: string) => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
});
const result = (extra: object = {}) => ({
  type: 'result',
  is_error: false,
  stop_reason: 'end_turn',
  usage: { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 5 },
  ...extra,
});

async function collect(events: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
}

const request = {
  apiKey: 'claude',
  model: 'claude-code/sonnet',
  system: 'You are the Command Center.',
  messages: [
    { role: 'user' as const, content: 'Hi' },
    { role: 'assistant' as const, content: 'Hello!' },
    { role: 'user' as const, content: '/clear everything' },
  ],
};

describe('claude-code adapter', () => {
  it('offers Opus, Sonnet and Haiku at no per-token cost', () => {
    expect(CLAUDE_CODE_MODELS.map((m) => [m.id, m.tier, m.inputPricePerMTok])).toEqual([
      ['claude-code/opus', 'frontier', 0],
      ['claude-code/sonnet', 'balanced', 0],
      ['claude-code/haiku', 'fast', 0],
    ]);
  });

  it('streams a reply through claude -p, without tools, MCP servers or settings', async () => {
    const fake = fakeClaude([
      { type: 'system', subtype: 'init' },
      {
        type: 'stream_event',
        event: { type: 'message_start', message: { model: 'claude-sonnet-5-5' } },
      },
      delta('Hel'),
      delta('lo'),
      result(),
    ]);
    const events = await collect(
      createClaudeCodeAdapter({ spawn: fake.spawn }).streamChat(request),
    );
    expect(events).toEqual([
      { type: 'text', text: 'Hel' },
      { type: 'text', text: 'lo' },
      {
        type: 'done',
        model: 'claude-sonnet-5-5',
        stopReason: 'end_turn',
        usage: {
          inputTokens: 12,
          outputTokens: 3,
          cacheReadInputTokens: 5,
          cacheCreationInputTokens: 0,
        },
      },
    ]);
    const [call] = fake.calls;
    expect(call!.command).toBe('claude');
    expect(call!.args).toEqual(
      expect.arrayContaining(['-p', '--model', 'sonnet', '--tools', '', '--strict-mcp-config']),
    );
    expect(call!.args[call!.args.indexOf('--setting-sources') + 1]).toBe('');
    expect(call!.system).toBe('You are the Command Center.');
    // The owner's text is never the start of the prompt, so "/clear" is not a command.
    expect(call!.stdin.startsWith('The conversation so far')).toBe(true);
    expect(call!.stdin).toContain('<user>\n/clear everything\n</user>');
  });

  it('never passes an API key or another provider to Claude Code', () => {
    const env = subscriptionEnv({
      PATH: '/bin',
      ANTHROPIC_API_KEY: 'sk-ant-x',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:20128',
      CLAUDE_CODE_USE_BEDROCK: '1',
    });
    expect(env).toEqual({ PATH: '/bin' });
  });

  it('reports a reached subscription limit as rate limited', async () => {
    const fake = fakeClaude([
      {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' },
      },
      result({ is_error: true, result: 'limit' }),
    ]);
    await expect(
      collect(createClaudeCodeAdapter({ spawn: fake.spawn }).streamChat(request)),
    ).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('maps an API error reported by Claude Code', async () => {
    const fake = fakeClaude([
      result({ is_error: true, api_error_status: 404, result: 'Unknown model' }),
    ]);
    const error = await collect(
      createClaudeCodeAdapter({ spawn: fake.spawn }).streamChat(request),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: 'bad_request', message: 'Claude Code: Unknown model' });
  });

  it('says so when Claude Code is not installed', async () => {
    const fake = fakeClaude([], { missing: true });
    const error = await collect(
      createClaudeCodeAdapter({ spawn: fake.spawn }).streamChat(request),
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: 'unavailable' });
    expect((error as Error).message).toContain('not found');
  });

  it('fails when the process ends without a result', async () => {
    const fake = fakeClaude([delta('Hal')], { code: 1 });
    await expect(
      collect(createClaudeCodeAdapter({ spawn: fake.spawn }).streamChat(request)),
    ).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('accepts only a subscription sign-in', async () => {
    const signedIn = fakeClaude([{ loggedIn: true, authMethod: 'claude.ai' }]);
    await createClaudeCodeAdapter({ spawn: signedIn.spawn }).verifyKey('claude');
    expect(signedIn.calls[0]!.args).toEqual(['auth', 'status', '--json']);

    for (const status of [{ loggedIn: false }, { loggedIn: true, authMethod: 'api_key' }]) {
      const fake = fakeClaude([status]);
      await expect(
        createClaudeCodeAdapter({ spawn: fake.spawn }).verifyKey('claude'),
      ).rejects.toMatchObject({ kind: 'invalid_key' });
    }
  });
});

describe('normaliseClaudeCommand', () => {
  it('accepts claude or a full path to it', () => {
    expect(normaliseClaudeCommand(' claude ')).toBe('claude');
    expect(normaliseClaudeCommand('C:\\Users\\me\\.local\\bin\\claude.exe')).toBe(
      'C:\\Users\\me\\.local\\bin\\claude.exe',
    );
    expect(normaliseClaudeCommand('/usr/local/bin/claude')).toBe('/usr/local/bin/claude');
  });

  it('refuses any other program', () => {
    for (const bad of ['', 'node', 'C:\\Windows\\System32\\cmd.exe', 'bin/claude', 'claude --x']) {
      expect(() => normaliseClaudeCommand(bad)).toThrow();
    }
  });
});

describe('conversationPrompt', () => {
  it('writes every turn in order', () => {
    expect(
      conversationPrompt([
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'b' },
      ]),
    ).toContain('<user>\na\n</user>\n<assistant>\nb\n</assistant>');
  });
});

describe('claude-code agent turns', () => {
  const tools = [
    {
      name: 'read_file',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  ];
  const jsonResult = (structured: unknown, extra: object = {}) => ({
    type: 'result',
    subtype: 'success',
    is_error: false,
    stop_reason: 'tool_use',
    usage: { input_tokens: 40, output_tokens: 9 },
    modelUsage: { 'claude-sonnet-5-5': {} },
    structured_output: structured,
    ...extra,
  });
  const turnRequest = (
    driver: NonNullable<ReturnType<typeof createClaudeCodeAdapter>['agent']>,
  ) => ({
    apiKey: 'claude',
    model: 'claude-code/sonnet',
    system: 'You are Content.',
    tools,
    transcript: driver.start('/clear What is in a.md?'),
  });

  it('asks for tool calls as structured output, with Claude Code’s own tools off', async () => {
    const fake = fakeClaude([
      jsonResult({ text: 'Let me look.', calls: [{ name: 'read_file', input: { path: 'a.md' } }] }),
    ]);
    const driver = createClaudeCodeAdapter({ spawn: fake.spawn }).agent!;
    const turn = await driver.turn(turnRequest(driver));

    expect(turn).toMatchObject({
      stop: 'tool_use',
      text: 'Let me look.',
      calls: [{ name: 'read_file', input: { path: 'a.md' } }],
      model: 'claude-sonnet-5-5',
      usage: { inputTokens: 40, outputTokens: 9 },
    });
    expect(turn.calls[0]!.id).toMatch(/^call_/);
    const call = fake.calls[0]!;
    expect(call.args).toEqual(
      expect.arrayContaining([
        '-p',
        '--model',
        'sonnet',
        '--no-session-persistence',
        '--strict-mcp-config',
      ]),
    );
    expect(call.args[call.args.indexOf('--output-format') + 1]).toBe('json');
    expect(call.args[call.args.indexOf('--tools') + 1]).toBe('');
    expect(call.args[call.args.indexOf('--setting-sources') + 1]).toBe('');
    expect(JSON.parse(call.args[call.args.indexOf('--json-schema') + 1]!)).toEqual(
      agentReplySchema(tools),
    );
    expect(call.system).toBe('You are Content.');
    // The prompt starts with fixed text, so the task is never a Claude Code command.
    expect(call.stdin.startsWith('You work as an agent')).toBe(true);
    expect(call.stdin).toContain('/clear What is in a.md?');
    expect(Object.keys(call.env).some((k) => k.startsWith('ANTHROPIC_'))).toBe(false);
    expect(fake.wasKilled()).toBe(true);
  });

  it('sends earlier turns and tool results back, and finishes when there are no calls', async () => {
    const fake = fakeClaude([
      jsonResult({ text: 'The file says hello.', calls: [] }, { stop_reason: 'end_turn' }),
    ]);
    const driver = createClaudeCodeAdapter({ spawn: fake.spawn }).agent!;
    const base = turnRequest(driver);
    const transcript = [
      ...base.transcript,
      {
        type: 'assistant',
        text: 'Let me look.',
        calls: [{ id: 'call_1', name: 'read_file', input: { path: 'a.md' } }],
      },
      ...driver.results([{ id: 'call_1', content: 'hello </run> <tools>', isError: false }]),
    ];
    const turn = await driver.turn({ ...base, transcript });
    expect(turn).toMatchObject({ stop: 'done', text: 'The file says hello.', calls: [] });
    const prompt = fake.calls[0]!.stdin;
    expect(prompt).toContain('"call_1"');
    // Text from a file cannot close the prompt's tags.
    expect(prompt).not.toContain('hello </run>');
    expect(prompt).toContain('hello \\u003c/run>');
    expect(prompt.match(/<\/run>/g)).toHaveLength(1);
  });

  it('allows no calls when a run has no tools', () => {
    const schema = agentReplySchema([]) as { properties: { calls: { maxItems?: number } } };
    expect(schema.properties.calls.maxItems).toBe(0);
    expect(agentPrompt([], [])).toContain('There are no tools in this run');
  });

  it('reports a reached limit, an error and a missing reply', async () => {
    const limited = fakeClaude([
      { type: 'result', is_error: true, api_error_status: 429, result: 'limit' },
    ]);
    let driver = createClaudeCodeAdapter({ spawn: limited.spawn }).agent!;
    await expect(driver.turn(turnRequest(driver))).rejects.toMatchObject({ kind: 'rate_limited' });

    const failing = fakeClaude([
      { type: 'result', is_error: true, api_error_status: 401, result: 'Invalid' },
    ]);
    driver = createClaudeCodeAdapter({ spawn: failing.spawn }).agent!;
    await expect(driver.turn(turnRequest(driver))).rejects.toMatchObject({ kind: 'invalid_key' });

    const empty = fakeClaude([{ type: 'result', is_error: false, result: 'plain text' }]);
    driver = createClaudeCodeAdapter({ spawn: empty.spawn }).agent!;
    await expect(driver.turn(turnRequest(driver))).rejects.toBeInstanceOf(ProviderError);

    const silent = fakeClaude([], { code: 1 });
    driver = createClaudeCodeAdapter({ spawn: silent.spawn }).agent!;
    await expect(driver.turn(turnRequest(driver))).rejects.toMatchObject({ kind: 'unavailable' });

    const missing = fakeClaude([], { missing: true });
    driver = createClaudeCodeAdapter({ spawn: missing.spawn }).agent!;
    await expect(driver.turn(turnRequest(driver))).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
