import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createOllamaAdapter,
  localTier,
  normaliseOllamaUrl,
  OLLAMA_CONTEXT,
  parameterBillions,
} from './ollama.js';
import { ProviderError, type ChatEvent } from './types.js';

/** Requests the fake Ollama received: [method path, body]. */
const seen: [string, unknown][] = [];
let base: string;
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    const body: unknown = raw ? JSON.parse(raw) : null;
    seen.push([`${req.method} ${req.url}`, body]);
    const line = (o: object) => res.write(`${JSON.stringify(o)}\n`);
    if (req.url === '/api/version') return res.end(JSON.stringify({ version: '0.12.0' }));
    if (req.url === '/api/tags') {
      return res.end(
        JSON.stringify({
          models: [
            { name: 'qwen2.5:7b', size: 4.7e9, details: { parameter_size: '7.6B' } },
            { name: 'llama3.2:3b', size: 2e9, details: { parameter_size: '3.2B' } },
            { name: 'nomic-embed-text:latest', details: { family: 'nomic-bert' } },
          ],
        }),
      );
    }
    if (req.url === '/api/chat' && (body as { tools?: unknown[] }).tools) {
      const { messages } = body as { messages: { role: string }[] };
      // First turn: call a tool; after the tool result: answer.
      if (messages.at(-1)?.role === 'tool') {
        return res.end(
          JSON.stringify({ message: { content: 'All done.' }, done_reason: 'stop', eval_count: 3 }),
        );
      }
      return res.end(
        JSON.stringify({
          message: {
            content: '',
            tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.md' } } }],
          },
          done_reason: 'stop',
          prompt_eval_count: 30,
          eval_count: 5,
        }),
      );
    }
    if (req.url === '/api/chat') {
      const model = (body as { model: string }).model;
      if (model === 'missing') {
        res.statusCode = 404;
        return res.end(
          JSON.stringify({ error: `model "${model}" not found, try pulling it first` }),
        );
      }
      line({ message: { role: 'assistant', content: 'Hallo' }, done: false });
      line({ message: { role: 'assistant', content: ' daar' }, done: false });
      line({ done: true, done_reason: 'stop', prompt_eval_count: 12, eval_count: 2 });
      return res.end();
    }
    if (req.url === '/api/pull') {
      if ((body as { model: string }).model === 'nope') {
        line({ error: 'pull model manifest: file does not exist' });
        return res.end();
      }
      line({ status: 'pulling manifest' });
      line({ status: 'downloading', total: 100, completed: 40 });
      line({ status: 'success' });
      return res.end();
    }
    if (req.url === '/api/delete') return res.end();
    if (req.url === '/api/embed') {
      const { model, input } = body as { model: string; input: string[] };
      if (model === 'broken') return res.end(JSON.stringify({ embeddings: [[1, 2]] }));
      return res.end(JSON.stringify({ embeddings: input.map((t) => [t.length, 1]) }));
    }
    res.statusCode = 404;
    res.end();
  });
});

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

const ollama = createOllamaAdapter();

