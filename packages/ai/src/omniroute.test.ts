import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  comboTier,
  createOmniRouteAdapter,
  OMNIROUTE_CONTEXT,
  OMNIROUTE_REASONING_EFFORT,
} from './omniroute.js';
import type { ChatEvent } from './types.js';

/** Requests the fake OmniRoute received: [method path, body]. */
const seen: [string, unknown][] = [];
let base: string;
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString()));
  req.on('end', () => {
    const body = (raw ? JSON.parse(raw) : null) as {
      model?: string;
      tools?: unknown[];
      messages?: { role: string }[];
    } | null;
    seen.push([`${req.method} ${req.url}`, body]);
    const data = (o: object) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    if (req.url === '/v1/combos') {
      return res.end(
        JSON.stringify({
          object: 'list',
          data: [
            { name: 'ultron-free', models: [{ model: 'nvidia/nemotron-3.5-lightning' }] },
            { name: 'team-balanced', models: [] },
            { name: '' },
          ],
        }),
      );
    }
    if (req.url === '/v1/chat/completions' && body?.model === 'missing') {
      res.statusCode = 404;
      return res.end(
        JSON.stringify({ error: { message: "Unable to determine provider for model 'missing'" } }),
      );
    }
    if (req.url === '/v1/chat/completions' && body?.model === 'limited') {
      res.statusCode = 429;
      return res.end(JSON.stringify({ error: { message: 'Too many requests' } }));
    }
    if (req.url === '/v1/chat/completions' && body?.model === 'silent') {
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    if (req.url === '/v1/chat/completions' && body?.tools) {
      // First turn: call a tool; after the tool result: answer.
      if (body.messages?.at(-1)?.role === 'tool') {
        return res.end(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: 'All done.' } }],
            usage: { prompt_tokens: 40, completion_tokens: 3 },
          }),
        );
      }
      return res.end(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_abc',
                    type: 'function',
                    function: { name: 'read_file', arguments: '{"path":"a.md"}' },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 30, completion_tokens: 5 },
        }),
      );
    }
    if (req.url === '/v1/chat/completions') {
      data({ choices: [{ delta: { role: 'assistant', content: 'Hallo' } }] });
      data({ choices: [{ delta: { content: ' daar' } }] });
      data({ choices: [{ delta: {}, finish_reason: 'stop' }] });
      data({
        choices: [],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 2,
          prompt_tokens_details: { cached_tokens: 4 },
        },
      });
      res.write('data: [DONE]\n\n');
      return res.end();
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

const omniroute = createOmniRouteAdapter();

async function collect(model: string): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for await (const e of omniroute.streamChat({
    apiKey: base,
    model,
    system: 'Be brief.',
    messages: [{ role: 'user', content: 'Hoi' }],
  })) {
    events.push(e);
  }
  return events;
}

describe('OmniRoute adapter', () => {
  it('is a cloud provider reached through a local address', () => {
    expect(omniroute).toMatchObject({ id: 'omniroute', credential: 'url', local: false });
    expect(omniroute.ownsModel!('omniroute/ultron-free')).toBe(true);
    expect(omniroute.ownsModel!('ollama/llama3.2:3b')).toBe(false);
  });

  it('connects and offers the combos as models, free and fast unless named otherwise', async () => {
    await omniroute.verifyKey(base);
    const models = await omniroute.listModels!(base);
    expect(models.map((m) => [m.id, m.provider, m.tier, m.inputPricePerMTok])).toEqual([
      ['omniroute/team-balanced', 'omniroute', 'balanced', 0],
      ['omniroute/ultron-free', 'omniroute', 'fast', 0],
    ]);
    expect(models[1]?.contextWindow).toBe(OMNIROUTE_CONTEXT);
    expect(models[1]?.description).toContain('nvidia/nemotron-3.5-lightning');
    expect(models[1]?.description).toContain('their own terms apply');
  });

  it('reports clearly when OmniRoute is not running', async () => {
    await expect(omniroute.verifyKey('http://127.0.0.1:9')).rejects.toMatchObject({
      kind: 'unavailable',
      message: expect.stringContaining('omniroute --no-open') as unknown,
    });
  });

  it('streams a reply from a combo, without hidden reasoning, and reports usage', async () => {
    expect(await collect('omniroute/ultron-free')).toEqual([
      { type: 'text', text: 'Hallo' },
      { type: 'text', text: ' daar' },
      {
        type: 'done',
        model: 'omniroute/ultron-free',
        stopReason: 'stop',
        usage: {
          inputTokens: 8,
          outputTokens: 2,
          cacheReadInputTokens: 4,
          cacheCreationInputTokens: 0,
        },
      },
    ]);
    expect(seen.findLast(([r]) => r === 'POST /v1/chat/completions')?.[1]).toEqual({
      model: 'ultron-free',
      stream: true,
      stream_options: { include_usage: true },
      reasoning_effort: OMNIROUTE_REASONING_EFFORT,
      messages: [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hoi' },
      ],
    });
  });

  it('passes on OmniRoute errors with a kind the app can act on', async () => {
    await expect(collect('omniroute/missing')).rejects.toMatchObject({
      kind: 'bad_request',
      message: expect.stringContaining(
        "Unable to determine provider for model 'missing'",
      ) as unknown,
    });
    await expect(collect('omniroute/limited')).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(collect('omniroute/silent')).rejects.toMatchObject({
      kind: 'unavailable',
      message: expect.stringContaining('ended the reply unexpectedly') as unknown,
    });
  });

  it('runs agent turns with OpenAI-style tools', async () => {
    const driver = omniroute.agent!;
    const request = {
      apiKey: base,
      model: 'omniroute/ultron-free',
      system: 'You are a researcher.',
      tools: [{ name: 'read_file', description: 'Read', inputSchema: { type: 'object' } }],
    };
    let transcript = driver.start('What is in a.md?');
    const first = await driver.turn({ ...request, transcript });
    expect(first).toMatchObject({
      stop: 'tool_use',
      calls: [{ id: 'call_abc', name: 'read_file', input: { path: 'a.md' } }],
      usage: { inputTokens: 30, outputTokens: 5 },
      model: 'omniroute/ultron-free',
    });
    const sent = seen.at(-1)![1] as {
      model: string;
      reasoning_effort: string;
      tools: unknown[];
      messages: { role: string }[];
    };
    expect(sent.model).toBe('ultron-free');
    expect(sent.reasoning_effort).toBe(OMNIROUTE_REASONING_EFFORT);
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
      ...driver.results([{ id: 'call_abc', content: 'hello', isError: false }]),
    ];
    expect(transcript.slice(1)).toEqual([
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_abc',
            type: 'function',
            function: { name: 'read_file', arguments: '{"path":"a.md"}' },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_abc', content: 'hello' },
    ]);
    expect(await driver.turn({ ...request, transcript })).toMatchObject({
      stop: 'done',
      text: 'All done.',
    });
  });

  it('reads the tier from the combo name', () => {
    expect(comboTier('ultron-free')).toBe('fast');
    expect(comboTier('work-balanced')).toBe('balanced');
    expect(comboTier('best_FRONTIER')).toBe('frontier');
    expect(comboTier('frontier-light')).toBe('fast');
  });
});