describe('Ollama adapter', () => {
  it('connects to a running Ollama and lists chat models (not embedding models)', async () => {
    await ollama.verifyKey(base);
    const models = await ollama.listModels!(base);
    expect(models.map((m) => [m.id, m.tier, m.inputPricePerMTok])).toEqual([
      ['ollama/llama3.2:3b', 'fast', 0],
      ['ollama/qwen2.5:7b', 'balanced', 0],
    ]);
    expect(models[0]?.description).toContain('3.2B parameters · 2.0 GB');
    expect(ollama.ownsModel!('ollama/anything')).toBe(true);
    expect(ollama.ownsModel!('claude-opus-5-5')).toBe(false);
  });

  it('reports clearly when Ollama is not running', async () => {
    await expect(ollama.verifyKey('http://127.0.0.1:9')).rejects.toMatchObject({
      kind: 'unavailable',
      message: expect.stringContaining('Start Ollama') as unknown,
    });
  });

  it('streams a chat reply with the system prompt and a fixed context size', async () => {
    const events: ChatEvent[] = [];
    for await (const e of ollama.streamChat({
      apiKey: base,
      model: 'ollama/llama3.2:3b',
      system: 'Be brief.',
      messages: [{ role: 'user', content: 'Hoi' }],
    })) {
      events.push(e);
    }
    expect(events).toEqual([
      { type: 'text', text: 'Hallo' },
      { type: 'text', text: ' daar' },
      {
        type: 'done',
        model: 'ollama/llama3.2:3b',
        stopReason: 'stop',
        usage: {
          inputTokens: 12,
          outputTokens: 2,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      },
    ]);
    expect(seen.find(([r]) => r === 'POST /api/chat')?.[1]).toEqual({
      model: 'llama3.2:3b',
      stream: true,
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hoi' },
      ],
      options: { num_ctx: OLLAMA_CONTEXT },
    });
  });

  it('passes on Ollama errors', async () => {
    const run = async () => {
      for await (const event of ollama.streamChat({
        apiKey: base,
        model: 'ollama/missing',
        system: '',
        messages: [{ role: 'user', content: 'x' }],
      })) {
        expect(event).toBeDefined();
      }
    };
    await expect(run()).rejects.toThrow(/not found, try pulling it first/);
  });

  it('downloads with progress, and reports failed downloads', async () => {
    const progress: unknown[] = [];
    await ollama.pullModel!(base, 'llama3.2:3b', (p) => progress.push(p));
    expect(progress).toEqual([
      { status: 'pulling manifest' },
      { status: 'downloading', total: 100, completed: 40 },
      { status: 'success' },
    ]);
    await expect(ollama.pullModel!(base, 'nope', () => {})).rejects.toBeInstanceOf(ProviderError);
    await ollama.deleteModel!(base, 'llama3.2:3b');
    expect(seen.at(-1)).toEqual(['DELETE /api/delete', { model: 'llama3.2:3b' }]);
  });

  it('embeds texts in order, and lists embedding models as installed', async () => {
    expect(await ollama.embed!(base, 'embeddinggemma', ['ab', 'abcd'])).toEqual([
      [2, 1],
      [4, 1],
    ]);
    expect(seen.at(-1)).toEqual([
      'POST /api/embed',
      { model: 'embeddinggemma', input: ['ab', 'abcd'], truncate: true },
    ]);
    expect(await ollama.embed!(base, 'embeddinggemma', [])).toEqual([]);
    // A reply that does not match the inputs is an error, not silently wrong vectors.
    await expect(ollama.embed!(base, 'broken', ['a', 'b'])).rejects.toThrow(/no usable/);
    expect(await ollama.installedModels!(base)).toContain('nomic-embed-text:latest');
  });

  it('runs agent turns with tools on a local model', async () => {
    const driver = ollama.agent!;
    const request = {
      apiKey: base,
      model: 'ollama/qwen2.5:7b',
      system: 'You are a researcher.',
      tools: [{ name: 'read_file', description: 'Read', inputSchema: { type: 'object' } }],
    };
    let transcript = driver.start('What is in a.md?');
    const first = await driver.turn({ ...request, transcript });
    expect(first).toMatchObject({
      stop: 'tool_use',
      calls: [{ id: 'call_0', name: 'read_file', input: { path: 'a.md' } }],
      usage: { inputTokens: 30, outputTokens: 5 },
    });
    const sent = seen.at(-1)![1] as { tools: unknown[]; messages: { role: string }[] };
    expect(sent.tools).toEqual([
      {
        type: 'function',
        function: { name: 'read_file', description: 'Read', parameters: { type: 'object' } },
      },
    ]);
    expect(sent.messages[0]).toEqual({ role: 'system', content: 'You are a researcher.' });
    transcript = [
      ...transcript,
      ...first.append,
      ...driver.results([{ id: 'call_0', content: 'hello', isError: false }]),
    ];
    expect(await driver.turn({ ...request, transcript })).toMatchObject({
      stop: 'done',
      text: 'All done.',
    });
  });

  it('parses sizes and accepts only plain http(s) addresses', () => {
    expect(parameterBillions('3.2B')).toBe(3.2);
    expect(parameterBillions('270M')).toBe(0.27);
    expect(parameterBillions(undefined)).toBeNull();
    expect(localTier(4)).toBe('fast');
    expect(localTier(null)).toBe('balanced');
    expect(normaliseOllamaUrl(' http://localhost:11434/api ')).toBe('http://localhost:11434');
    expect(() => normaliseOllamaUrl('file:///etc/passwd')).toThrow(ProviderError);
    expect(() => normaliseOllamaUrl('http://user:pw@host')).toThrow(/user name/);
  });
});
